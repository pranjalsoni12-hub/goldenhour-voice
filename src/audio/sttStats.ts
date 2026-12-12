/**
 * Speech-to-text diagnostics for Demo -> Diagnostics, so a presenter can check in two seconds
 * that the cloud recogniser and the Silero VAD are live (and what each request cost):
 *   engine   - 'sarvam' (Sarvam saaras + Silero VAD), 'browser' (Web Speech + RMS meter),
 *              or 'backoff' (browser for a short while after Sarvam failed 3 times in a row)
 *   vad      - the neural VAD's state
 *   sent / ok / failed / dropped - Sarvam requests and segments dropped before any request
 *              (assistant's own playback, or the in-flight cap)
 */
import type { VadState } from './roadNoise';

export type SttEngineLabel = 'sarvam' | 'browser' | 'backoff';

export interface SttStats {
  engine: SttEngineLabel;
  vad: VadState;
  sent: number;
  ok: number;
  failed: number;
  droppedInPlayback: number;
  droppedBusy: number;
  lastReason: string | null;
  lastMs: number | null;
  model: string | null;
  /** Times the user's voice stopped the assistant mid-line (barge-in). */
  bargeIns: number;
  /** Segments dropped by the near-field gate (distant PA / crowd speech) before any request. */
  droppedFarField: number;
  /** Segments dropped because Noisy venue push-to-talk was on and nothing was held. */
  droppedPtt: number;
  /** Median speech-over-floor SNR (dB) of recent segments, null before the floor is learnt. */
  medianSnrDb: number | null;
  /** Which voice detector runs: the Silero neural VAD, the RMS-energy fallback, or none. */
  vadKind: VadKind;
}

export type VadKind = 'silero' | 'energy' | null;

/** 3 Sarvam failures in a row -> browser recogniser for 30 s, then Sarvam again (never latched). */
export const STT_FAILS_BEFORE_BACKOFF = 3;
export const STT_BACKOFF_MS = 30_000;

const initial = (): SttStats => ({
  engine: 'browser',
  vad: 'off',
  sent: 0,
  ok: 0,
  failed: 0,
  droppedInPlayback: 0,
  droppedBusy: 0,
  lastReason: null,
  lastMs: null,
  model: null,
  bargeIns: 0,
  droppedFarField: 0,
  droppedPtt: 0,
  medianSnrDb: null,
  vadKind: null,
});
let snrs: number[] = [];

let stats: SttStats = initial();
let failStreak = 0;
let backoffUntil = 0;
let backoffTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((l) => l());

function patch(p: Partial<SttStats>): void {
  stats = { ...stats, ...p };
  emit();
}

export const sttStats = (): SttStats => stats;

export function onSttStatsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const setSttEngine = (engine: SttEngineLabel) => stats.engine !== engine && patch({ engine });
export const setVadState = (vad: VadState) => stats.vad !== vad && patch({ vad });
export const setVadKind = (vadKind: VadKind) => stats.vadKind !== vadKind && patch({ vadKind });
export const noteSttSent = () => patch({ sent: stats.sent + 1 });
export const noteDroppedInPlayback = () => patch({ droppedInPlayback: stats.droppedInPlayback + 1 });
export const noteDroppedBusy = () => patch({ droppedBusy: stats.droppedBusy + 1 });
export const noteBargeIn = () => patch({ bargeIns: stats.bargeIns + 1 });

/** One near-field verdict (Demo -> Diagnostics: "far-field dropped N · median SNR x dB"). */
export function noteNearField(verdict: 'send' | 'drop_far_field' | 'drop_ptt_not_held', snr: number | null): void {
  if (snr !== null) snrs = [...snrs.slice(-19), snr];
  const sorted = [...snrs].sort((a, b) => a - b);
  const medianSnrDb = sorted.length ? Math.round(sorted[Math.floor(sorted.length / 2)] * 10) / 10 : null;
  patch({
    medianSnrDb,
    ...(verdict === 'drop_far_field' ? { droppedFarField: stats.droppedFarField + 1 } : {}),
    ...(verdict === 'drop_ptt_not_held' ? { droppedPtt: stats.droppedPtt + 1 } : {}),
  });
}

export const sarvamBackingOff = (now = Date.now()) => now < backoffUntil;
let backoffAnnounced = 0;
/** True once per backoff period (the first caller after it started tells its owner). */
export function sarvamBackoffJustStarted(now = Date.now()): boolean {
  if (!sarvamBackingOff(now) || backoffAnnounced === backoffUntil) return false;
  backoffAnnounced = backoffUntil;
  return true;
}

/** A Sarvam result: success resets the streak; the 3rd failure in a row starts the backoff. */
export function noteSttResult(r: { ok: true; ms: number; model?: string | null } | { ok: false; reason: string }, now = Date.now()): void {
  if (r.ok) {
    failStreak = 0;
    patch({ ok: stats.ok + 1, lastMs: r.ms, model: r.model ?? stats.model });
    return;
  }
  failStreak += 1;
  const p: Partial<SttStats> = { failed: stats.failed + 1, lastReason: r.reason };
  if (failStreak >= STT_FAILS_BEFORE_BACKOFF) {
    failStreak = 0;
    backoffUntil = now + STT_BACKOFF_MS;
    clearTimeout(backoffTimer);
    // Wake the owners when the backoff ends so they switch back to Sarvam by themselves.
    backoffTimer = setTimeout(emit, STT_BACKOFF_MS + 10);
  }
  patch(p);
}

/** Tests / Reset. */
export function resetSttStats(): void {
  stats = initial();
  snrs = [];
  failStreak = 0;
  backoffUntil = 0;
  clearTimeout(backoffTimer);
  emit();
}

/** "STT: Sarvam + Silero VAD" / "STT: Browser (RMS meter)" / "STT: Browser · Sarvam backoff". */
export function sttEngineLabel(s: SttStats = stats): string {
  if (s.engine === 'backoff') return 'STT: Browser · Sarvam backoff';
  if (s.engine === 'sarvam') {
    if (s.vad === 'on') return 'STT: Sarvam + Silero VAD';
    // The Doctor's Hub mic is tap-to-talk: between voice notes the VAD is simply idle.
    if (s.vad === 'off') return 'STT: Sarvam · VAD idle (tap-to-talk)';
    return s.vad === 'loading' ? 'STT: Sarvam (VAD loading)' : 'STT: Sarvam · VAD unavailable';
  }
  return 'STT: Browser (RMS meter)';
}
