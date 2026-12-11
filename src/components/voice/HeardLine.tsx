import { IGNORED_LABEL } from '../../logic/ambient';
import type { MicState } from '../../engine/micState';

/** "Heard: …" - or, for background speech the agent dropped, the text muted + "(ignored background speech)". */
export function HeardLine({ mic, className = '' }: { mic: Pick<MicState, 'lastHeard' | 'ignored'>; className?: string }) {
  if (!mic.lastHeard) return null;
  if (mic.ignored) {
    return (
      <p className={`mt-1 truncate text-xs text-slate-400 ${className}`} data-testid="heard-ignored">
        Heard: <span className="italic line-through decoration-slate-300">“{mic.lastHeard}”</span> <span className="not-italic">{IGNORED_LABEL}</span>
      </p>
    );
  }
  return (
    <p className={`mt-1 truncate text-xs text-slate-600 ${className}`} data-testid="heard-line">
      Heard: <span className="italic">“{mic.lastHeard}”</span>
    </p>
  );
}
