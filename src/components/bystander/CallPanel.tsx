import { useEffect, useRef } from 'react';
import { voiceCaptions } from '../../companion/companionView';
import { highNoiseActive } from '../../engine/bystanderEngine';
import { useEngines, useMicState, useSpeaking } from '../../hooks/useEngines';
import { STEP_GAP_LABEL } from '../../logic/firstAid';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { FlagChips } from '../FlagChips';
import { LocationBadge } from '../LocationBadge';
import { BottomBar } from './BottomBar';
import { CallStrip } from './CallStrip';
import { NoiseChips } from './NoiseChips';
import { PinnedCard } from './PinnedCard';
import { WhatsappPills } from './WhatsappPills';

type AgentState = 'speaking' | 'listening' | 'transcribing' | 'thinking' | 'muted' | 'ended';

/** Animated voice waveform: tall and fast while the agent speaks, gentle while it listens. */
function Waveform({ state }: { state: AgentState }) {
  const bars = [0.5, 0.9, 0.6, 1, 0.7, 0.4, 0.85, 0.55, 0.95, 0.65, 0.45, 0.8];
  const live = state === 'speaking' || state === 'listening' || state === 'transcribing' || state === 'thinking';
  return (
    <div aria-hidden className="flex h-10 items-center justify-center gap-[3px]" data-testid="call-waveform" data-state={state}>
      {bars.map((h, i) => (
        <span
          key={i}
          className={cn(
            'w-[4px] rounded-full',
            state === 'speaking' ? 'bg-emerald-300' : state === 'listening' ? 'bg-white/80' : live ? 'bg-violet-200' : 'bg-white/25',
            live && 'animate-wave',
          )}
          style={{
            height: `${Math.round((state === 'speaking' ? h : live ? h * 0.45 : 0.15) * 100)}%`,
            animationDelay: `${(i * 83) % 600}ms`,
            animationDuration: state === 'speaking' ? '700ms' : '1300ms',
          }}
        />
      ))}
    </div>
  );
}

/**
 * Tab 1, primary: the live 108 VOICE call with the AI agent. Everything the caller hears is
 * here - live captions, the current step (Do / Don't + confirm), the step checklist, and when
 * the patient is not breathing, the 110 / min CPR screen. WhatsApp is only a companion.
 */
export function CallPanel() {
  const { state, local } = useStore();
  const { bystander } = useEngines();
  const mic = useMicState(bystander);
  const speaking = useSpeaking();
  const handedOff = state.handoffAt !== null;
  const agent: AgentState = handedOff
    ? 'ended'
    : speaking
      ? 'speaking'
      : !mic.on
        ? 'muted'
        : mic.stage === 'transcribing'
          ? 'transcribing'
          : mic.stage === 'thinking'
            ? 'thinking'
            : 'listening';
  const label: Record<AgentState, string> = {
    speaking: 'Agent Speaking',
    listening: 'Listening',
    transcribing: 'Transcribing…',
    thinking: 'Thinking…',
    muted: 'Mic off',
    ended: 'Handed to the ambulance crew',
  };
  const captions = voiceCaptions(state.messages, local.dialect, state.bystanderLang).slice(-8);
  const capRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = capRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [captions.length]);
  const showChips = state.handoffAt === null && highNoiseActive(local);
  const coached = state.steps.filter((st) => st.id !== 'breathing_check');
  const status = new Map((state.bystanderStepStatus ?? []).map((g) => [g.stepId, g]));
  // The live CPR screen exists only while CPR runs - breathing back or the handoff clears it.
  // The full CPR screen is for a smartphone caller only (a keypad phone gets a compact audio bar),
  // and never while the count is paused.
  const cpr = state.phase === 'cpr' && !handedOff && state.whatsappAvailable !== false && state.cprPausedAt === null;

  return (
    <section data-testid="call-panel" className="flex h-full min-h-0 flex-col overflow-hidden bg-slate-900 text-white">
      <div className="shrink-0 bg-gradient-to-b from-emerald-800 to-slate-900 px-3 pb-2 pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-[0.16em] text-emerald-200">108 Emergency · Live Voice AI Agent</div>
            <div className="truncate text-[13px] font-semibold">GoldenHour Voice · Hindi</div>
          </div>
          <span
            data-testid="call-agent-state"
            className={cn(
              'shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold',
              agent === 'speaking' && 'bg-emerald-400 text-emerald-950',
              agent === 'listening' && 'bg-white text-emerald-900',
              (agent === 'transcribing' || agent === 'thinking') && 'bg-violet-300 text-violet-950',
              (agent === 'muted' || agent === 'ended') && 'bg-white/15 text-white',
            )}
          >
            {label[agent]}
          </span>
        </div>
        <Waveform state={agent} />
      </div>
      <CallStrip />
      {state.locationSource && !handedOff && (
        <div className="shrink-0 bg-slate-800 px-3 py-1">
          <LocationBadge state={state} tone="dark" />
        </div>
      )}
      {/* "क्या आपके पास WhatsApp है?" is a spoken question - its quick Yes / No sits on the call. */}
      <WhatsappPills />
      <div className={cn('flex min-h-0 flex-col bg-white text-slate-900', cpr ? 'flex-1' : 'shrink-0')}>
        <PinnedCard />
      </div>
      {!cpr && coached.length > 0 && !handedOff && (
        <ol data-testid="step-status" className="flex shrink-0 flex-wrap gap-1.5 border-b border-white/10 bg-slate-800 px-3 py-1.5">
          {coached.map((st, i) => {
            const g = status.get(st.id);
            const current = state.phase === 'steps' && state.steps[state.stepIndex]?.id === st.id;
            return (
              <li
                key={st.id}
                data-status={g?.status ?? (current ? 'current' : 'todo')}
                className={cn(
                  'rounded-full px-2 py-0.5 text-[10.5px] font-semibold',
                  g?.status === 'done' && 'bg-emerald-500/20 text-emerald-200',
                  g?.status === 'unable' && 'bg-amber-400/25 text-amber-100',
                  !g && current && 'bg-white text-slate-900',
                  !g && !current && 'bg-white/10 text-slate-300',
                )}
                title={g?.reason}
              >
                {g?.status === 'done' ? '✓' : g?.status === 'unable' ? '⚠' : `${i + 1}.`} {STEP_GAP_LABEL[st.id] ?? st.en}
              </li>
            );
          })}
        </ol>
      )}
      {state.flags.length > 0 && !cpr && (
        <div className="shrink-0 bg-white/95 px-3 py-1.5 text-slate-900">
          <FlagChips flags={state.flags} showHindi singleRow />
        </div>
      )}
      <div ref={capRef} data-testid="call-captions" className={cn('space-y-1 overflow-y-auto bg-slate-900 px-3 py-2', cpr ? 'max-h-[72px] shrink-0' : 'min-h-[72px] flex-1')}>
        {captions.length === 0 ? (
          <p className="text-[12px] text-slate-400">Live captions appear here as you talk.</p>
        ) : (
          captions.map((c) => (
            <p key={c.id} data-speaker={c.speaker} className={cn('text-[13px] leading-snug', c.speaker === 'bot' ? 'text-emerald-100' : 'text-amber-100')}>
              <span className="mr-1.5 text-[10px] font-bold uppercase opacity-70">{c.speaker === 'bot' ? 'Agent' : 'Caller'}</span>
              {c.text}
            </p>
          ))
        )}
      </div>
      {showChips && <NoiseChips auto={local.highNoise && !local.noiseTest} />}
      <BottomBar />
    </section>
  );
}
