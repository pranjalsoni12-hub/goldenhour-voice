import { capabilityFor, homeHospital, referredAway } from '../../logic/erHome';
import { destinationOf } from '../../logic/referral';
import { buildReadiness } from '../../logic/readiness';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { Card } from '../ui/Card';
import { CheckIcon } from '../ui/Icons';
import { InfoTip } from '../ui/InfoTip';
import { VoiceGuide } from '../ui/VoiceGuide';

/**
 * Hospital readiness for THIS hospital (the pre-alerted ER): what the patient needs, whether it
 * is Available here (baseline profile from the hospital's specialties) or Missing - and which
 * nearby hospital covers the gap - plus the prep tick for this patient (tap or "airway tray
 * ready"). Shared state: the ER assistant sees the ticks and never claims one that isn't there.
 */
export function ReadinessChecklist() {
  const { state, handle } = useStore();
  const items = buildReadiness(state);
  const home = homeHospital(state);
  const ready = new Set(state.erReady);
  const caps = items.map((it) => ({ it, cap: capabilityFor(home, it.id) }));
  const available = caps.filter((c) => c.cap.available).length;
  const done = items.filter((i) => ready.has(i.id)).length;

  return (
    <Card
      title={
        <span className="inline-flex items-center gap-1.5">
          Hospital readiness
          <InfoTip label="hospital readiness">
            What this patient needs and whether this hospital has it today. Missing items show which nearby hospital covers the gap; tick prep items by tap or say “airway tray ready”.
          </InfoTip>
        </span>
      }
      right={
        items.length > 0 && (
          <span data-testid="readiness-count" className="text-right text-xs font-semibold text-slate-500">
            {available}/{items.length} available here · prep {done}/{items.length}
          </span>
        )
      }
    >
      {items.length === 0 ? (
        <p className="text-sm text-slate-400">Auto-builds from the incoming case (flags + confirmed vitals).</p>
      ) : (
        <>
          <p className="mb-2 text-xs text-slate-500">
            {home.name}
            {available < items.length && (
              <>
                {' · '}
                <span className="inline-flex items-center gap-1 font-semibold text-red-700">
                  {items.length - available} capability gap{items.length - available > 1 ? 's' : ''}
                  <InfoTip label="capability gaps">
                    Needs this hospital cannot meet on site (e.g. no neurosurgeon). If a gap is critical, refer the patient to the hospital that covers it.
                  </InfoTip>
                </span>
              </>
            )}
          </p>
          {referredAway(state) && (
            <p data-testid="readiness-referred" className="mb-2 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 ring-1 ring-emerald-200">
              ✓ Referred to {destinationOf(state).name} — the gaps below are covered there.
            </p>
          )}
          <ul className="space-y-1.5">
            {/* Missing capabilities first: what the doctor must decide on is at the top. */}
            {[...caps].sort((a, b) => Number(a.cap.available) - Number(b.cap.available)).map(({ it, cap }) => {
              const on = ready.has(it.id);
              return (
                <li key={it.id}>
                  <button
                    type="button"
                    data-testid="readiness-item"
                    data-ready={on}
                    data-available={cap.available}
                    onClick={() => handle.dispatch({ type: 'SET_ER_READY', ids: [it.id], ready: !on })}
                    className={cn(
                      'flex w-full items-start gap-3 rounded-xl px-3 py-2 text-left ring-1 transition',
                      on ? 'bg-emerald-50 ring-emerald-200' : cap.available ? 'bg-white ring-slate-200 hover:bg-slate-50' : 'bg-red-50/60 ring-red-200 hover:bg-red-50',
                    )}
                  >
                    <span className={cn('mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md ring-1', on ? 'bg-emerald-600 text-white ring-emerald-600' : 'ring-slate-300')}>
                      {on && <CheckIcon className="h-3.5 w-3.5" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cn('block text-sm font-semibold', on && 'text-emerald-800 line-through decoration-emerald-400')}>{it.item}</span>
                      <span className="text-[11px] text-slate-400">{it.because}</span>
                    </span>
                    <span
                      className={cn(
                        'shrink-0 rounded-full px-2 py-0.5 text-right text-[10px] font-bold leading-tight',
                        cap.available ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' : 'bg-red-600 text-white',
                      )}
                    >
                      {cap.available ? 'Available' : `Missing${cap.coveredBy ? ` → ${cap.coveredBy.name.split(' ').slice(0, 2).join(' ')}` : ''}`}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <VoiceGuide examples={['Airway tray ready', 'CT and blood ready', "We're ready"]} />
    </Card>
  );
}
