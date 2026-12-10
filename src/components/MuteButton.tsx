import { useAudioMuted } from '../hooks/useEngines';
import { setAudioMuted } from '../voice/mute';
import { cn } from '../utils/misc';

/** One-tap presenter control: silence every voice, count and ringtone on this tab (the mic keeps working). */
export function MuteButton() {
  const muted = useAudioMuted();
  return (
    <button
      type="button"
      data-testid="mute-audio"
      aria-pressed={muted}
      onClick={() => setAudioMuted(!muted)}
      title={muted ? 'Audio muted on this tab - tap to unmute' : 'Mute all audio on this tab (speech, CPR count, ringtone)'}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-semibold ring-1 transition',
        muted ? 'bg-red-600 text-white ring-red-400' : 'bg-slate-800 text-slate-200 ring-slate-600 hover:text-white',
      )}
    >
      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M11 5 6 9H3v6h3l5 4V5z" />
        {muted ? (
          <>
            <path d="m22 9-6 6" />
            <path d="m16 9 6 6" />
          </>
        ) : (
          <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
        )}
      </svg>
      {muted ? 'Sound off' : 'Sound on'}
    </button>
  );
}
