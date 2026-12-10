import type { LocalState, SharedState } from '../types';

/**
 * Where the phone-call screens may appear:
 *  - the ringing "108 GoldenHour Voice" call-back is the BYSTANDER's call start (shown on first
 *    load and after Reset Demo until answered / declined, never once a case is running);
 *  - the crew's dispatch alert is a slim, non-blocking banner on the EMT / ER screens - never a
 *    modal over a dashboard that is being presented.
 */
export function bystanderCallVisible(local: Pick<LocalState, 'view' | 'incomingCall' | 'inspector'>, s: Pick<SharedState, 'started'>): boolean {
  return local.view === 'bystander' && local.incomingCall && !local.inspector && !s.started;
}

export function dispatchBannerVisible(local: Pick<LocalState, 'view' | 'dismissedCallAt' | 'inspector'>, s: Pick<SharedState, 'alertCall' | 'started'>): boolean {
  const call = s.alertCall;
  return s.started && call !== null && call.mode === 'simulated' && (local.view === 'emt' || local.view === 'er') && !local.inspector && local.dismissedCallAt !== call.at;
}
