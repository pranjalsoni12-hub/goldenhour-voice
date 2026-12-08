import { useNow } from '../../hooks/useNow';
import { routeLines, SIMULATED_TAG, UNIT_LABEL } from '../../logic/telemetry';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { RouteMiniMap } from '../RouteMiniMap';

/**
 * EMT route banner: the shared two-stop mini-map plus live legs. Before pickup it shows
 * Stop 1 (accident site) and Stop 2 (hospital, via the accident site); after pickup the
 * hospital leg only, flipping to "DIVERTED → …" the moment the ER diverts.
 */
export function EmtRouteBanner() {
  const { state } = useStore();
  const now = useNow(1000);
  const lines = routeLines(state, now);
  if (!lines) return null;
  return (
    <section className="grid gap-3 rounded-2xl bg-slate-900 p-3 text-slate-100 shadow-md sm:grid-cols-[minmax(0,320px)_1fr]" data-testid="emt-route-banner">
      <RouteMiniMap />
      <div className="min-w-0 space-y-1.5 self-center">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <b className="text-sm">🚑 {UNIT_LABEL}</b>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">{SIMULATED_TAG}</span>
          {lines.badge && (
            <span className={cn('rounded px-1.5 py-0.5 text-[10px] font-black uppercase tracking-wide', lines.badge === 'confirmed' ? 'bg-emerald-500 text-white' : 'bg-amber-400 text-slate-950')}>
              {lines.badge === 'confirmed' ? 'ER Confirmed · Bay Ready' : 'Diverted'}
            </span>
          )}
        </div>
        {lines.stop1 && (
          <p className="text-sm font-semibold tabular-nums" data-testid="emt-stop1">
            {lines.stop1}
          </p>
        )}
        <p className={cn('text-sm font-semibold tabular-nums', lines.badge === 'diverted' && 'text-amber-300', lines.badge === 'confirmed' && 'text-emerald-300')} data-testid="emt-stop2">
          {lines.stop2}
        </p>
        <a href={lines.navigate.href} target="_blank" rel="noreferrer" className="inline-block text-xs font-semibold text-sky-300 underline-offset-2 hover:underline" data-testid="emt-navigate">
          {lines.navigate.label} ↗
        </a>
      </div>
    </section>
  );
}
