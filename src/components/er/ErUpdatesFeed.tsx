import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { formatTime } from '../../utils/time';

/** Urgent updates spoken by the EMT in the ambulance (e.g. "SpO2 80%, dropping (was 90)"), newest first. */
export function ErUpdatesFeed() {
  const { state } = useStore();
  if (!state.erUpdates.length) return null;
  const updates = [...state.erUpdates].reverse().slice(0, 4);
  return (
    <section aria-label="Urgent updates from the ambulance" data-testid="er-updates" className="space-y-1.5">
      {updates.map((u, i) => (
        <div
          key={u.id}
          className={cn(
            'flex items-center gap-3 rounded-xl px-4 py-2.5 text-sm font-semibold shadow-sm ring-1',
            u.critical ? 'bg-red-600 text-white ring-red-700' : 'bg-amber-50 text-amber-900 ring-amber-200',
            i > 0 && 'opacity-80',
          )}
        >
          <span className="text-[11px] font-bold uppercase tracking-wide">{u.critical ? 'Urgent · EMT' : 'EMT update'}</span>
          <span className="flex-1">{u.text}</span>
          <span className="font-mono text-xs opacity-80">{formatTime(u.at)}</span>
        </div>
      ))}
    </section>
  );
}
