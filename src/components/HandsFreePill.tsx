import { useMicState, useSpeaking } from '../hooks/useEngines';
import type { DashboardVoice } from '../engine/dashboardVoice';
import { cn } from '../utils/misc';
import { MicIcon, MicOffIcon } from './ui/Icons';
import { usePtt } from './voice/NoisyVenueToggle';

/**
 * Hands-free status pill for the EMT / ER assistants: listening / speaking / paused.
 * No tap is needed before speaking; a tap pauses, a tap on "Paused" resumes, and a tap
 * while it is speaking interrupts the line (the mic is paused during its own speech).
 */
export function HandsFreePill({ engine, role }: { engine: DashboardVoice; role: 'EMT' | 'ER' | 'Hub' }) {
  const mic = useMicState(engine);
  const ptt = usePtt();
  const speaking = useSpeaking();
  const unsupported = !mic.supported;
  const state = unsupported
    ? 'unavailable'
    : mic.paused
      ? 'paused'
      : mic.on
        ? speaking
          ? 'speaking'
          : mic.stage === 'transcribing'
            ? 'transcribing'
            : mic.stage === 'thinking'
              ? 'thinking'
              : mic.listening
                ? 'listening'
                : 'starting'
        : 'off';
  // Hands-free live voice assistant for the crew / the on-duty doctor (the bystander is on a 108 voice call).
  const name = role === 'Hub' ? "Doctor's Hub Voice Assistant" : `${role} Voice Assistant`;
  const label: Record<typeof state, string> = {
    unavailable: `${name} · Voice unavailable — type below`,
    paused: `${name} · Paused — tap to resume`,
    speaking: `${name} · Speaking… tap to interrupt`,
    listening: ptt.enabled ? (ptt.held ? `${name} · Listening (held)` : `${name} · Hold Space to talk`) : `${name} · Listening`,
    // Shown the moment the VAD closes the segment: the words were heard, no need to repeat them.
    transcribing: `${name} · Transcribing…`,
    thinking: `${name} · Thinking…`,
    starting: `${name} · Mic starting…`,
    off: `${name} · Mic off — tap to listen`,
  };
  return (
    <button
      type="button"
      disabled={unsupported}
      aria-pressed={mic.on}
      aria-label={state === 'speaking' ? 'Interrupt the assistant' : mic.on ? 'Pause hands-free voice' : 'Resume hands-free voice'}
      data-testid="handsfree-pill"
      data-state={state}
      // While it talks the mic is paused (it would hear itself), so a tap is how to cut in.
      onClick={() => (state === 'speaking' ? engine.interrupt() : engine.toggleMic())}
      className={cn(
        'inline-flex items-center gap-2 rounded-full px-3.5 py-2 text-sm font-semibold shadow-sm ring-1 transition active:scale-95 disabled:cursor-not-allowed',
        state === 'listening' && 'bg-emerald-600 text-white ring-emerald-700',
        state === 'speaking' && 'bg-sky-600 text-white ring-sky-700',
        (state === 'transcribing' || state === 'thinking') && 'bg-violet-600 text-white ring-violet-700',
        state === 'starting' && 'bg-emerald-50 text-emerald-800 ring-emerald-200',
        (state === 'paused' || state === 'off') && 'bg-amber-50 text-amber-900 ring-amber-300',
        state === 'unavailable' && 'bg-slate-100 text-slate-500 ring-slate-200',
      )}
    >
      <span className="relative grid h-5 w-5 place-items-center">
        {(state === 'listening' || state === 'transcribing' || state === 'thinking') && <span className="absolute inset-0 animate-ping rounded-full bg-white/40" />}
        {mic.on ? <MicIcon className="relative h-4 w-4" /> : <MicOffIcon className="relative h-4 w-4" />}
      </span>
      {label[state]}
    </button>
  );
}
