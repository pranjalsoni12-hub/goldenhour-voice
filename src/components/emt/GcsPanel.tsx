import { displayValue } from '../../logic/abcde';
import { describeGcs, gcsTotal, GCS_MAX, type GcsComponent } from '../../logic/gcs';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { Card } from '../ui/Card';

const KEYS: Record<GcsComponent, 'gcsE' | 'gcsV' | 'gcsM'> = { E: 'gcsE', V: 'gcsV', M: 'gcsM' };
const NAMES: Record<GcsComponent, string> = { E: 'Eyes', V: 'Verbal', M: 'Motor' };

export function GcsPanel() {
  const { state } = useStore();
  const parts = (['E', 'V', 'M'] as const).map((c) => ({ c, picked: displayValue(state, KEYS[c]) }));
  const total = gcsTotal(parts[0].picked?.value, parts[1].picked?.value, parts[2].picked?.value);
  const anyPending = parts.some((p) => p.picked?.status === 'pending');

  return (
    <Card title="Glasgow Coma Scale">
      <div className="grid grid-cols-4 gap-2">
        {parts.map(({ c, picked }) => (
          <div
            key={c}
            className={cn('rounded-xl p-2 text-center ring-1', picked?.status === 'pending' ? 'bg-slate-50 ring-slate-300' : 'bg-white ring-slate-200')}
          >
            <div className="text-[11px] font-bold uppercase text-slate-500">{NAMES[c]}</div>
            <div className={cn('text-2xl font-black', picked?.status === 'pending' ? 'text-slate-400' : 'text-slate-900')}>
              {c}
              {picked?.value ?? '–'}
              <span className="text-xs font-medium text-slate-400">/{GCS_MAX[c]}</span>
            </div>
            <div className="truncate text-[10px] text-slate-500" title={describeGcs(c, picked?.value)}>
              {describeGcs(c, picked?.value)}
            </div>
          </div>
        ))}
        <div
          className={cn(
            'grid place-items-center rounded-xl p-2 text-center',
            total === null ? 'bg-slate-100 text-slate-400' : anyPending ? 'bg-slate-200 text-slate-500' : total <= 8 ? 'bg-red-600 text-white' : 'bg-slate-900 text-white',
          )}
        >
          <div>
            <div className="text-[11px] font-bold uppercase opacity-80">Total</div>
            <div className="text-xl font-black leading-tight">GCS {total ?? '–'}/15</div>
            {anyPending && <div className="text-[10px]">unconfirmed</div>}
          </div>
        </div>
      </div>
    </Card>
  );
}
