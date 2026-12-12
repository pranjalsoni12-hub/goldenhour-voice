import { useRef, useState } from 'react';
import { mediaView, voiceCaptions } from '../../companion/companionView';
import { useEngines } from '../../hooks/useEngines';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { MessageBubble } from './MessageBubble';

/** Basic phone: the companion collapses to this one pill - the 108 call carries everything. */
export function BasicPhonePill() {
  return (
    <span data-testid="basic-phone-pill" className="inline-flex w-fit items-center gap-1.5 rounded-full bg-slate-200 px-3 py-1 text-[12px] font-semibold text-slate-700 ring-1 ring-slate-300">
      📵 Basic Phone Mode · 108 Voice Only
    </span>
  );
}

/**
 * Tab 1, secondary: the Smartphone Live Companion - the mobile web link 108 sends by SMS /
 * WhatsApp to a caller who has a smartphone. Compact and in this order: the last 2-3 caption
 * lines of the call (a strip, not a chat wall), 1-tap GPS pin + scene photo, the live ambulance
 * tracker, and the visual CPR / first-aid guide ONLY while that step or CPR is in progress.
 * Desktop: a slim side card. Phone: collapsible under the call.
 */
export function CompanionPanel({ collapsible = false }: { collapsible?: boolean }) {
  const { state, local } = useStore();
  const { bystander } = useEngines();
  const [open, setOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  if (state.whatsappAvailable === false) return <BasicPhonePill />;
  const items = mediaView(state);
  const captions = voiceCaptions(state.messages, local.dialect, state.bystanderLang).slice(-3);
  const pinShared = Boolean(state.gps && state.gps.source !== 'fallback');
  const live = state.started && state.handoffAt === null;
  const body = (
    <div className="space-y-2 px-2.5 pb-3 pt-2">
      <ol data-testid="companion-captions" className="space-y-0.5 rounded-lg bg-white/90 px-2 py-1.5 shadow-sm">
        {captions.length === 0 ? (
          <li className="text-[11.5px] text-slate-400">Live captions of the call appear here.</li>
        ) : (
          captions.map((c) => (
            <li key={c.id} className="truncate text-[12px] leading-snug text-slate-800" title={c.text}>
              <b className={c.speaker === 'bot' ? 'text-emerald-700' : 'text-amber-700'}>{c.speaker === 'bot' ? '108 ' : 'You '}</b>
              {c.text}
            </li>
          ))
        )}
      </ol>
      {live && (
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            data-testid="companion-gps"
            disabled={pinShared}
            onClick={() => bystander.shareLocation()}
            className="rounded-lg bg-white px-2 py-1.5 text-[12px] font-semibold text-slate-800 shadow-sm ring-1 ring-slate-200 disabled:text-emerald-700"
          >
            {pinShared ? '📍 Pin shared ✓' : '📍 Share GPS pin'}
          </button>
          <button
            type="button"
            data-testid="companion-photo"
            onClick={() => fileRef.current?.click()}
            className="rounded-lg bg-white px-2 py-1.5 text-[12px] font-semibold text-slate-800 shadow-sm ring-1 ring-slate-200"
          >
            📷 Scene photo
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              e.target.value = '';
              if (file) void bystander.handlePhoto(file);
            }}
          />
        </div>
      )}
      <div data-testid="whatsapp-media-items" className="space-y-2">
        {items.map((e) => (
          <MessageBubble key={e.message.id} entry={e} dialect={local.dialect} showQuickReplies={false} />
        ))}
      </div>
    </div>
  );
  return (
    <section data-testid="companion-panel" className="flex min-h-0 w-full flex-col overflow-hidden rounded-2xl bg-wa-bg shadow-md ring-1 ring-black/10">
      <button
        type="button"
        data-testid="whatsapp-drawer-toggle"
        disabled={!collapsible}
        aria-expanded={collapsible ? open : true}
        onClick={() => setOpen((v) => !v)}
        className="flex shrink-0 items-center justify-between gap-2 bg-wa-dark px-3 py-2 text-left text-white disabled:cursor-default"
      >
        <span className="min-w-0 leading-tight">
          <span className="block text-[13px] font-semibold">Smartphone Live Companion</span>
          <span className="block text-[10.5px] text-white/70">(SMS / WhatsApp Link) · {items.length} item{items.length === 1 ? '' : 's'}</span>
        </span>
        {collapsible && <span aria-hidden>{open ? '▾' : '▸'}</span>}
      </button>
      <div className={cn('wa-pattern min-h-0 flex-1 overflow-y-auto', collapsible && 'max-h-[45vh]', collapsible && !open && 'hidden')}>{body}</div>
    </section>
  );
}
