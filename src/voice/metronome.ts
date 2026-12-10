import { isAudioMuted } from './mute';
/**
 * WebAudio CPR metronome: a short click on every beat at 110 BPM,
 * accented on "1", with a 1-10 beat counter the UI can subscribe to.
 */
import { audioSandboxed } from './audioSandbox';

class Metronome {
  private ctx: AudioContext | null = null;
  /** Inside an audio sandbox the metronome only records that it would be running. */
  private sandboxRunning = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private beat = 0;
  private listeners = new Set<() => void>();

  /** Create / resume the AudioContext - call from a user gesture (Start Emergency). */
  prime(): void {
    if (typeof window === 'undefined' || audioSandboxed()) return;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctor) this.ctx = new Ctor();
    }
    void this.ctx?.resume().catch(() => undefined);
  }

  start(bpm = 110): void {
    if (audioSandboxed()) {
      this.sandboxRunning = true;
      return;
    }
    this.prime();
    this.stop();
    const interval = 60000 / bpm;
    this.tick();
    this.timer = setInterval(() => this.tick(), interval);
  }

  stop(): void {
    if (audioSandboxed()) {
      this.sandboxRunning = false;
      return;
    }
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    this.setBeat(0);
  }

  get running(): boolean {
    if (audioSandboxed()) return this.sandboxRunning;
    return this.timer !== undefined;
  }

  getBeat = (): number => this.beat;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private tick() {
    const next = (this.beat % 10) + 1;
    this.click(next === 1);
    this.setBeat(next);
  }

  private setBeat(beat: number) {
    this.beat = beat;
    this.listeners.forEach((l) => l());
  }

  private click(accent: boolean) {
    const ctx = this.ctx;
    if (!ctx || isAudioMuted()) return; // the beat counter keeps running; only the click is silent
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = accent ? 1320 : 880;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.35, t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.09);
  }
}

export const metronome = new Metronome();
