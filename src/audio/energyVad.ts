import type { VadCallbacks, VadHandle } from './vad';

/**
 * Tier 2 of voice detection: a plain RMS-energy VAD, used only when the Silero neural VAD cannot
 * load or run (old browser, blocked WASM). Same contract as Silero - 16 kHz speech segments with
 * the same 550 ms end-of-speech wait - so cloud STT, the 7 dB near-field gate and barge-in keep
 * working. Speech = the level stays >= floor + 10 dB for 150 ms; the floor follows the room.
 * (Tier 3, if the mic itself fails: the browser recogniser, then tap / text / Quick Orders.)
 */
export const ENERGY_VAD = {
  marginDb: 10,
  /** Extra margin while our own voice plays (echo residue must not open a segment). */
  playbackMarginDb: 6,
  startMs: 150,
  redemptionMs: 550,
  prePadMs: 300,
  maxSegmentMs: 25_000,
  initialFloorDb: -55,
  minFloorDb: -75,
} as const;

const RATE = 16_000;

const rmsDb = (x: Float32Array): number => {
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
  const rms = Math.sqrt(sum / Math.max(1, x.length));
  return rms > 0 ? 20 * Math.log10(rms) : -120;
};

/** Pure segmenter (unit-tested): feed 16 kHz chunks, get speech start / end callbacks. */
export class EnergySegmenter {
  floorDb: number = ENERGY_VAD.initialFloorDb;
  playing = false;
  private speaking = false;
  private aboveMs = 0;
  private quietMs = 0;
  private spokenMs = 0;
  private pre: Float32Array[] = [];
  private preMs = 0;
  private seg: Float32Array[] = [];

  constructor(private cb: VadCallbacks) {}

  push(chunk: Float32Array): void {
    const ms = (chunk.length / RATE) * 1000;
    const level = rmsDb(chunk);
    const threshold = this.floorDb + ENERGY_VAD.marginDb + (this.playing ? ENERGY_VAD.playbackMarginDb : 0);
    const loud = level >= threshold;
    this.cb.onFrame?.(loud ? 1 : 0, ms);
    if (!this.speaking) {
      // The floor follows the room only while nobody is talking (slow EMA, never below -75 dBFS).
      if (!loud) this.floorDb = Math.max(ENERGY_VAD.minFloorDb, this.floorDb * 0.95 + level * 0.05);
      this.pre.push(chunk);
      this.preMs += ms;
      while (this.pre.length > 1 && this.preMs - (this.pre[0].length / RATE) * 1000 >= ENERGY_VAD.prePadMs + ENERGY_VAD.startMs) {
        this.preMs -= (this.pre.shift()!.length / RATE) * 1000;
      }
      this.aboveMs = loud ? this.aboveMs + ms : 0;
      if (this.aboveMs >= ENERGY_VAD.startMs) {
        this.speaking = true;
        this.seg = [...this.pre];
        this.pre = [];
        this.preMs = 0;
        this.quietMs = 0;
        this.spokenMs = this.aboveMs;
        this.cb.onSpeechStart?.();
      }
      return;
    }
    this.seg.push(chunk);
    this.spokenMs += ms;
    this.quietMs = loud ? 0 : this.quietMs + ms;
    if (this.quietMs >= ENERGY_VAD.redemptionMs || this.spokenMs >= ENERGY_VAD.maxSegmentMs) this.close();
  }

  private close(): void {
    const total = this.seg.reduce((n, c) => n + c.length, 0);
    const audio = new Float32Array(total);
    let at = 0;
    for (const c of this.seg) {
      audio.set(c, at);
      at += c.length;
    }
    this.speaking = false;
    this.seg = [];
    this.aboveMs = 0;
    this.quietMs = 0;
    this.cb.onSpeechEnd?.(audio);
  }
}

/** Average-decimate to 16 kHz. */
function to16k(input: Float32Array, rate: number): Float32Array {
  if (rate === RATE) return input.slice();
  const ratio = rate / RATE;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.min(input.length, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let j = a; j < b; j++) s += input[j];
    out[i] = s / Math.max(1, b - a);
  }
  return out;
}

/** Browser loader on the same filtered capture stream Silero would use; null if it cannot run. */
export function loadEnergyVad(stream: MediaStream, ctx: AudioContext, cb: VadCallbacks): VadHandle | null {
  try {
    if (typeof ctx.createScriptProcessor !== 'function') return null;
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const seg = new EnergySegmenter(cb);
    proc.onaudioprocess = (e) => seg.push(to16k(e.inputBuffer.getChannelData(0), ctx.sampleRate));
    src.connect(proc);
    proc.connect(ctx.destination); // the output buffer stays silent; connecting keeps it running
    return {
      destroy: () => {
        proc.onaudioprocess = null;
        try {
          src.disconnect();
          proc.disconnect();
        } catch {
          // already gone
        }
      },
      setPlayback: (playing: boolean) => {
        seg.playing = playing;
      },
    };
  } catch {
    return null;
  }
}
