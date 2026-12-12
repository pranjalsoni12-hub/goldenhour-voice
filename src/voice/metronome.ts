import { isAudioMuted } from './mute';
/**
 * WebAudio CPR metronome: a short click on every beat at 110 BPM,
 * accented on "1", with a 1-10 beat counter the UI can subscribe to.
 * During a count round it voices the numbers itself (the agent's Sarvam clips, see
 * cprCountClips.ts) exactly on the beat, so the voice, the click and the pulse ring share one clock.
 */
import { audioSandboxed } from './audioSandbox';
import { holdSpeaking } from './tts';

const COUNT_TEXT: Record<string, string> = {
  hi: 'एक, दो, तीन, चार, पाँच, छह, सात, आठ, नौ, दस।',
  en: 'One, two, three, four, five, six, seven, eight, nine, ten.',
};

class Metronome {
  private ctx: AudioContext | null = null;
  /** Inside an audio sandbox the metronome only records that it would be running. */
  private sandboxRunning = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private beat = 0;
  private listeners = new Set<() => void>();
  private countVoice: Partial<Record<string, AudioBuffer[]>> = {};
  /** A count round in progress: the language, and what to call once beat 10 has played. */
  private round: { lang: string; done: (voiced: boolean) => void; release: () => void } | null = null;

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

  /** The AudioContext (created by prime() in the Start tap), for decoding the count clips. */
  audioContext(): AudioContext | null {
    this.prime();
    return this.ctx;
  }

  setCountVoice(lang: string, buffers: AudioBuffer[]): void {
    if (buffers.length === 10) this.countVoice[lang] = buffers;
  }

  hasCountVoice = (lang: string): boolean => Boolean(this.countVoice[lang]);

  /**
   * Voice one round "1 … 10" on the next ten beats (restarting the beat at 1). Resolves true once
   * beat 10 has played, false at once when there are no clips for `lang` or the metronome is not
   * running (the caller then counts with the browser voice), and false if stopped mid-round.
   */
  countRound(lang: string): Promise<boolean> {
    if (audioSandboxed() || !this.countVoice[lang] || this.timer === undefined || !this.ctx) return Promise.resolve(false);
    this.endRound(false);
    return new Promise<boolean>((resolve) => {
      this.round = { lang, done: resolve, release: holdSpeaking(COUNT_TEXT[lang] ?? COUNT_TEXT.hi) };
      this.beat = 0; // the next tick is "1"
    });
  }

  private endRound(voiced: boolean) {
    const r = this.round;
    if (!r) return;
    this.round = null;
    // The last number is still sounding: release the mic gate after it, not on top of it.
    setTimeout(r.release, voiced ? 500 : 0);
    r.done(voiced);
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
    this.endRound(false);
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
    const round = this.round;
    if (round) this.voice(this.countVoice[round.lang]?.[next - 1]);
    else this.click(next === 1);
    this.setBeat(next);
    if (round && next === 10) this.endRound(true);
  }

  /** One trimmed number clip, on this beat (each clip is < one beat long, so none overlap). */
  private voice(buffer: AudioBuffer | undefined) {
    const ctx = this.ctx;
    if (!ctx || !buffer || isAudioMuted()) return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    src.start(ctx.currentTime);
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
