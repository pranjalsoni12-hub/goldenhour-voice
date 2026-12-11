import { stepGapText } from '../../logic/firstAid';
import { useStore } from '../../state/store';
import { formatTime } from '../../utils/time';

/**
 * Bystander First-Aid Gaps: steps the caller could NOT do on the 108 call ("कपड़ा नहीं है"),
 * live from the shared case - so the crew knows what still needs attention on arrival.
 */
export function BystanderGapsStrip({ compact = false }: { compact?: boolean }) {
  const { state } = useStore();
  const gaps = (state.bystanderStepStatus ?? []).filter((g) => g.status === 'unable');
  if (!state.started || !gaps.length) return null;
  return (
    <div data-testid="bystander-gaps" className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-amber-950 shadow-sm">
      <div className="text-[11px] font-bold uppercase tracking-wide text-amber-700">Bystander first-aid gaps</div>
      <ul className={compact ? 'mt-1 space-y-0.5 text-xs' : 'mt-1 space-y-0.5 text-sm'}>
        {gaps.map((g) => (
          <li key={g.stepId} className="font-semibold">
            ⚠ {stepGapText(g)} <span className="font-normal text-amber-700">· {formatTime(g.at)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
