import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { CallPanel } from './CallPanel';
import { ChatHeader } from './ChatHeader';
import { StartScreen } from './StartScreen';
import { WhatsAppMediaCard } from './WhatsAppMediaCard';

/**
 * Tab 1 - 108 Bystander Call: ONE live voice-call screen (the hero) and a slim WhatsApp Media
 * card beside it on desktop / collapsible under it on a phone. No second phone, no duplicated
 * transcript: what was said lives only in the call's captions.
 */
export function BystanderView() {
  const { state } = useStore();
  const frame = 'relative flex h-full max-w-full flex-col overflow-hidden shadow-2xl sm:max-h-[860px] sm:rounded-[28px] sm:ring-[10px] sm:ring-slate-900';

  if (!state.started) {
    return (
      <div className="flex h-full justify-center sm:p-5">
        <div className={cn(frame, 'w-[390px] bg-wa-bg')}>
          <ChatHeader />
          <StartScreen />
        </div>
      </div>
    );
  }
  return (
    <div className="flex h-full justify-center gap-5 sm:p-5" data-testid="bystander-split">
      <div data-testid="call-frame" className={cn(frame, 'w-full lg:w-[440px]')}>
        <div className="min-h-0 flex-1">
          <CallPanel />
        </div>
        <div className="shrink-0 bg-slate-900 px-2 pb-2 lg:hidden">
          <WhatsAppMediaCard collapsible />
        </div>
      </div>
      <aside className="hidden w-[280px] shrink-0 flex-col self-start lg:flex lg:max-h-[860px]">
        <WhatsAppMediaCard />
      </aside>
    </div>
  );
}
