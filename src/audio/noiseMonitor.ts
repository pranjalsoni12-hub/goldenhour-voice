/**
 * High-noise detector for highway scenes. Fed one RMS level (dBFS) every ~100 ms from
 * the filtered mic; flips ON when the ambient floor stays above the threshold for 3 s
 * (never counting while a person is speaking or the bot is talking), and OFF again
 * after 8 s of quiet. Pure and clock-injected so it is unit-tested without a browser.
 */
export const NOISE_DBFS_THRESHOLD = -38;
export const NOISE_SUSTAIN_MS = 3000;
export const NOISE_RELEASE_MS = 8000;

export function rmsDbfs(samples: ArrayLike<number>): number {
  if (!samples.length) return -Infinity;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / samples.length);
  return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
}

export class NoiseMonitor {
  private loudSince: number | null = null;
  private quietSince: number | null = null;
  private active = false;

  constructor(
    private readonly threshold = NOISE_DBFS_THRESHOLD,
    private readonly sustainMs = NOISE_SUSTAIN_MS,
    private readonly releaseMs = NOISE_RELEASE_MS,
  ) {}

  get highNoise(): boolean {
    return this.active;
  }

  /** Returns the (possibly updated) high-noise state. */
  feed(dbfs: number, now: number, ctx: { speech?: boolean; botSpeaking?: boolean } = {}): boolean {
    // A person talking or our own TTS is not "ambient" noise: pause the timers.
    if (ctx.speech || ctx.botSpeaking) {
      this.loudSince = null;
      return this.active;
    }
    if (dbfs >= this.threshold) {
      this.quietSince = null;
      this.loudSince ??= now;
      if (!this.active && now - this.loudSince >= this.sustainMs) this.active = true;
    } else {
      this.loudSince = null;
      this.quietSince ??= now;
      if (this.active && now - this.quietSince >= this.releaseMs) this.active = false;
    }
    return this.active;
  }

  reset(): void {
    this.loudSince = null;
    this.quietSince = null;
    this.active = false;
  }
}
