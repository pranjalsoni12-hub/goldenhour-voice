import { useState } from 'react';
import { companionView } from '../../companion/companionView';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { CallPanel } from './CallPanel';
import { ChatHeader } from './ChatHeader';
import { StartScreen } from './StartScreen';
import { WhatsAppPanel } from './WhatsAppPanel';

/**
 * Tab 1 - Bystander: the live 108 voice call (primary) and the WhatsApp companion (secondary),
 * side by side on desktop; on a phone the call fills the screen and WhatsApp is a drawer.
 */
export function BystanderView() {
  const { state } = useStore();
  const [waOpen, setWaOpen] = useState(false);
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
  const waCount = companionView(state.messages).length;
  return (
    <div className="flex h-full justify-center gap-5 sm:p-5" data-testid="bystander-split">
      <div className={cn(frame, 'w-full lg:w-[420px]')}>
        <CallPanel />
        {/* Phone: WhatsApp is a drawer under the call. */}
        <button
          type="button"
          data-testid="whatsapp-drawer-toggle"
          onClick={() => setWaOpen((v) => !v)}
          className="flex shrink-0 items-center justify-between bg-wa-dark px-3 py-2 text-[13px] font-semibold text-white lg:hidden"
        >
          <span>{state.whatsappAvailable === false ? 'WhatsApp · not on this phone' : `WhatsApp companion · ${waCount} messages`}</span>
          <span aria-hidden>{waOpen ? '▾' : '▴'}</span>
        </button>
        {waOpen && (
          <div className="absolute inset-x-0 bottom-10 top-16 z-20 overflow-hidden rounded-t-2xl shadow-2xl lg:hidden">
            <WhatsAppPanel />
          </div>
        )}
      </div>
      <div className={cn(frame, 'hidden w-[390px] lg:flex', state.whatsappAvailable === false && 'opacity-60')}>
        <WhatsAppPanel />
      </div>
    </div>
  );
}
