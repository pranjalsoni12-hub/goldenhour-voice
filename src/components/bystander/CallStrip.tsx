import { useSpeaking } from '../../hooks/useEngines';
import { useNow } from '../../hooks/useNow';
import { useStore } from '../../state/store';
import { formatClock } from '../../utils/time';

export function CallStrip() {
  const { state, local } = useStore();
  const now = useNow(1000);
  const speaking = useSpeaking();
  const offline = local.simulateOffline || !local.online;
  const gps = state.gps ? (state.gps.source === 'device' ? 'GPS OK' : 'GPS OK · approx') : 'GPS…';

  return (
    <div className="flex h-7 shrink-0 items-center justify-between gap-2 bg-wa-green px-3 text-[12px] font-semibold text-white">
      <span className="flex items-center gap-1.5">
        <span className="h-2 w-2 animate-pulse rounded-full bg-white" />
        AI call {formatClock(state.crashTime ? now - state.crashTime : 0)} · {gps}
      </span>
      <span className="flex items-center gap-1.5">
        {speaking && <span aria-label="Bot speaking">🔊</span>}
        {offline && (
          <span className="rounded bg-amber-300 px-1.5 py-px text-[10px] font-bold uppercase text-amber-950">
            Queued{local.queued ? ` ${local.queued}` : ''}
          </span>
        )}
      </span>
    </div>
  );
}
