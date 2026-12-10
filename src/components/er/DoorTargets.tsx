import { useNow } from '../../hooks/useNow';
import { doorOpenedAt, DOOR_TARGETS } from '../../logic/erHome';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { formatClock, formatTime } from '../../utils/time';
import { Card } from '../ui/Card';
import { InfoTip } from '../ui/InfoTip';
import { VoiceGuide } from '../ui/VoiceGuide';

const MIN = 60_000;

/**
 * Door-to targets: the clocks start when the patient reaches this ER (the "door"), never at the
 * pre-alert - a live test showed Door-to-Triage "+03:26 overdue" before the ambulance arrived.
 * Each target can be marked Ready ahead of time and Done after (tap or voice: "triage done",
 * "CT ready", "OT ready"). Synced to every tab and recorded in the MLC report.
 */
export function DoorTargets() {
  const { state, handle } = useStore();
  const now = useNow(1000);
  const start = doorOpenedAt(state, now);
  const armed = Boolean(state.erAlert);
  return (
    <Card
      title={
        <span className="inline-flex items-center gap-1.5">
          Door-to targets
          <InfoTip label="door-to targets">
            Time goals from the patient’s arrival at this ER to triage, CT and the operating theatre. The clocks start at the door. Tap a target (or say “CT ready”, “triage done”) to mark it Ready, then Done.
          </InfoTip>
        </span>
      }
      right={<span className="text-xs text-slate-400">{start ? `from arrival ${formatTime(start)}` : 'starts at the door'}</span>}
    >
      <div className="grid grid-cols-3 gap-2" data-testid="door-targets">
        {DOOR_TARGETS.map((t) => {
          const st = state.doorTargets[t.id] ?? {};
          const status = st.doneAt ? 'done' : st.readyAt ? 'ready' : 'open';
          const deadline = start ? start + t.minutes * MIN : null;
          const left = deadline !== null ? deadline - (st.doneAt ?? now) : null;
          const late = left !== null && left < 0;
          return (
            <button
              key={t.id}
              type="button"
              data-testid="door-target"
              data-target={t.id}
              data-status={status}
              disabled={!armed}
              onClick={() => handle.dispatch({ type: 'SET_DOOR_TARGET', target: t.id, status: status === 'open' ? 'ready' : status === 'ready' ? 'done' : 'clear' })}
              className={cn(
                'min-w-0 rounded-xl px-2.5 py-2 text-left ring-1 transition disabled:cursor-not-allowed',
                status === 'done' && 'bg-emerald-50 ring-emerald-300',
                status === 'ready' && 'bg-sky-50 ring-sky-300',
                status === 'open' && (late ? 'bg-red-50 ring-red-300' : 'bg-slate-50 ring-slate-200 hover:bg-slate-100'),
              )}
            >
              <div className="truncate text-[10.5px] font-bold uppercase tracking-wide text-slate-600">{t.label.replace('Door-to-', 'To ')}</div>
              <div className={cn('font-mono text-lg font-bold tabular-nums', late && status === 'open' ? 'text-red-700' : 'text-slate-800')}>
                {left === null ? (status === 'open' ? '--:--' : '✓') : status === 'done' ? formatClock(Math.max(0, st.doneAt! - start!)) : late ? `+${formatClock(-left)}` : formatClock(left)}
              </div>
              <div className="text-[10px] font-semibold uppercase text-slate-500">
                {status === 'done' ? `Done ${formatTime(st.doneAt!)}` : status === 'ready' ? `Ready ${formatTime(st.readyAt!)}` : `${t.minutes} min goal`}
              </div>
            </button>
          );
        })}
      </div>
      <VoiceGuide examples={['Triage done', 'CT ready', 'OT ready']} />
    </Card>
  );
}
