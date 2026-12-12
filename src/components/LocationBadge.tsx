import { APPROX_CORRIDOR } from '../logic/landmarks';
import type { LocationSource, SharedState } from '../types';
import { cn } from '../utils/misc';

const SOURCE_LABEL: Record<LocationSource, string> = {
  gps: 'GPS',
  whatsapp_pin: 'WhatsApp Pin',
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

export function LocationBadge({ state, tone = 'light', className }: { state: Pick<SharedState, 'locationSource' | 'spokenLocation'>; tone?: 'light' | 'dark'; className?: string }) {
  const src = state.locationSource;
  if (!src) return null;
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
