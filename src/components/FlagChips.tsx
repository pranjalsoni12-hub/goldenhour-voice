import { FLAG_META, type Flag, type FlagTone } from '../types';
import { cn } from '../utils/misc';

const TONE: Record<FlagTone, string> = {
  red: 'bg-red-50 text-red-700 ring-red-200',
  amber: 'bg-amber-50 text-amber-800 ring-amber-200',
  blue: 'bg-sky-50 text-sky-700 ring-sky-200',
};

export function FlagChips({
  flags,
  showHindi = false,
  className,
  emptyText,
  singleRow = false,
}: {
  flags: readonly Flag[];
  showHindi?: boolean;
  /** One horizontally scrollable row (mobile chat header). */
  singleRow?: boolean;
  className?: string;
  emptyText?: string;
}) {
  if (!flags.length) {
    return emptyText ? <p className={cn('text-sm text-slate-400', className)}>{emptyText}</p> : null;
  }
  return (
    <div className={cn('flex gap-1.5', singleRow ? 'overflow-x-auto pb-0.5' : 'flex-wrap', className)}>
      {flags.map((f) => {
        const meta = FLAG_META[f];
        return (
          <span
            key={f}
            title={f}
            className={cn(
              'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1',
              TONE[meta.tone],
            )}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-current" />
            {meta.label}
            {showHindi && <span className="font-normal opacity-70">· {meta.hi}</span>}
          </span>
        );
      })}
    </div>
  );
}
