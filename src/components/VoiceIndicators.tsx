import { indicatorLabel } from '../logic/traumaIndicators';
import type { VoiceTraumaIndicator } from '../types';
import { cn } from '../utils/misc';

/**
 * Trauma cues the bystander REPORTED on the 108 call ("कान से खून" → Suspected Skull Base / Head
 * Injury), with the field caution. Works with zero photos - the basic-phone fallback.
 *  - rows: quote → suspected injury, caution (EMT no-photo panel, ER card);
 *  - pills: one compact chip each (under EMT photos, the Hub case card).
 */
export function VoiceIndicatorList({ list, variant, testId }: { list: readonly VoiceTraumaIndicator[]; variant: 'rows' | 'pills'; testId?: string }) {
  if (!list.length) return null;
  if (variant === 'pills') {
    return (
      <ul data-testid={testId} className="flex flex-wrap gap-1.5">
        {list.map((v) => (
          <li
            key={v.id}
            data-indicator={v.id}
            title={`Reported: "${v.cueQuote}" · ${v.caution}`}
            className={cn(
              'rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1',
              v.severity === 'red' ? 'bg-red-50 text-red-800 ring-red-200' : 'bg-amber-50 text-amber-900 ring-amber-200',
            )}
          >
            🗣 {v.suspectedInjury}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <ul data-testid={testId} className="space-y-1.5">
      {list.map((v) => (
        <li
          key={v.id}
          data-indicator={v.id}
          className={cn('rounded-xl px-3 py-2 ring-1', v.severity === 'red' ? 'bg-red-50 ring-red-200' : 'bg-amber-50 ring-amber-200')}
        >
          <p className="text-[12.5px] leading-snug text-slate-700">
            Reported: <q className="font-semibold text-slate-900">{v.cueQuote}</q> →{' '}
            <span className={cn('font-bold', v.severity === 'red' ? 'text-red-800' : 'text-amber-900')}>{indicatorLabel(v)}</span>
          </p>
          <p className={cn('mt-0.5 text-[12px] font-semibold', v.severity === 'red' ? 'text-red-700' : 'text-amber-800')}>⚠ {v.caution}</p>
        </li>
      ))}
    </ul>
  );
}
