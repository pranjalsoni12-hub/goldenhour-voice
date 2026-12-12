import { useNow } from '../../hooks/useNow';
import { buildBrief, buildNextSteps } from '../../logic/brief';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';

/** Live, deterministic pre-arrival brief + recommended next steps (updates live from the 108 call). */
export function PreArrivalBrief({ className }: { className?: string }) {
  const { state } = useStore();
  const now = useNow(5000);
  const brief = buildBrief(state, now);
  const steps = buildNextSteps(state, now);

  return (
    <section className={cn('overflow-hidden rounded-2xl bg-white shadow-sm ring-2 ring-indigo-200', className)}>
      <header className="flex items-center justify-between gap-2 bg-indigo-600 px-4 py-2.5 text-white">
        <h2 className="text-sm font-bold uppercase tracking-wide">Pre-arrival brief &amp; recommended next steps</h2>
        <span className="flex items-center gap-1.5 text-[11px] font-semibold text-indigo-100">
          <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-300" /> live from the 108 call
        </span>
      </header>
      {!state.started ? (
        <p className="p-4 text-sm text-slate-400">Waiting for an active case…</p>
      ) : (
        <div className="grid gap-4 p-4 md:grid-cols-2">
          <div>
            <h3 className="mb-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">Auto-generated brief</h3>
            <ul className="space-y-1 text-sm leading-snug text-slate-800">
              {brief.map((line, i) => (
                <li key={i} className="flex gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-400" />
                  {line}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="mb-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">Recommended next steps</h3>
            <ol className="space-y-1.5">
              {steps.map((s, i) => (
                <li key={s.id} className="flex gap-2 rounded-lg bg-slate-50 p-2 text-sm ring-1 ring-slate-200">
                  <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-slate-900 text-[11px] font-bold text-white">{i + 1}</span>
                  <span className="min-w-0">
                    <span className="font-medium text-slate-900">{s.text}</span>
                    <span className="mt-0.5 block text-[11px] font-semibold uppercase tracking-wide text-indigo-600">{s.because}</span>
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}
    </section>
  );
}
