import { useStore } from '../../state/store';
import { formatTime } from '../../utils/time';

/** Pre-hospital interventions the crew applied (collar, oxygen, dressings...), live from the EMT. */
export function InterventionsStrip() {
  const { state } = useStore();
  if (!state.started) return null;
  const applied = [...state.gearApplied].sort((a, b) => a.at - b.at);
  return (
    <section data-testid="er-interventions" className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-slate-200">
      <div className="mb-1.5 flex items-center justify-between">
        <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">Pre-hospital interventions · live from the EMT</h3>
        <span className="text-[11px] text-slate-400">{applied.length} applied</span>
      </div>
      {applied.length === 0 ? (
        <p className="text-sm text-slate-400">Nothing applied yet — the crew's "collar applied", "oxygen lagaya hai" or a tap shows here.</p>
      ) : (
        <ul className="flex flex-wrap gap-1.5">
          {applied.map((g) => (
            <li key={g.item} className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800 ring-1 ring-emerald-200">
              ✓ {g.item} · {formatTime(g.at)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
