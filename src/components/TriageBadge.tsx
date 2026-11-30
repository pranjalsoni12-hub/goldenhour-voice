import type { DisplayTriage } from '../logic/triage';
import { cn } from '../utils/misc';

const STYLE: Record<DisplayTriage, string> = {
  RED: 'bg-red-600 text-white ring-red-300',
  YELLOW: 'bg-amber-400 text-amber-950 ring-amber-200',
  GREEN: 'bg-emerald-600 text-white ring-emerald-300',
  STANDBY: 'bg-slate-200 text-slate-500 ring-slate-100',
};

export function TriageBadge({ level, title, large = false }: { level: DisplayTriage; title?: string; large?: boolean }) {
  return (
    <div className={cn('rounded-xl text-center ring-4', large ? 'px-6 py-3' : 'px-4 py-2', STYLE[level])} title={title}>
      <div className="text-[10px] font-bold uppercase tracking-widest opacity-80">Triage</div>
      <div className={cn('font-black leading-none', large ? 'text-4xl' : 'text-2xl')}>{level}</div>
    </div>
  );
}
