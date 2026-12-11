import { liveAmbulance } from '../../logic/telemetry';
import { useEngines } from '../../hooks/useEngines';
import { useNow } from '../../hooks/useNow';
import { displayTriage, triageForState } from '../../logic/triage';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { formatAgo, formatTime } from '../../utils/time';
import { TriageBadge } from '../TriageBadge';
import { Switch } from '../ui/Switch';
import { Countdown } from './Countdown';
import { ErPreAlert } from './ErPreAlert';

const MIN = 60_000;

export function StatusBar() {
  const { state } = useStore();
  const { emt } = useEngines();
  const now = useNow(1000);
  const triage = triageForState(state);
  const level = displayTriage(state);
  const reasons = state.started ? triage.reasons : ['No active case'];
  // Arrival is a fact once the unit is at the scene, has the patient, or the crew took over -
  // never a "Mark arrived at scene" button next to "Inbound to ER" (a live test showed both).
  const amb = state.ambulance;
  const arrived = state.arrivedAt ?? (state.handoffAt ?? amb?.pickedUpAt ?? null);
  const atScene = !arrived && liveAmbulance(state, now)?.status === 'at_scene';

  return (
    <div className="flex flex-wrap items-center gap-4 rounded-2xl bg-white p-3 shadow-sm ring-1 ring-slate-200">
      <TriageBadge level={level} title={reasons.join('; ')} />
      <div className="min-w-[10rem] text-sm">
        <div className="font-mono font-semibold text-slate-800">{state.caseId ?? 'No active case'}</div>
        <div className="text-xs text-slate-500">
          {state.crashTime ? `Crash ${formatTime(state.crashTime)} · ${formatAgo(now - state.crashTime)} ago` : 'Crash clock not started'}
        </div>
        <div className="text-xs text-slate-500">{reasons.join(' · ')}</div>
      </div>

      <button
        type="button"
        disabled={!state.started || Boolean(arrived) || atScene}
        onClick={() => emt.markArrived()}
        className={cn(
          'rounded-xl px-4 py-2.5 text-sm font-bold shadow-sm transition',
          arrived ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' : 'bg-slate-900 text-white hover:bg-slate-700 disabled:opacity-40',
        )}
      >
        {arrived ? `At scene ${formatTime(arrived)}` : atScene ? 'At scene (GPS)' : 'Mark arrived at scene'}
      </button>

      <div className="w-44">
        <Switch label="Walking" hint="GREEN if no RED criteria" checked={state.walking} onChange={(v) => emt.setWalking(v)} disabled={!state.started} />
      </div>

      <ErPreAlert />

      <div className="ml-auto grid w-full grid-cols-2 gap-2 sm:grid-cols-4 xl:w-auto">
        <Countdown label="TXA" sub="crash + 3h" now={now} totalMs={180 * MIN} deadline={state.crashTime ? state.crashTime + 180 * MIN : null} idleText="starts with crash" />
        <Countdown label="Doctor" sub="5 min" now={now} totalMs={5 * MIN} deadline={arrived ? arrived + 5 * MIN : null} />
        <Countdown label="Blood" sub="15 min" now={now} totalMs={15 * MIN} deadline={arrived ? arrived + 15 * MIN : null} />
        <Countdown label="CT" sub="30 min" now={now} totalMs={30 * MIN} deadline={arrived ? arrived + 30 * MIN : null} />
      </div>
    </div>
  );
}
