import { useNow } from '../../hooks/useNow';
import { destinationOf } from '../../logic/referral';
import { etaMinutes, liveAmbulance } from '../../logic/telemetry';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';

/** Ambulance status: where to drive, and whether the ER accepted or diverted. */
export function DestinationChip() {
  const { state } = useStore();
  const now = useNow(5000);
  if (!state.started) return null;
  const live = liveAmbulance(state, now);
  const dest = destinationOf(state);
  const accepted = state.erDecision.acceptedHospitalId === dest.id;
  const diverted = state.erDecision.diversions.length > 0;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ring-1',
        accepted ? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : diverted ? 'bg-sky-50 text-sky-800 ring-sky-200' : 'bg-slate-50 text-slate-600 ring-slate-200',
      )}
    >
      🏥 {dest.name} · ETA {live ? `${etaMinutes(live.toHospital.etaSeconds)} min (live)` : `${dest.etaMins} min`} · {accepted ? 'ER accepted' : diverted ? 'Diverted - awaiting accept' : 'Awaiting ER'}
    </span>
  );
}
