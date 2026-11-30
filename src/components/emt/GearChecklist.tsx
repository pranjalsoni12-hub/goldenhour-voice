import { useState } from 'react';
import { gearForFlags } from '../../logic/gear';
import { useStore } from '../../state/store';
import { FLAG_META } from '../../types';
import { cn } from '../../utils/misc';
import { Card } from '../ui/Card';
import { CheckIcon } from '../ui/Icons';

export function GearChecklist() {
  const { state } = useStore();
  const items = gearForFlags(state.flags);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [caseId, setCaseId] = useState(state.caseId);
  if (caseId !== state.caseId) {
    // New case -> clear ticks (render-phase reset pattern).
    setCaseId(state.caseId);
    setChecked({});
  }
  const done = items.filter((i) => checked[i.item]).length;

  return (
    <Card title="Gear prep checklist" right={items.length > 0 && <span className="text-xs font-semibold text-slate-500">{done}/{items.length} ready</span>}>
      {items.length === 0 ? (
        <p className="text-sm text-slate-400">Auto-builds from flags: spine → collar + board, fracture → air splint, bleeding → tourniquet + IV, not breathing → BVM + AED.</p>
      ) : (
        <ul className="space-y-1.5">
          {items.map(({ item, flags }) => {
            const on = Boolean(checked[item]);
            return (
              <li key={item}>
                <button
                  type="button"
                  onClick={() => setChecked((c) => ({ ...c, [item]: !c[item] }))}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left ring-1 transition',
                    on ? 'bg-emerald-50 ring-emerald-200' : 'bg-white ring-slate-200 hover:bg-slate-50',
                  )}
                >
                  <span className={cn('grid h-5 w-5 place-items-center rounded-md ring-1', on ? 'bg-emerald-600 text-white ring-emerald-600' : 'ring-slate-300')}>
                    {on && <CheckIcon className="h-3.5 w-3.5" />}
                  </span>
                  <span className={cn('flex-1 text-sm font-semibold', on && 'text-emerald-800 line-through decoration-emerald-400')}>{item}</span>
                  <span className="text-[11px] text-slate-400">{flags.map((f) => FLAG_META[f].label).join(', ')}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
