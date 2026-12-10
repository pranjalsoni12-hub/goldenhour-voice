import { isSpeaking, onSpeakingChange, playingEngine, type SpeechEngine } from '../voice/tts';
import { captureSupported, startCapture, type Capture } from './capture';
import { NoiseMonitor, rmsDbfs } from './noiseMonitor';
import type { SegmentTiming } from './playbackGate';
import { setVadState } from './sttStats';
import { loadVad, VAD_TUNING, type VadHandle } from './vad';

/** How long after a VAD speech segment the "a person is talking" signal stays true. */
const VAD_SPEECH_HOLD_MS = 1500;
const SAMPLE_EVERY_MS = 100;

export type VadState = 'off' | 'loading' | 'on' | 'unavailable';

export interface NoiseGuardCallbacks {
  onHighNoise: (active: boolean) => void;
  /** Speech segment from the VAD (16 kHz mono) with its timing - used by server-side STT adapters. */
  onSegment?: (audio: Float32Array, timing: SegmentTiming) => void;
}

/** What the bystander engine needs from the road-noise defence (stubbed in tests). */
export interface NoiseGuardLike {
  start(cb: NoiseGuardCallbacks): Promise<void>;
  stop(): void;
  /** true/false while the neural VAD runs; null when it is not available. */
  vadSpeech(): boolean | null;
}

/** Everything the guard touches in the browser - injectable for tests. */
export interface NoiseGuardDeps {
  captureSupported: () => boolean;
  startCapture: () => Promise<Capture | null>;
  loadVad: typeof loadVad;
  isSpeaking: () => boolean;
  onSpeakingChange: (l: (speaking: boolean) => void) => () => void;
  playingEngine: () => SpeechEngine | null;
}

const browserDeps: NoiseGuardDeps = { captureSupported, startCapture, loadVad, isSpeaking, onSpeakingChange, playingEngine };

/**
 * Without the neural VAD the raw capture stream only feeds the noise meter. Holding it open
 * while the browser's own speechSynthesis plays pushes many phones / Bluetooth headsets into
 * an 8 kHz call profile ("shrivelled" voice), so it is released for the length of the line.
 */
export const shouldReleaseCapture = (vad: VadState, speaking: boolean, engine: SpeechEngine | null) =>
  vad === 'unavailable' && speaking && engine === 'Browser TTS';

/**
 * Layers 1, 2 and 4 of the road-noise defence, owned by the bystander mic:
 * DSP + band-pass capture -> Silero VAD -> sustained-noise meter (High-Noise Mode).
 * Layer 3 (word-gated barge-in) lives in VoiceInput and uses vadSpeech().
 */
export class RoadNoiseGuard implements NoiseGuardLike {
  private capture: Capture | null = null;
  private vad: VadHandle | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private monitor = new NoiseMonitor();
  private speaking = false;
  private lastSpeechAt = 0;
  private speechStartedAt = 0;
  private _state: VadState = 'off';
  private token = 0;
  private reported = false;
  private cb: NoiseGuardCallbacks | null = null;
  /** Capture released for a browser-TTS line (VAD unavailable); reopened when it ends. */
  private released = false;
  private unsubscribeTts: (() => void) | null = null;

  constructor(private deps: NoiseGuardDeps = browserDeps) {}

  get vadState(): VadState {
    return this._state;
  }

  private get state(): VadState {
    return this._state;
  }

  private set state(v: VadState) {
    this._state = v;
    setVadState(v);
  }

  /** True while the raw mic stream is open. */
  get capturing(): boolean {
    return this.capture !== null;
  }

  vadSpeech(): boolean | null {
    if (this.state !== 'on') return null;
    return this.speaking || Date.now() - this.lastSpeechAt < VAD_SPEECH_HOLD_MS;
  }

  async start(cb: NoiseGuardCallbacks): Promise<void> {
    if (this.capture || this.cb || !this.deps.captureSupported()) return;
    const token = ++this.token;
    this.cb = cb;
    this.unsubscribeTts = this.deps.onSpeakingChange((speaking) => this.onTts(speaking));
    const capture = await this.openCapture(token);
    if (!capture) {
      if (token === this.token) {
        // No mic / permission denied: leave the guard idle so a later start() can retry.
        this.unsubscribeTts?.();
        this.unsubscribeTts = null;
        this.cb = null;
      }
      return;
    }

    this.state = 'loading';
    const vad = await this.deps.loadVad(capture.filtered, capture.ctx, {
      onSpeechStart: () => {
        this.speaking = true;
        this.speechStartedAt = Date.now();
      },
      onSpeechEnd: (audio) => {
        this.speaking = false;
        const closedAt = Date.now();
        this.lastSpeechAt = closedAt;
        const startedAt = this.speechStartedAt || closedAt - (audio.length / 16);
        // The segment closes after ~redemptionMs of silence; that tail is not speech.
        const speechMs = Math.max(0, closedAt - startedAt - VAD_TUNING.redemptionMs);
        cb.onSegment?.(audio, { startedAt, closedAt, speechMs });
      },
      onMisfire: () => {
        this.speaking = false;
      },
    });
    if (token !== this.token) {
      vad?.destroy();
      return;
    }
    this.vad = vad;
    this.state = vad ? 'on' : 'unavailable';
    // The VAD failed while a browser line was already playing: release now.
    this.onTts(this.deps.isSpeaking());
  }

  private async openCapture(token: number): Promise<Capture | null> {
    const capture = await this.deps.startCapture();
    if (!capture || token !== this.token) {
      capture?.stop();
      return null;
    }
    this.capture = capture;
    const buf = new Float32Array(capture.analyser.fftSize);
    this.timer = setInterval(() => {
      capture.analyser.getFloatTimeDomainData(buf);
      const active = this.monitor.feed(rmsDbfs(buf), Date.now(), { speech: this.vadSpeech() === true, botSpeaking: this.deps.isSpeaking() });
      if (active !== this.reported) {
        this.reported = active;
        this.cb?.onHighNoise(active);
      }
    }, SAMPLE_EVERY_MS);
    return capture;
  }

  private closeCapture() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.capture?.stop();
    this.capture = null;
  }

  private onTts(speaking: boolean) {
    if (!this.cb) return;
    this.vad?.setPlayback?.(speaking);
    if (shouldReleaseCapture(this.state, speaking, this.deps.playingEngine())) {
      if (this.capture && !this.released) {
        this.released = true;
        this.closeCapture();
      }
      return;
    }
    if (!speaking && this.released) {
      this.released = false;
      void this.openCapture(this.token);
    }
  }

  stop(): void {
    this.token += 1;
    this.unsubscribeTts?.();
    this.unsubscribeTts = null;
    this.cb = null;
    this.released = false;
    this.closeCapture();
    this.vad?.destroy();
    this.vad = null;
    this.monitor.reset();
    this.speaking = false;
    this.reported = false;
    if (this.state !== 'unavailable') this.state = 'off';
  }
}
