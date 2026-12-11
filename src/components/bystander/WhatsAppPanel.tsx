import { useStore } from '../../state/store';
import { ChatHeader } from './ChatHeader';
import { ChatThread } from './ChatThread';
import { WhatsappPills } from './WhatsappPills';

/**
 * Tab 1, secondary: the WhatsApp companion - only what real WhatsApp can carry: the automated
 * 108 text, the GPS pin, the caller's photo, static first-aid / CPR guide images and the live
 * tracking link. No live CPR widget (that lives on the 108 call). Basic phone: dimmed, the
 * call goes on by voice.
 */
export function WhatsAppPanel() {
  const { state } = useStore();
  const none = state.whatsappAvailable === false;
  return (
    <section data-testid="whatsapp-panel" className="relative flex h-full min-h-0 flex-col overflow-hidden bg-wa-bg">
      <ChatHeader />
      <WhatsappPills />
      {none ? (
        <div data-testid="voice-only-panel" className="flex flex-1 flex-col items-center justify-center gap-2 bg-slate-100 px-6 text-center text-slate-500">
          <div className="text-3xl opacity-50">📵</div>
          <p className="text-sm font-semibold text-slate-600">No WhatsApp on this phone</p>
          <p className="text-xs leading-snug">The 108 voice call continues: every step is spoken, the ETA is read out, and the EMT takes the scene photos.</p>
        </div>
      ) : (
        <ChatThread />
      )}
    </section>
  );
}
