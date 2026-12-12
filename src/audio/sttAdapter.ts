import { probeOptional, postOptional } from '../companion/optionalApi';
import { isLikelyEcho, repeatsSpokenWords, stripEchoPrefix } from '../voice/echoGuard';
import type { VoiceInputOptions } from '../voice/recognition';
import { demoFallbacks } from '../demo/fallbackSwitches';
import { clearCutLine, isSpeaking, onSpeakingChange, replayCutLine } from '../voice/tts';
import { recordLatency } from '../evals/latencyLog';
import { filePickerOpen, installFilePickerGuard } from './filePicker';
import { PlaybackTracker, segmentVerdict, type SegmentTiming } from './playbackGate';
import { noteDroppedBusy, noteDroppedInPlayback, noteSttResult, noteSttSent, sarvamBackoffJustStarted } from './sttStats';
import { bytesToBase64, encodeWav, floatTo16kPcm, gateServerResult, TARGET_RATE } from './wisprWsAdapter';

/**
 * Swappable speech-to-text. Engines talk to an SttAdapter only; which one runs is a
 * deployment setting (GET /api/stt), so switching recognisers is one env change:
 *   - browser  : Web Speech API (default; zero keys, Docker)
 *   - sarvam   : VAD speech segments -> 16 kHz WAV -> POST /api/stt -> Sarvam saaras:v4
 *                (codemix, auto language, per-screen keyterms; SARVAM_API_KEY)
 *   - groq     : VAD speech segments -> 16 kHz WAV -> POST /api/stt -> Groq Whisper
 *                (STT_ADAPTER=groq + GROQ_API_KEY)
 *   - wispr_ws : VAD segments streamed to Wispr Flow's WebSocket
 *                (WISPR_WS_URL + WISPR_API_KEY + WISPR_TOKEN_URL)
 * Server-side adapters need the neural VAD for segments; without it the browser
 * recogniser is used.
 */
export type SttKind = 'browser' | 'groq' | 'wispr_ws' | 'sarvam';
export type SttCallbacks = Omit<VoiceInputOptions, 'lang'> & {
  /** Cloud recogniser failing (3 in a row): the owner switches to the browser for a while. */
  onBackoff?: () => void;
  /** A segment is with the recogniser (true) / came back (false): the "Transcribing…" pill. */
  onTranscribing?: (busy: boolean) => void;
  /**
   * A short answer is awaited (a read-back "…confirm?"): a brief "हाँ" said over the line's tail
   * is sent even though it sits inside playback - and dropped if it only repeats our own words.
   */
  awaitingShortAnswer?: () => boolean;
  /** The call language the cloud recogniser is pinned to (bystander: hi-IN, or en-IN in English mode). */
  sttLang?: () => 'hi-IN' | 'en-IN' | undefined;
  /**
   * The recogniser heard speech but dropped it (another language, short low-confidence noise):
   * "(ignored background speech)" - never "silence" (two silences switch on the noise fallback).
   */
  onIgnored?: (reason: string) => void;
};
export type SttRole = 'bystander' | 'emt' | 'er' | 'hub';

export interface SttAdapter {
  readonly kind: SttKind;
  readonly isOn: boolean;
  start(): void;
  stop(): void;
  destroy(): void;
  /** Server-side adapters: one VAD speech segment (16 kHz mono Float32), with its timing. */
  pushSegment?(audio: Float32Array, timing?: SegmentTiming): void;
}

export interface SttConfig {
  adapter: SttKind;
  url?: string;
  token?: string;
  model?: string;
}

export const STT_ENDPOINT = '/api/stt';
export const BROWSER_STT: SttConfig = { adapter: 'browser' };

/** Validate the /api/stt probe body; anything unexpected means the browser recogniser. */
export function chooseAdapter(body: Record<string, unknown> | null): SttConfig {
  if (!body || body.enabled !== true) return BROWSER_STT;
  if (body.adapter === 'groq') return { adapter: 'groq' };
  if (body.adapter === 'sarvam') return { adapter: 'sarvam', model: typeof body.model === 'string' ? body.model : undefined };
  if (body.adapter === 'wispr_ws' && typeof body.url === 'string' && /^wss:\/\//.test(body.url) && typeof body.token === 'string' && body.token) {
    return { adapter: 'wispr_ws', url: body.url, token: body.token };
  }
  return BROWSER_STT;
}

export async function fetchSttConfig(): Promise<SttConfig> {
  return chooseAdapter(await probeOptional(STT_ENDPOINT));
}

/** A segment inside playback shorter than this is never a word (clicks, breath). */
export const MIN_SHORT_ANSWER_MS = 150;

/** Client wait for one /api/stt request (server budget 4.2 s: v4, then v3 / Groq Whisper only on failure). */
export const SARVAM_CLIENT_TIMEOUT_MS = 4600;

/**
 * Sarvam saaras via /api/stt: one POST per VAD speech segment.
 *  - credit guard: segments the assistant's own playback produced are dropped before any
 *    request (segmentVerdict); at most 1 request in flight plus 1 queued (newest wins);
 *  - the transcript still passes the text echo check;
 *  - 3 failures in a row -> onBackoff (the owner uses the browser recogniser for 30 s).
 */
export class SarvamSttAdapter implements SttAdapter {
  readonly kind = 'sarvam' as const;
  private on = false;
  private busy = false;
  private queued: Float32Array | null = null;
  private playback: PlaybackTracker;

  constructor(
    private cb: SttCallbacks,
    private role: SttRole = 'bystander',
    private post: typeof postOptional = postOptional,
    tracker?: PlaybackTracker,
  ) {
    this.playback = tracker ?? new PlaybackTracker(onSpeakingChange, isSpeaking);
    installFilePickerGuard();
  }

  get isOn() {
    return this.on;
  }

  start(): void {
    this.on = true;
    this.cb.onListeningChange?.(true);
  }

  pushSegment(audio: Float32Array, timing?: SegmentTiming): void {
    if (!this.on || filePickerOpen()) return;
    let overPlayback = false;
    if (timing && segmentVerdict(timing, this.playback.window()) === 'drop_in_playback') {
      if (!(this.cb.awaitingShortAnswer?.() && timing.speechMs >= MIN_SHORT_ANSWER_MS)) {
        noteDroppedInPlayback();
        return;
      }
      overPlayback = true;
    }
    if (this.busy) {
      if (this.queued) noteDroppedBusy();
      this.queued = audio;
      this.queuedOverPlayback = overPlayback;
      return;
    }
    void this.send(audio, overPlayback);
  }

  private queuedOverPlayback = false;

  private async send(audio: Float32Array, overPlayback = false): Promise<void> {
    this.busy = true;
    const started = Date.now();
    this.cb.onTranscribing?.(true);
    try {
      const wav = bytesToBase64(encodeWav(floatTo16kPcm(audio, TARGET_RATE)));
      noteSttSent();
      const res = await this.post(STT_ENDPOINT, { audio: wav, role: this.role, ...(this.cb.sttLang?.() ? { lang: this.cb.sttLang() } : {}), ...(demoFallbacks().sarvamDown ? { simulate: 'sarvam_down' } : {}) }, SARVAM_CLIENT_TIMEOUT_MS);
      if (!res || typeof res.text !== 'string') {
        replayCutLine(); // a barge-in we can't confirm: say the cut line again
        noteSttResult({ ok: false, reason: typeof res?.reason === 'string' ? res.reason : 'stt_unreachable' });
        if (this.on && sarvamBackoffJustStarted()) this.cb.onBackoff?.();
        return;
      }
      noteSttResult({ ok: true, ms: Date.now() - started, model: typeof res.model === 'string' ? res.model : null });
      recordLatency('stt', Date.now() - started);
      // The caller answered right after our question and the speaker bled in first: cut that run.
      const text = stripEchoPrefix(res.text.trim());
      if (!this.on) return;
      if (res.ignored === true) {
        // Another language / low-confidence murmur: dropped server-side, shown as ignored.
        replayCutLine();
        this.cb.onIgnored?.(typeof res.reason === 'string' ? res.reason : 'language');
        return;
      }
      // Over our own playback, a short result made only of words we just said ("confirm") is the
      // speaker, not the crew - never a confirmation.
      const echo = Boolean(text) && (isLikelyEcho(text) || (overPlayback && repeatsSpokenWords(text)));
      if (overPlayback && echo) noteDroppedInPlayback();
      // Barge-in false alarm (nothing said, or our own line came back): replay the cut sentence.
      if (!text || echo) replayCutLine();
      else clearCutLine();
      if (!text) this.cb.onSilence?.();
      else if (!echo) this.cb.onResult(text, 0);
    } finally {
      this.busy = false;
      if (!this.queued) this.cb.onTranscribing?.(false);
      const next = this.queued;
      const nextOver = this.queuedOverPlayback;
      this.queued = null;
      this.queuedOverPlayback = false;
      if (next && this.on) void this.send(next, nextOver);
    }
  }

  stop(): void {
    this.on = false;
    this.queued = null;
    this.cb.onListeningChange?.(false);
  }

  destroy(): void {
    this.stop();
    this.playback.destroy();
  }
}

/** Groq Whisper via the optional /api/stt function: one POST per VAD speech segment. */
export class GroqSttAdapter implements SttAdapter {
  readonly kind = 'groq' as const;
  private on = false;
  private inflight = 0;

  constructor(
    private cb: SttCallbacks,
    private lang: 'hi-IN' | 'en-IN' = 'hi-IN',
    private post: typeof postOptional = postOptional,
  ) {}

  get isOn() {
    return this.on;
  }

  start(): void {
    this.on = true;
    this.cb.onListeningChange?.(true);
  }

  async pushSegment(audio: Float32Array): Promise<void> {
    if (!this.on || this.inflight > 2) return;
    this.inflight += 1;
    try {
      const wav = bytesToBase64(encodeWav(floatTo16kPcm(audio, TARGET_RATE)));
      const res = await this.post(STT_ENDPOINT, { audio: wav, lang: this.lang }, 8000);
      const text = typeof res?.text === 'string' ? res.text.trim() : '';
      if (!this.on) return;
      if (res?.ignored === true) this.cb.onIgnored?.(typeof res.reason === 'string' ? res.reason : 'language');
      else if (!text) this.cb.onSilence?.();
      else if (gateServerResult(text, this.cb)) this.cb.onResult(text, 0);
    } finally {
      this.inflight -= 1;
    }
  }

  stop(): void {
    this.on = false;
    this.cb.onListeningChange?.(false);
  }

  destroy(): void {
    this.stop();
  }
}
