import { useSpeaking } from '../../hooks/useEngines';
import { useNow } from '../../hooks/useNow';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { formatClock } from '../../utils/time';
import { SttLangToggle } from '../SttLangToggle';

/** Call duration: frozen at the handoff (the call is over), never negative. */
export const callElapsed = (s: { crashTime: number | null; handoffAt: number | null }, now: number) =>
  s.crashTime ? Math.max(0, (s.handoffAt ?? now) - s.crashTime) : 0;

export function CallStrip() {
  const { state, local, handle } = useStore();
  const now = useNow(1000);
  const speaking = useSpeaking();
  const offline = local.simulateOffline || !local.online;
  // An approximate fallback point is "No GPS" - the location badge below says where we are instead.
  const gps = state.gps ? (state.gps.source === 'fallback' ? 'No GPS' : 'GPS OK') : 'GPS…';

  return (
    <div className="flex min-h-7 shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 bg-wa-green px-3 py-0.5 text-[12px] font-semibold text-white">
      <span className="flex items-center gap-1.5">
        <span className="h-2 w-2 animate-pulse rounded-full bg-white" />
        108 Voice Call <span data-testid="call-timer" data-frozen={state.handoffAt !== null}>{formatClock(callElapsed(state, now))}</span> · {gps}
      </span>
      <span className="flex items-center gap-1.5">
        {state.whatsappAvailable === false && (
          <span data-testid="voice-only-chip" title="Basic phone: coaching by voice only" className="rounded-full bg-white px-1.5 text-[10px] font-bold leading-[18px] text-wa-dark">
            Voice-only call · no WhatsApp
          </span>
        )}
        {speaking && <span aria-label="Bot speaking">🔊</span>}
        <button
          type="button"
          onClick={() => handle.setLocal({ dialect: local.dialect === 'bun' ? 'hi' : 'bun' })}
          title="Bystander language: मानक हिंदी / बुंदेली"
          aria-label={`Dialect: ${local.dialect === 'bun' ? 'Bundeli' : 'Standard Hindi'}`}
          className="flex overflow-hidden rounded-full text-[10px] font-bold ring-1 ring-white/50"
        >
          <span className={cn('px-1.5 leading-[18px]', local.dialect === 'hi' ? 'bg-white text-wa-dark' : 'text-white')}>हिंदी</span>
          <span className={cn('px-1.5 leading-[18px]', local.dialect === 'bun' ? 'bg-white text-wa-dark' : 'text-white')}>बुंदेली</span>
        </button>
        <SttLangToggle screen="bystander" tone="dark" />
        <button
          type="button"
          aria-pressed={local.noiseTest}
          onClick={() => handle.setLocal({ noiseTest: !local.noiseTest })}
          title="Road Noise Test: force High-Noise Mode"
          className={cn(
            'rounded-full px-1.5 text-[10px] font-bold uppercase leading-[18px] ring-1',
            local.noiseTest || local.highNoise ? 'bg-amber-300 text-amber-950 ring-amber-200' : 'text-white ring-white/50',
          )}
        >
          Noise
        </button>
        {offline && (
          <span className="rounded bg-amber-300 px-1.5 py-px text-[10px] font-bold uppercase text-amber-950">
            Queued{local.queued ? ` ${local.queued}` : ''}
          </span>
        )}
      </span>
    </div>
  );
}
