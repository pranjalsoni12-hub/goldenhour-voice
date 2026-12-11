import { rmsDbfs } from './noiseMonitor';

/**
 * Near-field gate (0 ms added): speech close to the mic (earphones, laptop) sits well above the
 * room's ambient floor; a PA announcement or a crowd voice across the hall does not. A rolling
 * floor is learnt from the analyser ticks the noise meter already takes (never while a person
 * or the assistant is talking); when a VAD segment closes, its speech level is compared with the
 * floor and anything under NEAR_FIELD_SNR_DB is dropped BEFORE any /api/stt request.
 *
 * Push-to-talk (Noisy venue: Hold Space) bypasses the gate: speech the presenter holds the key
 * for is always sent, however softly it is said.
 */
export const NEAR_FIELD_SNR_DB = 7;
/** The floor needs this much quiet listening before the gate applies (never blocks the first words). */
export const FLOOR_WARMUP_MS = 2000;
/** EMA weight per ~100 ms tick: the floor follows a changing hall within a few seconds. */
const FLOOR_ALPHA = 0.08;
/** A floor below this is digital silence (noise suppression): never gate against it. */
const FLOOR_MIN_DB = -75;

export class AmbientFloor {
  private db: number | null = null;
  private quietMs = 0;

  /** One analyser tick (dBFS) - ignored while a person or the assistant is talking. */
  feed(dbfs: number, tickMs: number, ctx: { speech?: boolean; botSpeaking?: boolean } = {}): void {
    if (ctx.speech || ctx.botSpeaking || !Number.isFinite(dbfs)) return;
    this.db = this.db === null ? dbfs : this.db + FLOOR_ALPHA * (dbfs - this.db);
    this.quietMs += tickMs;
  }

  /** The learnt floor (dBFS), or null while warming up. */
  get floorDb(): number | null {
    if (this.db === null || this.quietMs < FLOOR_WARMUP_MS) return null;
    return Math.max(this.db, FLOOR_MIN_DB);
  }

  reset(): void {
    this.db = null;
    this.quietMs = 0;
  }
}

/**
 * Speech level of a VAD segment (16 kHz mono): the 90th-percentile 50 ms window level. A short
 * "हाँ" is ~250 ms of a ~1.1 s segment (300 ms pre-pad + 550 ms redemption tail of silence), so the
 * voiced windows are the loudest few - the silence around them never dilutes the level.
 */
export function segmentSpeechDb(audio: Float32Array, rate = 16000): number {
  const win = Math.max(1, Math.round(rate * 0.05));
  const levels: number[] = [];
  for (let i = 0; i + win <= audio.length; i += win) {
    const db = rmsDbfs(audio.subarray(i, i + win));
    if (Number.isFinite(db)) levels.push(db);
  }
  if (!levels.length) return rmsDbfs(audio);
  levels.sort((a, b) => a - b);
  return levels[Math.min(levels.length - 1, Math.floor(levels.length * 0.9))];
}

export type NearFieldVerdict = 'send' | 'drop_far_field' | 'drop_ptt_not_held';

/**
 * - PTT mode on: only segments that overlapped a key / touch hold are sent - and those always are
 *   (the SNR gate is bypassed for intentional push-to-talk);
 * - otherwise: drop when the segment is less than NEAR_FIELD_SNR_DB above the learnt floor.
 */
export function nearFieldVerdict(segDb: number, floorDb: number | null, ptt: { enabled: boolean; held: boolean }): { verdict: NearFieldVerdict; snr: number | null } {
  const snr = floorDb === null || !Number.isFinite(segDb) ? null : segDb - floorDb;
  if (ptt.enabled) return { verdict: ptt.held ? 'send' : 'drop_ptt_not_held', snr };
  if (snr !== null && snr < NEAR_FIELD_SNR_DB) return { verdict: 'drop_far_field', snr };
  return { verdict: 'send', snr };
}
