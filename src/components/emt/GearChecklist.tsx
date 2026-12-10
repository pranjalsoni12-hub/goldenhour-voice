import { gearForState } from '../../logic/gear';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { Card } from '../ui/Card';
import { CheckIcon } from '../ui/Icons';
import { VoiceGuide } from '../ui/VoiceGuide';

/**
 * Gear prep from the bystander's report (and a low SpO2): tick by tap or by voice ("collar
 * ready", "all gear ready"). Synced to every tab; items still to prep glow amber.
 */
export function GearChecklist() {
  const { state, handle } = useStore();
  const items = gearForState(state);
  const ready = new Set(state.gearReady);
  const done = items.filter((i) => ready.has(i.item)).length;

  return (
    <Card
      title="Gear prep checklist"
      right={
        items.length > 0 && (
          <span data-testid="gear-count" className={cn('text-xs font-semibold', done === items.length ? 'text-emerald-600' : 'text-slate-500')}>
            {done}/{items.length} Ready
          </span>
        )
      }
    >
      {items.length === 0 ? (
        <p className="text-sm text-slate-400">Builds from the bystander report: head injury → collar, dressings, suction, oxygen; not breathing → BVM, AED, oxygen; bleeding → dressings, tourniquet, IV.</p>
      ) : (
        <ul className="space-y-1.5" data-testid="gear-list">
          {items.map(({ item, because }) => {
            const on = ready.has(item);
            return (
              <li key={item}>
                <button
                  type="button"
                  data-testid="gear-item"
                  data-ready={on}
                  onClick={() => handle.dispatch({ type: 'SET_GEAR_READY', items: [item], ready: !on })}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left ring-1 transition',
                    on ? 'bg-emerald-50 ring-emerald-200' : 'bg-amber-50/60 ring-amber-300 hover:bg-amber-50',
                  )}
                >
                  <span className={cn('grid h-5 w-5 shrink-0 place-items-center rounded-md ring-1', on ? 'bg-emerald-600 text-white ring-emerald-600' : 'bg-white ring-amber-400')}>
                    {on && <CheckIcon className="h-3.5 w-3.5" />}
                  </span>
                  <span className={cn('flex-1 text-sm font-semibold', on && 'text-emerald-800 line-through decoration-emerald-400')}>{item}</span>
                  <span className="text-right text-[11px] text-slate-400">{on ? 'ready' : because.map((b) => b.replace(/_/g, ' ')).join(', ')}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <VoiceGuide examples={['Collar ready', 'Oxygen and suction ready', 'All gear ready']} />
    </Card>
  );
}
