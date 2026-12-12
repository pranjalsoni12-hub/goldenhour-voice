import { useState } from 'react';
import { mediaView } from '../../companion/companionView';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { MessageBubble } from './MessageBubble';

/** Basic phone: the WhatsApp card collapses to this one pill - the 108 call carries everything. */
export function BasicPhonePill() {
  return (
    <span data-testid="basic-phone-pill" className="inline-flex w-fit items-center gap-1.5 rounded-full bg-slate-200 px-3 py-1 text-[12px] font-semibold text-slate-700 ring-1 ring-slate-300">
      📵 Basic Phone Mode · 108 Voice Only
    </span>
  );
}

/**
 * Tab 1, secondary: a slim WhatsApp Media card (not a second phone). It shows ONLY real
 * WhatsApp media - the GPS pin, the caller's photo, the live tracking link and a first-aid /
 * CPR guide card while that step or CPR is in progress. The spoken call is never mirrored here.
 * Desktop: a side card. Phone: a collapsible section under the call.
 */
export function WhatsAppMediaCard({ collapsible = false }: { collapsible?: boolean }) {
  const { state, local } = useStore();
  const [open, setOpen] = useState(false);
  if (state.whatsappAvailable === false) return <BasicPhonePill />;
  const items = mediaView(state);
  const body = (
    <div data-testid="whatsapp-media-items" className="space-y-2 px-2.5 pb-3 pt-2">
      {items.length === 0 ? (
        <p className="text-[12px] leading-snug text-slate-500">The GPS pin, scene photo, ambulance tracking link and live first-aid guide appear here.</p>
      ) : (
        items.map((e) => <MessageBubble key={e.message.id} entry={e} dialect={local.dialect} showQuickReplies={false} />)
      )}
    </div>
  );
  return (
    <section data-testid="whatsapp-media" className="flex min-h-0 w-full flex-col overflow-hidden rounded-2xl bg-wa-bg shadow-md ring-1 ring-black/10">
      <button
        type="button"
        data-testid="whatsapp-drawer-toggle"
        disabled={!collapsible}
        aria-expanded={collapsible ? open : true}
        onClick={() => setOpen((v) => !v)}
        className="flex shrink-0 items-center justify-between gap-2 bg-wa-dark px-3 py-2 text-left text-[13px] font-semibold text-white disabled:cursor-default"
      >
        <span>WhatsApp Media · {items.length}</span>
        {collapsible && <span aria-hidden>{open ? '▾' : '▸'}</span>}
      </button>
      <div className={cn('wa-pattern min-h-0 flex-1 overflow-y-auto', collapsible && 'max-h-[45vh]', collapsible && !open && 'hidden')}>{body}</div>
    </section>
  );
}
