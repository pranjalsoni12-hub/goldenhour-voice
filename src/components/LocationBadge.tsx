import { APPROX_CORRIDOR } from '../logic/landmarks';
import { callerLabel, locationLocked } from '../logic/media';
import type { LocationSource, SharedState } from '../types';
import { cn } from '../utils/misc';

const SOURCE_LABEL: Record<LocationSource, string> = {
  gps: 'GPS',
  link_pin: 'Live Link Pin',
  spoken_landmark: 'Spoken Landmark',
  corridor_approx: 'Approx. corridor',
};

/** Where the crash is, and how we know: "Location: Spoken Landmark · Silk Board flyover". */
export function locationText(s: Pick<SharedState, 'locationSource' | 'spokenLocation'>): string | null {
  const src = s.locationSource;
  if (!src) return null;
  if (src === 'spoken_landmark') return s.spokenLocation?.text ?? APPROX_CORRIDOR;
  if (src === 'corridor_approx') return APPROX_CORRIDOR;
  return s.spokenLocation ? `near ${s.spokenLocation.text}` : null;
}

type BadgeState = Pick<SharedState, 'locationSource' | 'spokenLocation' | 'locationLockedAt'> & Partial<Pick<SharedState, 'started'>>;

export function LocationBadge({ state, tone = 'light', className }: { state: BadgeState; tone?: 'light' | 'dark'; className?: string }) {
  const src = state.locationSource;
  if (!src) return null;
  // Never "dispatched" to a place nobody confirmed: until the caller names a landmark or shares the
  // link pin, every screen says the unit is waiting for the location.
  if (state.started !== false && !locationLocked(state)) {
    return (
      <span
        data-testid="location-badge"
        data-source="awaiting"
        className={cn(
          'inline-flex min-w-0 max-w-full items-center gap-1 truncate rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1',
          className,
          tone === 'dark' ? 'bg-amber-300/20 text-amber-100 ring-amber-200/40' : 'bg-amber-50 text-amber-900 ring-amber-200',
        )}
      >
        📍 Awaiting caller location · not dispatched
      </span>
    );
  }
  const weak = src === 'corridor_approx';
  return (
    <span
      data-testid="location-badge"
      data-source={src}
      title={state.spokenLocation ? `Caller said: "${state.spokenLocation.quote}"` : undefined}
      className={cn(
        'inline-flex min-w-0 max-w-full items-center gap-1 truncate rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1',
        className,
        tone === 'dark'
          ? weak
            ? 'bg-amber-300/20 text-amber-100 ring-amber-200/40'
            : 'bg-white/15 text-white ring-white/30'
          : weak
            ? 'bg-amber-50 text-amber-900 ring-amber-200'
            : 'bg-sky-50 text-sky-900 ring-sky-200',
      )}
    >
      📍 Location: {SOURCE_LABEL[src]}
      {locationText(state) && (
        <>
          {' · '}
          <span className="truncate font-bold">{locationText(state)}</span>
        </>
      )}
    </span>
  );
}

/**
 * The caller, for the records - on EMT, ER and the Hub from the first second: "Caller: Rahul" /
 * "Anonymous (Good Samaritan)", plus "Call ended · case live" when the bystander hung up.
 */
export function CallerBadge({ state, tone = 'light', className }: { state: Pick<SharedState, 'callerName' | 'callEndedAt' | 'started'>; tone?: 'light' | 'dark'; className?: string }) {
  if (!state.started) return null;
  const label = callerLabel(state);
  const pill = (dark: string, light: string) => cn('inline-flex min-w-0 items-center gap-1 truncate rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1', tone === 'dark' ? dark : light);
  return (
    <span className={cn('inline-flex min-w-0 flex-wrap items-center gap-1', className)}>
      <span data-testid="caller-badge" className={pill('bg-white/15 text-white ring-white/30', 'bg-slate-50 text-slate-800 ring-slate-200')}>
        👤 Caller: <span className="truncate font-bold">{label ?? 'name not given yet'}</span>
      </span>
      {state.callEndedAt !== null && (
        <span data-testid="call-ended-badge" className={pill('bg-slate-300/20 text-slate-100 ring-slate-200/40', 'bg-slate-100 text-slate-700 ring-slate-300')}>
          📵 Call ended · case live
        </span>
      )}
    </span>
  );
}
