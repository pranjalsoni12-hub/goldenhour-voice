import { shouldBargeIn } from '../audio/bargeIn';
import type { SttAdapter } from '../audio/sttAdapter';
import { audioSandboxed } from './audioSandbox';
import { cancelSpeech, currentSpokenText, isSpeaking, onSpeakingChange } from './tts';

/**
 * Voice input ADAPTER. Engines only see VoiceInputOptions callbacks
 * (onResult(text, confidence), onSilence, onListeningChange, onError, onStopped)
 * plus start()/stop(). This implementation wraps the browser Web Speech API.
 * For production EMT units, a streaming adapter (e.g. Wispr Flow Voice Interface
 * API over its /ws WebSocket) can implement the same surface - no engine or rule
 * code changes.
 */

/* Minimal Web Speech API typings (not in TypeScript's lib.dom). */
interface SpeechAlternative {
  transcript: string;
  confidence: number;
}
interface SpeechResult {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechAlternative;
}
interface SpeechResultEvent extends Event {
  resultIndex: number;
  results: { length: number; [index: number]: SpeechResult };
}
interface SpeechErrorEvent extends Event {
  error: string;
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: ((e: Event) => void) | null;
  onresult: ((e: SpeechResultEvent) => void) | null;
  onerror: ((e: SpeechErrorEvent) => void) | null;
  onend: ((e: Event) => void) | null;
}
type RecognitionCtor = new () => SpeechRecognitionLike;

function getCtor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** Inside an audio sandbox the recogniser is simulated (never opens a mic), so it always "exists". */
export const speechRecognitionSupported = () => audioSandboxed() || getCtor() !== null;

export interface VoiceInputOptions {
  lang: 'hi-IN' | 'en-IN';
  /** confidence === 0 means "unknown" (Chrome quirk), not "bad". */
  onResult: (text: string, confidence: number) => void;
  onSilence?: () => void;
  onListeningChange?: (listening: boolean) => void;
  onError?: (message: string) => void;
  /** Called when the mic is turned off by something other than the owner (permission denied, another mic). */
  onStopped?: () => void;
  /**
   * Word-gated barge-in: keep listening while the bot talks, but let a result through
   * (and cut the bot off) only if it carries an action word and is not an echo of the
   * line being spoken. `vadSpeech` is the neural VAD's "a person is talking" signal
   * (null when the VAD is unavailable - then the mic pauses during speech, as without this option).
   */
  bargeIn?: {
    vadSpeech: () => boolean | null;
    /** Custom gate (EMT / ER dashboards: stop commands only); listening during speech then never depends on the VAD. */
    accept?: (heard: string, spoken: string) => boolean;
  };
}

/** Results arriving this soon after TTS ends are treated as echo and dropped. */
const ECHO_TAIL_MS = 300;
const RESUME_DELAY_MS = 350;

let activeInput: VoiceInput | null = null;

/**
 * Auto-restarting recogniser with echo protection:
 *  - aborts while SpeechSynthesis is speaking,
 *  - ignores any result that lands during / right after speech,
 *  - resumes cleanly once speech finishes.
 * Only one VoiceInput listens at a time (Chrome allows one per page).
 */
export class VoiceInput implements SttAdapter {
  readonly kind = 'browser' as const;
  private opts: VoiceInputOptions;
  private rec: SpeechRecognitionLike | null = null;
  private wanted = false;
  private suspended = isSpeaking();
  private running = false;
  private lastSpeechEnd = 0;
  private lastError = '';
  private restartTimer: ReturnType<typeof setTimeout> | undefined;
  private unsubscribeTts: () => void;

  constructor(opts: VoiceInputOptions) {
    this.opts = opts;
    this.unsubscribeTts = onSpeakingChange((speaking) => {
      if (speaking) {
        // Keep listening for "ruko" / "saans nahi" / "aa gayi" - but only while the neural VAD
        // runs. Without it, the mic pauses for the line (classic echo guard), so no microphone
        // is held open on top of the browser's own speech (avoids the 8 kHz call-audio profile).
        if (this.bargeInLive()) return;
        this.suspended = true;
        this.halt();
      } else {
        this.suspended = false;
        this.lastSpeechEnd = Date.now();
        this.scheduleStart(RESUME_DELAY_MS);
      }
    });
  }

  get isOn() {
    return this.wanted;
  }

  private bargeInLive(): boolean {
    const barge = this.opts.bargeIn;
    return Boolean(barge && (barge.accept || barge.vadSpeech() !== null));
  }

  start(): void {
    if (audioSandboxed()) {
      this.wanted = true; // simulated: no microphone, and the live input is left untouched
      return;
    }
    if (activeInput && activeInput !== this) activeInput.forceStop();
    activeInput = this;
    this.wanted = true;
    this.ensureRecognizer();
    this.scheduleStart(0);
  }

  stop(): void {
    this.wanted = false;
    this.halt();
    if (activeInput === this) activeInput = null;
  }

  destroy(): void {
    this.stop();
    this.unsubscribeTts();
  }

  private forceStop() {
    this.stop();
    this.opts.onStopped?.();
  }

  private ensureRecognizer() {
    if (this.rec) return;
    const Ctor = getCtor();
    if (!Ctor) {
      this.opts.onError?.('Voice input needs Chrome or Edge (Web Speech API).');
      return;
    }
    const rec = new Ctor();
    rec.lang = this.opts.lang;
    rec.continuous = false;
    rec.interimResults = false;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      this.running = true;
      this.opts.onListeningChange?.(true);
    };

    rec.onresult = (e) => {
      // Echo guard: never act on what we heard while (or just after) we were talking -
      // except a word-gated barge-in ("ruko", "saans nahi", "ambulance aa gayi").
      const echoWindow = this.suspended || isSpeaking() || Date.now() - this.lastSpeechEnd < ECHO_TAIL_MS;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i];
        if (!result.isFinal) continue;
        const alt = result[0];
        const text = alt?.transcript?.trim() ?? '';
        const confidence = typeof alt?.confidence === 'number' ? alt.confidence : 0;
        if (echoWindow) {
          const barge = this.opts.bargeIn;
          const pass = barge?.accept ? barge.accept(text, currentSpokenText()) : barge && shouldBargeIn(text, currentSpokenText(), barge.vadSpeech());
          if (text && barge && pass) {
            cancelSpeech();
            this.opts.onResult(text, confidence);
          }
          continue;
        }
        if (!text) this.opts.onSilence?.();
        else this.opts.onResult(text, confidence);
      }
    };

    rec.onerror = (e) => {
      this.lastError = e.error;
      if (e.error === 'no-speech') {
        if (!this.suspended && !isSpeaking()) this.opts.onSilence?.();
      } else if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        this.opts.onError?.('Microphone permission denied. Allow mic access, or use Demo mode.');
        this.forceStop();
      } else if (e.error !== 'aborted') {
        this.opts.onError?.(`Speech recognition error: ${e.error}`);
      }
    };

    rec.onend = () => {
      this.running = false;
      this.opts.onListeningChange?.(false);
      if (this.wanted && !this.suspended) this.scheduleStart(this.lastError === 'network' ? 2000 : 250);
      this.lastError = '';
    };

    this.rec = rec;
  }

  private scheduleStart(delay: number) {
    clearTimeout(this.restartTimer);
    if (!this.wanted || this.suspended) return;
    this.restartTimer = setTimeout(() => {
      if (!this.wanted || this.suspended || this.running || !this.rec) return;
      try {
        this.rec.start();
      } catch {
        // already started - ignore
      }
    }, delay);
  }

  private halt() {
    clearTimeout(this.restartTimer);
    if (this.rec && this.running) {
      try {
        this.rec.abort();
      } catch {
        // ignore
      }
    }
  }
}
