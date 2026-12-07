import { isSpeaking } from '../voice/tts';
import { captureSupported, startCapture, type Capture } from './capture';
import { NoiseMonitor, rmsDbfs } from './noiseMonitor';
import { loadVad, type VadHandle } from './vad';

/** How long after a VAD speech segment the "a person is talking" signal stays true. */
const VAD_SPEECH_HOLD_MS = 1500;
const SAMPLE_EVERY_MS = 100;

export type VadState = 'off' | 'loading' | 'on' | 'unavailable';

export interface NoiseGuardCallbacks {
  onHighNoise: (active: boolean) => void;
  /** Speech segment from the VAD (16 kHz mono) - used by server-side STT adapters. */
  onSegment?: (audio: Float32Array) => void;
}

/** What the bystander engine needs from the road-noise defence (stubbed in tests). */
export interface NoiseGuardLike {
  start(cb: NoiseGuardCallbacks): Promise<void>;
  stop(): void;
  /** true/false while the neural VAD runs; null when it is not available. */
  vadSpeech(): boolean | null;
}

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
  private state: VadState = 'off';
  private token = 0;
  private reported = false;

  get vadState(): VadState {
    return this.state;
  }

  vadSpeech(): boolean | null {
    if (this.state !== 'on') return null;
    return this.speaking || Date.now() - this.lastSpeechAt < VAD_SPEECH_HOLD_MS;
  }

  async start(cb: NoiseGuardCallbacks): Promise<void> {
    if (this.capture || !captureSupported()) return;
    const token = ++this.token;
    const capture = await startCapture();
    if (!capture || token !== this.token) {
      capture?.stop();
      return;
    }
    this.capture = capture;
    const buf = new Float32Array(capture.analyser.fftSize);
    this.timer = setInterval(() => {
      capture.analyser.getFloatTimeDomainData(buf);
      const active = this.monitor.feed(rmsDbfs(buf), Date.now(), { speech: this.vadSpeech() === true, botSpeaking: isSpeaking() });
      if (active !== this.reported) {
        this.reported = active;
        cb.onHighNoise(active);
      }
    }, SAMPLE_EVERY_MS);

    this.state = 'loading';
    const vad = await loadVad(capture.filtered, capture.ctx, {
      onSpeechStart: () => {
        this.speaking = true;
      },
      onSpeechEnd: (audio) => {
        this.speaking = false;
        this.lastSpeechAt = Date.now();
        cb.onSegment?.(audio);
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
  }

  stop(): void {
    this.token += 1;
    clearInterval(this.timer);
    this.timer = undefined;
    this.vad?.destroy();
    this.vad = null;
    this.capture?.stop();
    this.capture = null;
    this.monitor.reset();
    this.speaking = false;
    this.reported = false;
    if (this.state !== 'unavailable') this.state = 'off';
  }
}
