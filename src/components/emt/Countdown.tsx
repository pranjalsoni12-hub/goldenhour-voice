import { cn } from '../../utils/misc';
import { formatClock } from '../../utils/time';

export function Countdown({
  label,
  sub,
  deadline,
  totalMs,
  now,
  idleText = 'tap Mark arrived',
}: {
  label: string;
  sub: string;
  deadline: number | null;
  totalMs: number;
  now: number;
  idleText?: string;
}) {
  if (deadline === null) {
    return (
      <div className="min-w-[7.5rem] rounded-xl bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
        <div className="flex items-baseline justify-between text-[11px] font-bold uppercase tracking-wide text-slate-500">
          {label} <span className="font-medium normal-case">{sub}</span>
        </div>
        <div className="font-mono text-xl font-bold text-slate-300">--:--</div>
        <div className="text-[10px] text-slate-400">{idleText}</div>
      </div>
    );
  }

  const remaining = deadline - now;
  const overdue = remaining < 0;
  const fraction = Math.max(0, Math.min(1, remaining / totalMs));
  const tone = overdue ? 'red' : fraction < 0.2 ? 'red' : fraction < 0.5 ? 'amber' : 'green';

  return (
    <div
      className={cn(
        'min-w-[7.5rem] rounded-xl px-3 py-2 ring-1',
        tone === 'red' && 'bg-red-50 ring-red-200',
        tone === 'amber' && 'bg-amber-50 ring-amber-200',
        tone === 'green' && 'bg-emerald-50 ring-emerald-200',
      )}
    >
      <div className="flex items-baseline justify-between text-[11px] font-bold uppercase tracking-wide text-slate-600">
        {label} <span className="font-medium normal-case text-slate-500">{sub}</span>
      </div>
      <div
        className={cn(
          'font-mono text-xl font-bold tabular-nums',
          tone === 'red' ? 'text-red-700' : tone === 'amber' ? 'text-amber-700' : 'text-emerald-700',
        )}
      >
        {overdue ? `+${formatClock(-remaining)}` : formatClock(remaining)}
      </div>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-white">
        <div
          className={cn('h-full rounded-full', tone === 'red' ? 'bg-red-500' : tone === 'amber' ? 'bg-amber-500' : 'bg-emerald-500')}
          style={{ width: `${fraction * 100}%` }}
        />
      </div>
      {overdue && <div className="text-[10px] font-bold uppercase text-red-600">overdue</div>}
    </div>
  );
}
