import { useSyncExternalStore } from 'react';
import { useSttStats } from '../hooks/useEngines';
import { cn } from '../utils/misc';
import { browserSttLang, onBrowserSttLangChange, setBrowserSttLang, type SttScreen } from '../voice/sttLang';

const subscribe = (cb: () => void) => onBrowserSttLangChange(() => cb());

/**
 * Compact "हिं / En" switch for the browser recogniser (zero-key / offline / Sarvam backoff).
 * Hidden while Sarvam is listening - it auto-detects Hindi, English and Hinglish.
 */
export function SttLangToggle({ screen, tone = 'light' }: { screen: SttScreen; tone?: 'light' | 'dark' }) {
  const stats = useSttStats();
  const lang = useSyncExternalStore(subscribe, () => browserSttLang(screen), () => browserSttLang(screen));
  if (stats.engine === 'sarvam') return null;
  const on = tone === 'dark' ? 'bg-white text-wa-dark' : 'bg-slate-800 text-white';
  const off = tone === 'dark' ? 'text-white' : 'text-slate-600';
  return (
    <button
      type="button"
      data-testid="stt-lang-toggle"
      onClick={() => setBrowserSttLang(screen, lang === 'hi-IN' ? 'en-IN' : 'hi-IN')}
      title="Browser speech recognition language (Sarvam auto-detects Hindi / English / Hinglish when configured)"
      aria-label={`Listening language: ${lang === 'hi-IN' ? 'Hindi' : 'English'} - tap to switch`}
      className={cn('flex overflow-hidden rounded-full text-[10px] font-bold ring-1', tone === 'dark' ? 'ring-white/50' : 'ring-slate-300')}
    >
      <span className={cn('px-1.5 leading-[18px]', lang === 'hi-IN' ? on : off)}>हिं</span>
      <span className={cn('px-1.5 leading-[18px]', lang === 'en-IN' ? on : off)}>En</span>
    </button>
  );
}
