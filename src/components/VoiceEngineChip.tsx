import { useSpeaking, useSpeechEngine } from '../hooks/useEngines';
import { cn } from '../utils/misc';

/** Subtle indicator of which TTS engine is speaking: Sarvam / ElevenLabs (cloud) or Browser TTS. */
export function VoiceEngineChip({ className }: { className?: string }) {
  const engine = useSpeechEngine();
  const speaking = useSpeaking();
  const cloud = engine !== 'Browser TTS';
  return (
    <span
      title={cloud ? `Cloud voice: ${engine}` : 'Browser speech synthesis (no cloud voice configured or reachable)'}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1',
        cloud ? 'bg-emerald-950/40 text-emerald-200 ring-emerald-500/40' : 'bg-slate-800 text-slate-300 ring-slate-600',
        className,
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', speaking ? 'animate-pulse bg-emerald-400' : cloud ? 'bg-emerald-500' : 'bg-slate-400')} />
      Voice: {engine}
    </span>
  );
}
