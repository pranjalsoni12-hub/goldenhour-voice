import { AMBULANCE_KIT, gearForState } from '../../logic/gear';
import { recommendedFromCall } from '../../logic/traumaIndicators';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { formatTime } from '../../utils/time';
import { Card } from '../ui/Card';
import { CheckIcon } from '../ui/Icons';
import { VoiceGuide } from '../ui/VoiceGuide';

/**
 * The ambulance kit: every item starts Available on board. Items this patient needs (from the
 * bystander's report and a low SpO2) are highlighted; "collar ready" marks one prepped, and a
 * tap or "collar applied" / "oxygen lagaya hai" marks it Applied with the time - synced live to
 * the ER Trauma Bay as a pre-hospital intervention.
 */
export function GearChecklist() {
  const { state, handle } = useStore();
  const needed = new Map(gearForState(state).map((g) => [g.item, g]));
  const ready = new Set(state.gearReady);
  const applied = new Map(state.gearApplied.map((g) => [g.item, g.at]));
  // Gear the bystander's reported cues call for ("कान से खून" -> collar, suction, oxygen) is tagged
  // "Recommended · from call" and staged first among the items not yet applied.
  const fromCall = recommendedFromCall(state.voiceIndicators);
  const rank = (i: string) => (applied.has(i) ? 2 : fromCall.has(i) ? 0 : 1);
  const kit = [...new Set([...needed.keys(), ...AMBULANCE_KIT])].sort((a, b) => rank(a) - rank(b));
  const neededDone = [...needed.keys()].filter((i) => ready.has(i) || applied.has(i)).length;
  // The count is the whole kit on board (a live test read "0/7 Ready" above 9 listed items).
  const kitDone = kit.filter((i) => ready.has(i) || applied.has(i)).length;

  return (
    <Card
      title="Gear · ambulance kit"
      right={
        <span data-testid="gear-count" className={cn('text-xs font-semibold', needed.size && neededDone === needed.size ? 'text-emerald-600' : 'text-slate-500')}>
          {`${kitDone}/${kit.length} Ready`}
          {needed.size > 0 && neededDone < needed.size && ` · ${needed.size - neededDone} needed`}
          {applied.size > 0 && ` · ${applied.size} applied`}
        </span>
      }
    >
      <ul className="space-y-1.5" data-testid="gear-list">
        {kit.map((item) => {
          const need = needed.get(item);
          const at = applied.get(item);
          const prepped = ready.has(item);
          const status = at !== undefined ? 'applied' : prepped ? 'ready' : 'available';
          return (
            <li key={item}>
              <button
                type="button"
                data-testid="gear-item"
                data-status={status}
                data-ready={status !== 'available'}
                data-needed={Boolean(need)}
                data-from-call={fromCall.has(item)}
                onClick={() => handle.dispatch({ type: 'APPLY_GEAR', items: [item], applied: at === undefined })}
                title={at === undefined ? 'Tap when it is on the patient (Applied)' : 'Tap to undo Applied'}
                className={cn(
                  'flex w-full items-center gap-3 rounded-xl px-3 py-1.5 text-left ring-1 transition',
                  status === 'applied' && 'bg-emerald-50 ring-emerald-200',
                  status === 'ready' && 'bg-sky-50 ring-sky-200',
                  status === 'available' && (need ? 'bg-amber-50/70 ring-amber-300 hover:bg-amber-50' : 'bg-white ring-slate-200 hover:bg-slate-50'),
                )}
              >
                <span className={cn('grid h-5 w-5 shrink-0 place-items-center rounded-md ring-1', status === 'applied' ? 'bg-emerald-600 text-white ring-emerald-600' : 'bg-white ring-slate-300')}>
                  {status === 'applied' && <CheckIcon className="h-3.5 w-3.5" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={cn('block text-sm font-semibold', !need && status === 'available' && 'text-slate-600')}>{item}</span>
                  {fromCall.has(item) && status !== 'applied' && (
                    <span data-testid="gear-from-call" className="mr-1 inline-block rounded-full bg-violet-100 px-1.5 text-[10px] font-bold text-violet-800 ring-1 ring-violet-200">
                      Recommended · from call
                    </span>
                  )}
                  {need && status === 'available' && <span className="block truncate text-[11px] text-amber-700">{need.because.map((b) => b.replace(/_/g, ' ')).join(', ')}</span>}
                </span>
                <span
                  className={cn(
                    'shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wide',
                    status === 'applied' && 'bg-emerald-600 text-white',
                    status === 'ready' && 'bg-sky-600 text-white',
                    status === 'available' && 'bg-slate-100 text-slate-500',
                  )}
                >
                  {status === 'applied' ? `Applied ${formatTime(at!)}` : status === 'ready' ? 'Prepped' : 'Available'}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <VoiceGuide examples={['Collar ready', 'Collar applied', 'Oxygen lagaya hai', 'IV chalu']} />
    </Card>
  );
}
