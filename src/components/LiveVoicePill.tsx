import { useAudioMuted, useEngines, useMicState, useSpeaking } from '../hooks/useEngines';
import { IGNORED_LABEL } from '../logic/ambient';
import { activeScreen } from '../logic/views';
import { useStore } from '../state/store';
import { cn } from '../utils/misc';

export type LiveVoiceState = 'listening' | 'speaking' | 'processing' | 'muted';

/**
 * Live Voice status for the screen in front of the presenter, in the top bar on all four tabs:
 * Listening (emerald pulse) · Speaking (blue) · Processing (amber: transcribing / thinking /
 * connecting) · Muted / Reconnecting (red: mic off, paused, audio muted, or a mic error) - plus the
 * last words heard, so it is always obvious the voice agent is alive (a live test asked for it).
 * A tap on a muted / paused mic turns it back on: nothing ever needs "unsticking" elsewhere.
 */
export function LiveVoicePill() {
  const { state, local } = useStore();
  const engines = useEngines();
  const view = activeScreen(local) ?? local.view;
  const engine = view === 'bystander' ? engines.bystander : view === 'emt' ? engines.emt : view === 'er' ? engines.er : engines.hub;
  const mic = useMicState(engine);
  const speaking = useSpeaking();
  const muted = useAudioMuted();
  const handedOff = view === 'bystander' && state.handoffAt !== null;

  let live: LiveVoiceState;
  let label: string;
  if (!state.started || local.inspector) {
    live = 'muted';
    label = local.inspector ? 'Paused · Eval' : 'Standby';
  } else if (handedOff) {
    live = 'muted';
    label = 'Call ended';
  } else if (muted) {
    live = 'muted';
    label = 'Muted';
  } else if (mic.error) {
    live = 'muted';
    label = 'Reconnecting';
  } else if (speaking) {
    live = 'speaking';
    label = 'Speaking';
  } else if (!mic.on || mic.paused) {
    live = 'muted';
    label = mic.paused ? 'Paused' : 'Mic off';
  } else if (mic.stage === 'transcribing' || mic.stage === 'thinking' || !mic.listening) {
    live = 'processing';
    label = mic.stage === 'thinking' ? 'Processing' : mic.listening ? 'Processing' : 'Connecting';
  } else {
    live = 'listening';
    label = 'Listening';
  }
  const heard = mic.ignored ? IGNORED_LABEL : mic.lastHeard;
  const canWake = state.started && !local.inspector && !handedOff && !muted && (!mic.on || mic.paused) && mic.supported;

  return (
    <button
      type="button"
      data-testid="live-voice-pill"
      data-state={live}
      aria-live="polite"
      disabled={!canWake}
      onClick={() => canWake && engine.toggleMic()}
      title={canWake ? 'Tap to turn the mic back on' : heard ? `Heard: ${heard}` : 'Live voice status'}
      className={cn(
        // A FIXED width: the heard text changing never resizes the top bar (a live test saw it jump
        // 40 px and push Demo ▾ off the row).
        'flex w-[9.5rem] shrink-0 items-center gap-2 rounded-full py-1 pl-2.5 pr-3 text-left ring-1 transition disabled:cursor-default sm:w-[13rem]',
        live === 'listening' && 'bg-emerald-500/15 text-emerald-100 ring-emerald-400/50',
        live === 'speaking' && 'bg-sky-500/20 text-sky-100 ring-sky-400/50',
        live === 'processing' && 'bg-amber-400/15 text-amber-100 ring-amber-300/50',
        live === 'muted' && 'bg-red-500/15 text-red-100 ring-red-400/50',
      )}
    >
      <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden>
        {live === 'listening' && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-70" />}
        <span
          className={cn(
            'relative inline-flex h-2.5 w-2.5 rounded-full',
            live === 'listening' && 'bg-emerald-400',
            live === 'speaking' && 'bg-sky-400',
            live === 'processing' && 'bg-amber-300',
            live === 'muted' && 'bg-red-400',
          )}
        />
      </span>
      <span className="min-w-0 flex-1 overflow-hidden leading-tight">
        <span className="block truncate text-[12px] font-bold">{label}</span>
        {heard && <span data-testid="live-voice-heard" className="hidden truncate text-[10.5px] font-medium opacity-75 sm:block">“{heard}”</span>}
      </span>
    </button>
  );
}
