import { useNow } from '../hooks/useNow';
import { routeLines, SIMULATED_TAG, UNIT_LABEL } from '../logic/telemetry';
import { useStore } from '../state/store';
import { cn } from '../utils/misc';
import { RouteMiniMap } from './RouteMiniMap';

/**
 * Live 108 tracker (?view=track, or "Track Ambulance Live →" in the WhatsApp card): the moving
 * unit, Stop 1 (accident site) and Stop 2 (destination hospital, redrawn at once after a
 * divert), with ticking distance / ETA. An overlay: the call on the screen below keeps going.
 */
export function LiveTrackerView() {
  const { state, handle } = useStore();
  const now = useNow(1000);
  const lines = routeLines(state, now);
  return (
    <section className="absolute inset-0 z-30 overflow-y-auto bg-slate-950 text-slate-100" data-testid="live-tracker" aria-label="Live 108 ambulance tracking">
      <div className="mx-auto max-w-3xl space-y-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handle.setLocal({ tracker: false })}
            className="rounded-full border border-slate-700 px-3 py-1.5 text-sm font-semibold hover:bg-slate-800"
          >
            ← Back
          </button>
          <h2 className="text-base font-bold">🚑 {UNIT_LABEL}</h2>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">{SIMULATED_TAG}</span>
          {lines && <span className="ml-auto rounded-full bg-rose-600/20 px-2.5 py-1 text-xs font-bold text-rose-200" data-testid="tracker-status">{lines.erStatus}</span>}
        </div>
        {!lines ? (
          <p className="rounded-xl border border-dashed border-slate-700 p-6 text-center text-sm text-slate-400">
            No ambulance dispatched yet. Tracking starts as soon as a 108 case begins.
          </p>
        ) : (
          <>
            <RouteMiniMap size="large" interactive={false} />
            <div className="grid gap-2 sm:grid-cols-2">
              {lines.stop1 && (
                <p className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold tabular-nums" data-testid="tracker-stop1">
                  {lines.stop1}
                </p>
              )}
              <p
                className={cn(
                  'rounded-lg px-3 py-2 text-sm font-semibold tabular-nums',
                  lines.badge === 'diverted' ? 'bg-amber-400/15 text-amber-200' : lines.badge === 'confirmed' ? 'bg-emerald-500/15 text-emerald-200' : 'bg-slate-900',
                )}
                data-testid="tracker-stop2"
              >
                {lines.stop2}
              </p>
            </div>
            {lines.badge && (
              <p className={cn('text-xs font-black uppercase tracking-wide', lines.badge === 'confirmed' ? 'text-emerald-300' : 'text-amber-300')}>
                {lines.badge === 'confirmed' ? `ER confirmed · bay ready at ${lines.hospitalName}` : `Diverted → ${lines.hospitalName}`}
              </p>
            )}
            <a href={lines.navigate.href} target="_blank" rel="noreferrer" className="inline-block text-sm font-semibold text-sky-300 underline-offset-2 hover:underline">
              {lines.navigate.label} ↗
            </a>
          </>
        )}
      </div>
    </section>
  );
}
