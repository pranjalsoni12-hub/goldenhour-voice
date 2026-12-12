import { cutSpeechForBargeIn, duckSpeech, isSpeaking, onSpeakingChange, playingEngine, replayCutLine, type SpeechEngine } from '../voice/tts';
import { BargeInController } from './bargeInController';
import { noteBargeIn } from './sttStats';
import { captureSupported, startCapture, type Capture } from './capture';
import { AmbientFloor, nearFieldVerdict, segmentSpeechDb } from './nearField';
import { NoiseMonitor, rmsDbfs } from './noiseMonitor';
import { pttCovered, pttEnabled } from './ptt';
import type { SegmentTiming } from './playbackGate';
import { noteNearField, setVadKind, setVadState, type VadKind } from './sttStats';
import { loadEnergyVad } from './energyVad';
import { loadVad, VAD_TUNING, type VadCallbacks, type VadHandle } from './vad';

/** How long after a VAD speech segment the "a person is talking" signal stays true. */
const VAD_SPEECH_HOLD_MS = 1500;
const SAMPLE_EVERY_MS = 100;

export type VadState = 'off' | 'loading' | 'on' | 'unavailable';

export interface NoiseGuardCallbacks {
  onHighNoise: (active: boolean) => void;
  /** Speech segment from the VAD (16 kHz mono) with its timing - used by server-side STT adapters. */
  onSegment?: (audio: Float32Array, timing: SegmentTiming) => void;
  /** Barge-in allowed right now (default yes). The bystander turns it off during the CPR count. */
  bargeInEnabled?: () => boolean;
  /** The user's voice stopped the assistant mid-line. */
  onBargeIn?: () => void;
  /** A VAD speech segment just closed and is on its way to the recogniser. */
  onSegmentClosed?: () => void;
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
  /** Tier 2 when Silero fails: the RMS-energy VAD (same segment contract). */
  loadEnergyVad?: typeof loadEnergyVad;
  isSpeaking: () => boolean;
  /** Barge-in hooks (default: the live TTS). */
  duck?: (on: boolean) => void;
  cut?: () => void;
  onSpeakingChange: (l: (speaking: boolean) => void) => () => void;
  playingEngine: () => SpeechEngine | null;
  /** Noisy-venue push-to-talk (default: the live switch + Space / touch hold). */
  ptt?: { enabled: () => boolean; covered: (startedAt: number, closedAt: number) => boolean };
  /** Replay a line a barge-in cut (default: the live TTS). */
  replay?: () => void;
}

const browserDeps: NoiseGuardDeps = { captureSupported, startCapture, loadVad, loadEnergyVad, isSpeaking, duck: duckSpeech, cut: cutSpeechForBargeIn, onSpeakingChange, playingEngine };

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
  private floor = new AmbientFloor();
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
  private barge: BargeInController;

  constructor(private deps: NoiseGuardDeps = browserDeps) {
    this.barge = new BargeInController({
      isSpeaking: () => this.deps.isSpeaking(),
      duck: (on) => (this.deps.duck ?? duckSpeech)(on),
      cut: () => {
        (this.deps.cut ?? cutSpeechForBargeIn)();
        noteBargeIn();
        this.cb?.onBargeIn?.();
      },
      enabled: () => this.cb?.bargeInEnabled?.() ?? true,
    });
  }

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
    const vadCb: VadCallbacks = {
      onSpeechStart: () => {
        this.speaking = true;
        this.speechStartedAt = Date.now();
        this.barge.speechStart();
      },
      onFrame: (prob, ms) => this.barge.frame(prob, ms),
      onSpeechEnd: (audio) => {
        this.speaking = false;
        this.barge.speechEnd();
        const closedAt = Date.now();
        this.lastSpeechAt = closedAt;
        const startedAt = this.speechStartedAt || closedAt - (audio.length / 16);
        // The segment closes after ~redemptionMs of silence; that tail is not speech.
        const speechMs = Math.max(0, closedAt - startedAt - VAD_TUNING.redemptionMs);
        // Near-field gate (0 ms): distant PA / crowd speech never reaches the recogniser; a
        // push-to-talk hold always does.
        const ptt = this.deps.ptt ?? { enabled: pttEnabled, covered: pttCovered };
        const pttOn = ptt.enabled();
        const { verdict, snr } = nearFieldVerdict(segmentSpeechDb(audio), this.floor.floorDb, { enabled: pttOn, held: pttOn && ptt.covered(startedAt, closedAt) });
        noteNearField(verdict, snr);
        if (verdict !== 'send') {
          // A distant voice that ducked / cut the assistant: say the cut line again.
          (this.deps.replay ?? replayCutLine)();
          return;
        }
        cb.onSegmentClosed?.();
        cb.onSegment?.(audio, { startedAt, closedAt, speechMs });
      },
      onMisfire: () => {
        this.speaking = false;
        this.barge.speechEnd();
      },
    };
    // Silero first; if it cannot load / run, the RMS-energy VAD keeps cloud STT working.
    let vad = await this.deps.loadVad(capture.filtered, capture.ctx, vadCb);
    let kind: VadKind = vad ? 'silero' : null;
    if (!vad && token === this.token && this.deps.loadEnergyVad) {
      vad = this.deps.loadEnergyVad(capture.filtered, capture.ctx, vadCb);
      if (vad) kind = 'energy';
    }
    setVadKind(kind);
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
      const level = rmsDbfs(buf);
      const ctx = { speech: this.speaking || this.vadSpeech() === true, botSpeaking: this.deps.isSpeaking() };
      this.floor.feed(level, SAMPLE_EVERY_MS, ctx);
      const active = this.monitor.feed(level, Date.now(), ctx);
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
    this.floor.reset();
    this.speaking = false;
    this.reported = false;
    if (this.state !== 'unavailable') this.state = 'off';
  }
}
