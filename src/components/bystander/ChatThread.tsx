import { useEffect, useRef } from 'react';
import { companionView } from '../../companion/companionView';
import { useStore } from '../../state/store';
import { MessageBubble } from './MessageBubble';

export function ChatThread() {
  const { state, local } = useStore();
  const scrollRef = useRef<HTMLDivElement>(null);
  // Sole-sender feed: every entry is an incoming message from GoldenHour Voice
  // (EMT photos belong to the clinical team and are filtered out).
  const entries = companionView(state.messages);
  const messages = entries.map((e) => e.message);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    // Images / layout changes (pinned card resize) can settle a frame later.
    const raf = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [messages.length, state.noiseFallback, state.phase]);

  // HAAN / NA render inside the latest bot bubble that asked for them.
  let quickReplyId: string | null = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].quickReplies) {
      quickReplyId = messages[i].id;
      break;
    }
  }

  return (
    <div ref={scrollRef} className="wa-pattern min-h-0 flex-1 space-y-1.5 overflow-y-auto px-2.5 py-3">
      <div className="mx-auto w-fit rounded-md bg-white/90 px-2.5 py-0.5 text-[11px] font-medium text-slate-500 shadow-sm">TODAY</div>
      <div className="mx-auto max-w-[88%] rounded-md bg-amber-50 px-3 py-1.5 text-center text-[11px] leading-snug text-amber-900 shadow-sm">
        🔒 Section 134A, Motor Vehicles Act: Good Samaritans who help crash victims are legally protected.
      </div>
      {entries.map((e) => (
        <MessageBubble key={e.message.id} entry={e} dialect={local.dialect} showQuickReplies={state.noiseFallback && e.message.id === quickReplyId} />
      ))}
    </div>
  );
}
