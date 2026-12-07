import { REASSURE_INTERVAL_MS } from '../../engine/bystanderEngine';
import { useBeat, useEngines, useMicState } from '../../hooks/useEngines';
import { useNow } from '../../hooks/useNow';
import { buildShareSummary, whatsappShareUrl } from '../../logic/brief';
import { currentCardLine, LINES, lineText } from '../../logic/firstAid';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { formatClock } from '../../utils/time';
import { QuickReplies } from './QuickReplies';

/**
 * Pinned Red Cross instruction card. Max 180px; grows to 50% of the frame in
 * CPR mode (the chat shrinks underneath it).
 */
export function PinnedCard() {
  const { state, local } = useStore();
  const dialect = local.dialect;
  const { bystander } = useEngines();
  const beat = useBeat();
  const mic = useMicState(bystander);
  const now = useNow(1000);

  // Terminal: the ambulance crew has taken over. Bystander voice and mic are off for good.
  if (state.handoffAt !== null) {
    return (
      <section className="shrink-0 border-b border-emerald-200 border-l-4 border-l-emerald-600 bg-emerald-50 px-3 py-3">
        <div className="mb-1 flex items-center justify-between text-[11px] font-bold uppercase tracking-wide text-emerald-700">
          <span>✅ Handoff complete</span>
          <span className="rounded bg-white px-1.5 py-px text-emerald-700">{state.handoffBy === 'emt' ? 'Confirmed by EMT' : 'Ambulance arrived'}</span>
        </div>
        <p className="text-[15px] font-semibold leading-snug text-slate-900">{dialect === 'bun' ? LINES.handoffClose.bun : LINES.handoffClose.dev}</p>
        <p className="mt-0.5 text-xs text-slate-500">{LINES.handoffClose.en}</p>
        <a
          href={whatsappShareUrl(buildShareSummary(state, now))}
          target="_blank"
          rel="noreferrer"
          className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-wa-green px-3.5 py-1.5 text-sm font-bold text-white shadow hover:brightness-105"
        >
          Share Summary on WhatsApp
        </a>
      </section>
    );
  }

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
        <p className="text-lg font-bold leading-snug">{lineText(LINES.cprIntro, dialect)}</p>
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
  const { line, badge } = currentCardLine(state);
  let hint: string | null = 'Boliye: behosh? khoon? gardan mein dard?';

  if (state.noiseFallback) {
    hint = null;
  } else if (step) {
    // No auto-advance: the bot only moves on when the bystander says so.
    hint = step.id === 'breathing_check' ? 'Haan ya na boliye' : 'Kaam ho jaaye to “ho gaya” boliye ya card dabaiye';
  } else if (state.phase === 'monitoring') {
    // Live status lives here (not as repeated chat bubbles).
    const elapsed = state.phaseStartedAt ? Math.max(0, now - state.phaseStartedAt) : 0;
    const nextIn = Math.ceil((REASSURE_INTERVAL_MS - (elapsed % REASSURE_INTERVAL_MS)) / 1000);
    hint = mic.on
      ? `Monitoring ${formatClock(elapsed)} · next voice reminder in ${nextIn}s`
      : `Monitoring ${formatClock(elapsed)} · voice reminder paused (mic off)`;
  } else if (state.pendingQuestion === 'bleeding') {
    hint = 'Haan ya na boliye';
  }

  const tappable = Boolean(step) && !state.noiseFallback;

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
      <p className="text-[15px] font-semibold leading-snug text-slate-900">{lineText(line, dialect)}</p>
      <p className="mt-0.5 text-xs text-slate-500">{line.en}</p>
      {hint && <p className="mt-1 text-[11px] font-medium text-wa-teal">{hint}</p>}
      {state.noiseFallback && (
        <div className="mt-2">
          <QuickReplies compact />
        </div>
      )}
    </section>
  );
}
