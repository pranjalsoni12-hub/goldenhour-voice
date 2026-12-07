import { destinationOf } from '../../logic/referral';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';

/** Ambulance status: where to drive, and whether the ER accepted or diverted. */
export function DestinationChip() {
  const { state } = useStore();
  if (!state.started) return null;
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
      🏥 {dest.name} · ETA {dest.etaMins} min · {accepted ? 'ER accepted' : diverted ? 'Diverted - awaiting accept' : 'Awaiting ER'}
    </span>
  );
}
