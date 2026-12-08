import { useEffect, useRef } from 'react';
import { voiceCaptions } from '../../companion/companionView';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';

/**
 * Basic phone, no WhatsApp: replaces the WhatsApp feed with the call's status and live
 * captions of what was said. No guide cards, photos or 108 tracking card - the bystander
 * gets everything by voice.
 */
export function VoiceOnlyPanel() {
  const { state, local } = useStore();
  const captions = voiceCaptions(state.messages, local.dialect);
  const compact = state.phase === 'cpr';
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [captions.length]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-wa-bg" data-testid="voice-only-panel">
      <section className="mx-2.5 mt-2.5 shrink-0 rounded-xl bg-white px-3 py-2 shadow-sm ring-1 ring-slate-200" data-compact={compact}>
        <div className="text-[13px] font-black leading-tight text-slate-900">📞 Basic Phone · Voice-Only Mode (No WhatsApp)</div>
        {/* During CPR the pinned card takes half the screen: keep the notes to one line so captions stay readable. */}
        {compact ? (
          <p className="mt-0.5 truncate text-[11.5px] text-slate-600">Guides spoken · ETA every 3–4 turns · EMT takes photos</p>
        ) : (
          <ul className="mt-1.5 space-y-0.5 text-[12px] leading-snug text-slate-600">
            <li>🔇 Picture guides are off: every step is spoken.</li>
            <li>🚑 The ambulance ETA is spoken every 3–4 turns.</li>
            <li>📷 The EMT will capture scene &amp; injury photos for the ER.</li>
          </ul>
        )}
      </section>
      <div className="px-3.5 pb-1 pt-2 text-[10px] font-bold uppercase tracking-wider text-slate-500">Live captions</div>
      <div ref={scrollRef} data-testid="voice-captions" className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2.5 pb-3">
        {captions.map((c) => (
          <p
            key={c.id}
            data-speaker={c.speaker}
            className={cn(
              'w-fit max-w-[92%] rounded-lg px-2.5 py-1 text-[13px] leading-snug text-slate-900 shadow-sm',
              c.speaker === 'bot' ? 'bg-white' : 'ml-auto bg-wa-bubble',
            )}
          >
            <span className={cn('mr-1.5 text-[10px] font-bold uppercase', c.speaker === 'bot' ? 'text-wa-teal' : 'text-amber-700')}>
              {c.speaker === 'bot' ? 'Voice' : 'Caller'}
            </span>
            {c.text}
          </p>
        ))}
      </div>
    </div>
  );
}
