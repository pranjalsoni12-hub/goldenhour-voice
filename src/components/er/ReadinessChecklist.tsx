import { buildReadiness } from '../../logic/readiness';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { Card } from '../ui/Card';
import { CheckIcon } from '../ui/Icons';
import { VoiceGuide } from '../ui/VoiceGuide';

export function ReadinessChecklist() {
  const { state, handle } = useStore();
  const items = buildReadiness(state);
  // Shared state: ticks by tap or by voice ("airway tray ready") sync to every tab and the ER assistant sees them.
  const ready = new Set(state.erReady);
  const done = items.filter((i) => ready.has(i.id)).length;

  return (
    <Card
      title="Hospital readiness"
      right={items.length > 0 && <span className="text-xs font-semibold text-slate-500">{done}/{items.length} ready</span>}
    >
      {items.length === 0 ? (
        <p className="text-sm text-slate-400">Auto-builds from the incoming case (flags + confirmed vitals).</p>
      ) : (
        <ul className="space-y-1.5">
          {items.map((it) => {
            const on = ready.has(it.id);
            return (
              <li key={it.id}>
                <button
                  type="button"
                  data-testid="readiness-item"
                  data-ready={on}
                  onClick={() => handle.dispatch({ type: 'SET_ER_READY', ids: [it.id], ready: !on })}
                  className={cn(
                    'flex w-full items-start gap-3 rounded-xl px-3 py-2 text-left ring-1 transition',
                    on ? 'bg-emerald-50 ring-emerald-200' : 'bg-white ring-slate-200 hover:bg-slate-50',
                  )}
                >
                  <span
                    className={cn(
                      'mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md ring-1',
                      on ? 'bg-emerald-600 text-white ring-emerald-600' : 'ring-slate-300',
                    )}
                  >
                    {on && <CheckIcon className="h-3.5 w-3.5" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cn('block text-sm font-semibold', on && 'text-emerald-800 line-through decoration-emerald-400')}>{it.item}</span>
                    <span className="text-[11px] text-slate-400">{it.because}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <VoiceGuide examples={['Airway tray ready', 'CT and blood ready', "We're ready"]} />
    </Card>
  );
}
