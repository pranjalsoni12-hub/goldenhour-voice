import { locationLocked } from '../logic/media';
import type { SharedState } from '../types';

/**
 * Tab 1 is ONE phone. What that phone shows is decided here (pure, so it is unit-tested):
 *  - the 108 voice call on a numeric keypad (every caller; the only screen on a basic phone);
 *  - the 108 Live Browser Companion, only after a smartphone caller opened the SMS link, in the
 *    same phone, while the call itself carries on hands-free.
 */
export type PhoneView = 'keypad' | 'companion';

type S = Pick<SharedState, 'started' | 'smartphone' | 'handoffAt' | 'phase' | 'cprPausedAt' | 'demoFallbacks' | 'locationLockedAt' | 'ambulance' | 'callEndedAt'>;

/** A basic phone (said on the call, or Force Basic Phone): never the browser companion. */
export const isBasicPhone = (s: Pick<SharedState, 'smartphone' | 'demoFallbacks'>): boolean => s.smartphone === false || Boolean(s.demoFallbacks?.basicPhone);

/**
 * The screen shown: the companion only when the link is open and the caller chose it. The browser
 * page stays open when the call drops - its "Reconnect Call" button brings the 108 call back.
 */
export function phoneView(s: S, wanted: PhoneView): PhoneView {
  if (!s.started || isBasicPhone(s) || s.smartphone !== true) return 'keypad';
  return wanted;
}

/** "SMS · 108 Emergency: Open live link" - from the moment the call connects, until opened / dismissed. */
export const smsBannerVisible = (s: S, dismissed: boolean): boolean =>
  s.started && !dismissed && s.smartphone === null && !isBasicPhone(s) && s.handoffAt === null && s.callEndedAt === null;

/** The interactive CPR module: STRICTLY while CPR runs (paused included) and before the handoff; never on a basic phone. */
export const cprModuleVisible = (s: S): boolean => s.phase === 'cpr' && s.handoffAt === null && !isBasicPhone(s);

/** "110 BPM Audio CPR Count Active" on the keypad call: CPR running on a smartphone. A basic phone stays a clean keypad - the count is her voice only. */
export const audioCprActive = (s: S): boolean => s.phase === 'cpr' && s.handoffAt === null && s.cprPausedAt === null && !isBasicPhone(s);

/** The ambulance ETA / tracker card: ONLY once the location is locked (never "on its way" blind). */
export const trackerVisible = (s: S): boolean => locationLocked(s) && s.ambulance !== null && s.handoffAt === null;

/** The keypad: 1-9, *, 0, # (key 1 is the DTMF fallback trigger for CPR). */
export const KEYPAD: ReadonlyArray<{ key: string; sub: string }> = [
  { key: '1', sub: 'CPR' },
  { key: '2', sub: 'ABC' },
  { key: '3', sub: 'DEF' },
  { key: '4', sub: 'GHI' },
  { key: '5', sub: 'JKL' },
  { key: '6', sub: 'MNO' },
  { key: '7', sub: 'PQRS' },
  { key: '8', sub: 'TUV' },
  { key: '9', sub: 'WXYZ' },
  { key: '*', sub: '' },
  { key: '0', sub: '+' },
  { key: '#', sub: '' },
];

/** The live link the SMS carries (shown in the banner and the companion's address bar). */
export const LIVE_LINK = '108.gov.in/live/108-case';

/** Call duration: frozen at the handoff or when the call ended, never negative. */
export const callElapsed = (s: { crashTime: number | null; handoffAt: number | null; callEndedAt?: number | null }, now: number): number =>
  s.crashTime ? Math.max(0, (s.handoffAt ?? s.callEndedAt ?? now) - s.crashTime) : 0;
