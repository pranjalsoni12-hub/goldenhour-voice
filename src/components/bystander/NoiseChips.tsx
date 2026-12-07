import { chipText } from '../../engine/bystanderEngine';
import { useEngines } from '../../hooks/useEngines';
import { useStore } from '../../state/store';
import type { NoiseChip } from '../../types';
import { cn } from '../../utils/misc';

const CHIPS: ReadonlyArray<{ id: NoiseChip; icon: string; tone: string }> = [
  { id: 'not_breathing', icon: '🫁', tone: 'bg-red-600 ring-red-300' },
  { id: 'bleeding', icon: '🩸', tone: 'bg-red-800 ring-red-400' },
  { id: 'arrived', icon: '🚑', tone: 'bg-emerald-700 ring-emerald-300' },
];

/**
 * High-Noise Mode: three large, high-contrast one-tap answers so a bystander on a
 * loud highway is never stuck when speech can't get through.
 */
export function NoiseChips({ auto }: { auto: boolean }) {
  const { bystander } = useEngines();
  const { local } = useStore();
  return (
    <div className="shrink-0 border-t-4 border-amber-400 bg-slate-950 px-2.5 pb-2.5 pt-2" role="group" aria-label="High-noise quick answers">
      <p className="mb-1.5 text-center text-[11px] font-bold uppercase tracking-wide text-amber-300">
        🔊 {local.dialect === 'bun' ? 'भौत सोर है · बस दबाओ' : 'बहुत शोर है · बस दबाइए'} {auto ? '(auto)' : '(test)'}
      </p>
      <div className="grid gap-2">
        {CHIPS.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => bystander.chip(c.id)}
            className={cn(
              'flex h-14 items-center justify-center gap-2 rounded-2xl text-xl font-black text-white shadow-lg ring-2 transition active:scale-95',
              c.tone,
            )}
          >
            <span aria-hidden>{c.icon}</span>
            {chipText(c.id, local.dialect)}
          </button>
        ))}
      </div>
    </div>
  );
}
