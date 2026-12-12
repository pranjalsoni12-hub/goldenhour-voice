import { useNow } from '../../hooks/useNow';
import { routeLines, SIMULATED_TAG, UNIT_LABEL } from '../../logic/telemetry';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { RouteMiniMap } from '../RouteMiniMap';
import { CallerBadge, LocationBadge } from '../LocationBadge';
import { buildReadiness } from '../../logic/readiness';

/**
 * ER route banner: live 108 status ("108 En Route to Scene" → "At Scene" → "Inbound to ER ·
 * X km · Y min"), both legs before pickup, and the same mini-map as the EMT screen.
 */
export function ErRouteBanner() {
  const { state } = useStore();
  const now = useNow(1000);
  const lines = routeLines(state, now);
  if (!lines) return null;
  // Accepted is not "bay ready": the badge says how far the prep actually is.
  const items = buildReadiness(state);
  const prep = { ready: items.filter((it) => state.erReady.includes(it.id)).length, total: items.length };
  return (
    <section className="grid gap-3 rounded-2xl bg-slate-900 p-3 text-slate-100 shadow-md" data-testid="er-route-banner">
      <RouteMiniMap />
      <div className="min-w-0 space-y-1.5 self-center">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-rose-600 px-3 py-1 text-sm font-black shadow" data-testid="er-108-status">
            {lines.erStatus}
          </span>
          <span className="text-xs text-slate-400">
            {UNIT_LABEL} · {SIMULATED_TAG}
          </span>
          {lines.badge && (
            <span className={cn('rounded px-1.5 py-0.5 text-[10px] font-black uppercase tracking-wide', lines.badge === 'confirmed' ? 'bg-emerald-500 text-white' : 'bg-amber-400 text-slate-950')}>
              {lines.badge === 'confirmed' ? `ER accepted · bay prep ${prep.ready}/${prep.total}` : `Referred → ${lines.hospitalName}`}
            </span>
          )}
        </div>
        <LocationBadge state={state} tone="dark" />
        <CallerBadge state={state} tone="dark" />
        {lines.stop1 && <p className="text-sm font-semibold tabular-nums">{lines.stop1}</p>}
        <p className={cn('text-sm font-semibold tabular-nums', lines.badge === 'diverted' && 'text-amber-300', lines.badge === 'confirmed' && 'text-emerald-300')} data-testid="er-stop2">
          {lines.stop2}
        </p>
      </div>
    </section>
  );
}
