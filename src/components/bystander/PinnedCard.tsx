import { REASSURE_INTERVAL_MS, STEP_AUTO_ADVANCE_MS } from '../../engine/bystanderEngine';
import { useBeat, useEngines } from '../../hooks/useEngines';
import { useNow } from '../../hooks/useNow';
import { LINES } from '../../logic/firstAid';
import { useStore } from '../../state/store';
import type { ScriptLine } from '../../types';
import { cn } from '../../utils/misc';
import { formatClock } from '../../utils/time';
import { QuickReplies } from './QuickReplies';

/**
 * Pinned Red Cross instruction card. Max 180px; grows to 50% of the frame in
 * CPR mode (the chat shrinks underneath it).
 */
export function PinnedCard() {
  const { state } = useStore();
  const { bystander } = useEngines();
  const beat = useBeat();
  const now = useNow(250);

  if (state.phase === 'cpr') {
    return (
      <section className="flex h-1/2 shrink-0 flex-col items-center justify-center gap-2.5 bg-red-600 px-4 py-3 text-center text-white shadow-inner">
        <div className="text-[11px] font-bold uppercase tracking-[0.18em] text-red-100">📌 Red Cross · CPR · 110 / min</div>
        <div className="relative grid h-28 w-28 place-items-center">
          <span className="absolute inset-0 animate-cpr rounded-full bg-white/30" />
          <span className="relative grid h-24 w-24 place-items-center rounded-full bg-white text-5xl font-black tabular-nums text-red-600 shadow-lg">
            {beat || '•'}
          </span>
        </div>
        <p className="text-lg font-bold leading-snug">{LINES.cprIntro.roman}</p>
        <p className="text-xs text-red-100">{LINES.cprIntro.en}</p>
        <button
          type="button"
          onClick={() => bystander.reportBreathingReturned()}
          className="rounded-full bg-white px-4 py-2 text-sm font-bold text-red-700 shadow hover:bg-red-50"
        >
          Saans aa gayi · Stop CPR
        </button>
      </section>
    );
  }

  const step = state.phase === 'steps' ? state.steps[state.stepIndex] : undefined;
  let line: ScriptLine = LINES.intakeCard;
  let badge = 'Intake';
  let hint: string | null = 'Boliye: behosh? khoon? gardan mein dard?';

  if (state.noiseFallback) {
    line = LINES.noise;
    badge = 'Noisy scene';
    hint = null;
  } else if (step) {
    line = step;
    badge = `Step ${state.stepIndex + 1}/${state.steps.length}`;
    if (step.id === 'breathing_check') hint = 'Haan ya na boliye';
    else {
      const left = state.stepStartedAt ? Math.max(0, Math.ceil((state.stepStartedAt + STEP_AUTO_ADVANCE_MS - now) / 1000)) : 15;
      hint = `Tap or say “ho gaya” · next in ${left}s`;
    }
  } else if (state.phase === 'monitoring') {
    line = LINES.monitoring;
    badge = 'Monitoring';
    // Live status lives here (not as repeated chat bubbles).
    const elapsed = state.phaseStartedAt ? Math.max(0, now - state.phaseStartedAt) : 0;
    const nextIn = Math.ceil((REASSURE_INTERVAL_MS - (elapsed % REASSURE_INTERVAL_MS)) / 1000);
    hint = `Monitoring ${formatClock(elapsed)} · next voice reminder in ${nextIn}s`;
  } else if (state.pendingQuestion === 'bleeding') {
    line = LINES.askBleeding;
    badge = 'Question';
    hint = 'Haan ya na boliye';
  }

  const tappable = Boolean(step) && !state.noiseFallback;
  const progress =
    tappable && step?.id !== 'breathing_check' && state.stepStartedAt
      ? Math.min(1, (now - state.stepStartedAt) / STEP_AUTO_ADVANCE_MS)
      : 0;

  return (
    <section
      onClick={tappable ? () => bystander.advance('tap') : undefined}
      className={cn(
        'relative max-h-[180px] shrink-0 overflow-y-auto border-b border-red-200 border-l-4 border-l-red-600 bg-white px-3 py-2.5 shadow-sm',
        tappable && 'cursor-pointer active:bg-red-50',
      )}
    >
      <div className="mb-1 flex items-center justify-between text-[11px] font-bold uppercase tracking-wide text-red-600">
        <span>📌 Red Cross first aid</span>
        <span className="rounded bg-red-50 px-1.5 py-px text-red-700">{badge}</span>
      </div>
      <p className="text-[15px] font-semibold leading-snug text-slate-900">{line.roman}</p>
      <p className="mt-0.5 text-xs text-slate-500">{line.en}</p>
      {hint && <p className="mt-1 text-[11px] font-medium text-wa-teal">{hint}</p>}
      {state.noiseFallback && (
        <div className="mt-2">
          <QuickReplies compact />
        </div>
      )}
      {progress > 0 && (
        <div className="absolute bottom-0 left-0 h-0.5 bg-red-500 transition-[width] duration-200" style={{ width: `${progress * 100}%` }} />
      )}
    </section>
  );
}
