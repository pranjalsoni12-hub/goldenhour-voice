import type { SttAdapter } from '../audio/sttAdapter';
import { audioSandboxed } from './audioSandbox';
import { isLikelyEcho, POST_PLAYBACK_COOLDOWN_MS, stripEchoPrefix } from './echoGuard';
import { isSpeaking, onSpeakingChange } from './tts';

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
}

let activeInput: VoiceInput | null = null;

/**
 * Auto-restarting recogniser with echo protection:
 *  - aborts whenever the assistant is speaking (every screen - no open mic over its own voice),
 *  - resumes POST_PLAYBACK_COOLDOWN_MS after playback ends (speaker reverb),
 *  - drops any result inside that cooldown, and any later result that mostly repeats a line
 *    spoken in the last few seconds (isLikelyEcho). Interrupting is a tap on screen.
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
        this.suspended = true;
        this.halt();
      } else {
        this.suspended = false;
        this.lastSpeechEnd = Date.now();
        this.scheduleStart(POST_PLAYBACK_COOLDOWN_MS);
      }
    });
  }

  get isOn() {
    return this.wanted;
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
      // Echo guard: never act on what was heard while (or just after) the assistant talked,
      // nor on a late result that repeats what it just said.
      const echoWindow = this.suspended || isSpeaking() || Date.now() - this.lastSpeechEnd < POST_PLAYBACK_COOLDOWN_MS;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i];
        if (!result.isFinal) continue;
        const alt = result[0];
        const text = stripEchoPrefix(alt?.transcript?.trim() ?? '');
        const confidence = typeof alt?.confidence === 'number' ? alt.confidence : 0;
        if (echoWindow || (text && isLikelyEcho(text))) continue;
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
