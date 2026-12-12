import { useState } from 'react';
import { audioCprActive, callElapsed, isBasicPhone, KEYPAD } from '../../companion/phoneScreen';
import { voiceCaptions } from '../../companion/companionView';
import { useBeat, useEngines, useMicState, useSpeaking } from '../../hooks/useEngines';
import { useNow } from '../../hooks/useNow';
import { LINES } from '../../logic/firstAid';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { formatClock } from '../../utils/time';
import { LocationBadge } from '../LocationBadge';
import { MicIcon, MicOffIcon, PhoneIcon } from '../ui/Icons';
import { QuickReplies } from './QuickReplies';


export type AgentState = 'speaking' | 'listening' | 'processing' | 'muted' | 'ended';

/** What the agent is doing right now - shared by the keypad call and the browser companion. */
export function useAgentState(): AgentState {
  const { state } = useStore();
  const { bystander } = useEngines();
  const mic = useMicState(bystander);
  const speaking = useSpeaking();
  if (state.handoffAt !== null || state.callEndedAt !== null) return 'ended';
  if (speaking) return 'speaking';
  if (!mic.on) return 'muted';
  if (mic.stage === 'transcribing' || mic.stage === 'thinking') return 'processing';
  return 'listening';
}

const AGENT_LABEL: Record<AgentState, string> = {
  speaking: 'Speaking',
  listening: 'Listening',
  processing: 'Processing',
  muted: 'Muted',
  ended: 'Call ended',
};

export function AgentPill({ agent, className }: { agent: AgentState; className?: string }) {
  return (
    <span
      data-testid="call-agent-state"
      data-state={agent}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold',
        agent === 'speaking' && 'bg-sky-400/25 text-sky-100 ring-1 ring-sky-300/50',
        agent === 'listening' && 'bg-emerald-400/20 text-emerald-100 ring-1 ring-emerald-300/50',
        agent === 'processing' && 'bg-amber-300/20 text-amber-100 ring-1 ring-amber-200/50',
        (agent === 'muted' || agent === 'ended') && 'bg-white/10 text-slate-200 ring-1 ring-white/20',
        className,
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', agent === 'listening' ? 'animate-pulse bg-emerald-300' : agent === 'speaking' ? 'bg-sky-300' : agent === 'processing' ? 'bg-amber-200' : 'bg-slate-400')} />
      {AGENT_LABEL[agent]}
    </span>
  );
}

/** Live voice waveform: tall and fast while she speaks, gentle while she listens. */
export function Waveform({ agent, className }: { agent: AgentState; className?: string }) {
  const bars = [0.5, 0.9, 0.6, 1, 0.7, 0.4, 0.85, 0.55, 0.95, 0.65, 0.45, 0.8];
  const live = agent === 'speaking' || agent === 'listening' || agent === 'processing';
  return (
    <div aria-hidden className={cn('flex h-9 items-center justify-center gap-[3px]', className)} data-testid="call-waveform" data-state={agent}>
      {bars.map((h, i) => (
        <span
          key={i}
          className={cn('w-[3px] rounded-full', agent === 'speaking' ? 'bg-sky-300' : agent === 'listening' ? 'bg-emerald-300/80' : live ? 'bg-amber-200' : 'bg-white/20', live && 'animate-wave')}
          style={{
            height: `${Math.round((agent === 'speaking' ? h : live ? h * 0.45 : 0.15) * 100)}%`,
            animationDelay: `${(i * 83) % 600}ms`,
            animationDuration: agent === 'speaking' ? '700ms' : '1300ms',
          }}
        />
      ))}
    </div>
  );
}

/**
 * State A - the 108 voice call on a phone's numeric keypad. Every caller starts here; a basic /
 * keypad phone never leaves it. No chat bubbles, no visual CPR: during CPR only the compact
 * "110 BPM Audio CPR Count Active" bar - the count is the agent's voice. Key 1 = CPR (DTMF) for
 * when road noise drowns the voice. End stops the caller's call; the case stays live elsewhere.
 */
export function KeypadCallScreen({ onOpenCompanion }: { onOpenCompanion?: () => void }) {
  const { state, local } = useStore();
  const { bystander } = useEngines();
  const mic = useMicState(bystander);
  const agent = useAgentState();
  const beat = useBeat();
  const now = useNow(1000);
  const [pressed, setPressed] = useState<string | null>(null);
  const handedOff = state.handoffAt !== null;
  const ended = state.callEndedAt !== null;
  const basic = isBasicPhone(state);
  const last = voiceCaptions(state.messages, local.dialect, state.bystanderLang)
    .filter((c) => c.speaker === 'bot')
    .slice(-1)[0];

  const press = (key: string) => {
    setPressed(key);
    window.setTimeout(() => setPressed((k) => (k === key ? null : k)), 160);
    bystander.dtmf(key);
  };

  return (
    <section data-testid="keypad-call" data-basic={basic} className="flex h-full min-h-0 flex-col bg-gradient-to-b from-slate-800 via-slate-900 to-black px-5 pb-5 pt-6 text-white">
      <div className="text-center">
        <div className="text-[12px] font-medium tracking-wide text-slate-400">{basic ? 'Mobile · voice call' : 'Mobile'}</div>
        <div className="mt-1 text-[34px] font-light tracking-tight">108 Emergency</div>
        <div className="mt-0.5 flex items-center justify-center gap-2 text-[14px] text-slate-300">
          <span data-testid="call-timer" data-frozen={handedOff || ended}>
            {formatClock(callElapsed(state, now))}
          </span>
          <span className="text-slate-600">·</span>
          <AgentPill agent={agent} />
        </div>
        <Waveform agent={agent} className="mt-3" />
        {last && !ended && (
          <p data-testid="call-caption" className="mx-auto mt-1 line-clamp-2 max-w-[19rem] text-[12.5px] leading-snug text-slate-300" title={last.text}>
            {last.text}
          </p>
        )}
        {state.locationSource && !handedOff && (
          <div className="mt-2 flex justify-center">
            <LocationBadge state={state} tone="dark" />
          </div>
        )}
        {mic.error && <p className="mt-1 text-[11px] font-medium text-red-300">{mic.error}</p>}
      </div>

      <div className="mt-3 min-h-0 flex-1">
        {handedOff ? (
          <div data-testid="call-handoff" className="rounded-2xl bg-emerald-500/15 px-4 py-3 text-center ring-1 ring-emerald-300/40">
            <div className="text-[13px] font-bold text-emerald-200">✅ Ambulance crew has taken over</div>
            <p className="mt-1 text-[13px] text-emerald-50">{local.dialect === 'bun' ? LINES.handoffClose.bun : LINES.handoffClose.dev}</p>
          </div>
        ) : ended ? (
          <div data-testid="call-ended" className="rounded-2xl bg-white/5 px-4 py-4 text-center ring-1 ring-white/10">
            <div className="text-[15px] font-semibold">Call Ended · Case Live</div>
            <p className="mt-1 text-[12px] text-slate-400">EMT, ER and the Doctor&apos;s Hub keep the case.</p>
            <button
              type="button"
              data-testid="reconnect-call"
              onClick={() => bystander.reconnectCall()}
              className="mt-3 inline-flex items-center gap-2 rounded-full bg-emerald-500 px-4 py-2 text-sm font-bold text-white shadow hover:brightness-110"
            >
              <PhoneIcon className="h-4 w-4" />
              Reconnect Call
            </button>
          </div>
        ) : (
          <>
            {state.phase === 'cpr' && state.cprPausedAt !== null ? (
              <div data-testid="call-cpr-paused" className="mb-3 flex items-center gap-2 rounded-2xl bg-amber-400/15 px-3 py-2 ring-1 ring-amber-300/40">
                <span className="min-w-0 flex-1 text-[12.5px] font-bold text-amber-100">CPR paused · count stopped</span>
                <button type="button" data-testid="resume-cpr" onClick={() => bystander.resumeCpr()} className="rounded-full bg-red-600 px-3 py-1 text-xs font-bold">
                  Resume CPR
                </button>
              </div>
            ) : audioCprActive(state) ? (
              <div data-testid="call-cpr-audio" className="mb-3 flex items-center gap-2.5 rounded-2xl bg-red-600/90 px-3 py-2 shadow-lg">
                <span className="relative flex h-3 w-3 shrink-0" aria-hidden>
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white/70" />
                  <span className="relative inline-flex h-3 w-3 rounded-full bg-white" />
                </span>
                <span className="min-w-0 flex-1 text-[12.5px] font-bold">110 BPM Audio CPR Count Active</span>
                <span className="rounded bg-white/20 px-1.5 font-mono text-sm tabular-nums">{beat || '•'}</span>
              </div>
            ) : null}
            {state.noiseFallback && (
              <div className="mb-3 rounded-2xl bg-white px-2 py-1.5 text-slate-900">
                <QuickReplies compact />
              </div>
            )}
            <div data-testid="keypad" role="group" aria-label="Keypad" className="mx-auto grid max-w-[16.5rem] grid-cols-3 gap-x-5 gap-y-3">
              {KEYPAD.map(({ key, sub }) => (
                <button
                  key={key}
                  type="button"
                  data-key={key}
                  onClick={() => press(key)}
                  title={key === '1' ? 'Key 1 = CPR (साँस नहीं चल रही) when it is too noisy to talk' : undefined}
                  className={cn(
                    'mx-auto grid h-[3.6rem] w-[3.6rem] place-items-center rounded-full bg-white/10 leading-none transition active:scale-95',
                    pressed === key && 'bg-white/35',
                    key === '1' && 'ring-1 ring-red-400/60',
                  )}
                >
                  <span className="text-[24px] font-light">{key}</span>
                  {sub && <span className={cn('-mt-2 text-[8.5px] font-bold tracking-[0.15em]', key === '1' ? 'text-red-300' : 'text-slate-400')}>{sub}</span>}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="mt-3 flex items-center justify-center gap-6">
        <button
          type="button"
          aria-pressed={!mic.on}
          aria-label={mic.on ? 'Mute' : 'Unmute'}
          disabled={handedOff || ended}
          onClick={() => bystander.toggleMic()}
          className={cn('grid h-14 w-14 place-items-center rounded-full transition active:scale-95 disabled:opacity-30', mic.on ? 'bg-white/10' : 'bg-white text-slate-900')}
        >
          {mic.on ? <MicIcon className="h-6 w-6" /> : <MicOffIcon className="h-6 w-6" />}
          <span className="sr-only">{mic.on ? 'Mute' : 'Muted'}</span>
        </button>
        <button
          type="button"
          data-testid="end-call"
          aria-label="End call"
          disabled={handedOff || ended || !state.started}
          onClick={() => bystander.endCall()}
          className="grid h-16 w-16 place-items-center rounded-full bg-red-600 shadow-lg transition hover:brightness-110 active:scale-95 disabled:opacity-30"
        >
          <PhoneIcon className="h-7 w-7 rotate-[135deg]" />
        </button>
        {onOpenCompanion ? (
          <button
            type="button"
            data-testid="open-companion"
            onClick={onOpenCompanion}
            className="grid h-14 w-14 place-items-center rounded-full bg-emerald-500/20 text-[10px] font-bold leading-tight text-emerald-100 ring-1 ring-emerald-300/40 transition active:scale-95"
          >
            Live
            <br />
            Link
          </button>
        ) : (
          <span className="h-14 w-14" aria-hidden />
        )}
      </div>
    </section>
  );
}
