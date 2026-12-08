import { useAiConnection } from '../hooks/useEngines';
import { cn } from '../utils/misc';

/**
 * Whether conversation is AI-driven right now: "AI: Groq" / "AI: Gemini" after a live reply,
 * "AI: connected" before the first one, or "AI: offline fallback" (no keys, Docker, a failed or
 * timed-out request - the scripted replies are used). Never shows keys or model details.
 */
export function AiStatusPill({ className }: { className?: string }) {
  const { connection, provider } = useAiConnection();
  const label = connection === 'checking' ? 'checking…' : connection === 'fallback' ? 'offline fallback' : (provider ?? 'connected');
  const live = connection === 'connected';
  return (
    <span
      data-testid="ai-status-pill"
      data-status={connection}
      data-provider={provider ?? ''}
      title={
        live
          ? `Conversation answered by the AI${provider ? ` (${provider})` : ''}, checked by the app's safety rules`
          : connection === 'fallback'
            ? 'AI not reachable or not configured: scripted replies are used'
            : 'Checking whether the AI is available'
      }
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1',
        live ? 'bg-sky-950/40 text-sky-200 ring-sky-500/40' : 'bg-slate-800 text-slate-300 ring-slate-600',
        className,
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', live ? 'bg-sky-400' : connection === 'checking' ? 'animate-pulse bg-slate-400' : 'bg-amber-400')} />
      AI: {label}
    </span>
  );
}
