import type { ChatMessage } from '../../types';
import { cn } from '../../utils/misc';
import { formatTime } from '../../utils/time';
import { PinIcon } from '../ui/Icons';
import { QuickReplies } from './QuickReplies';

function Meta({ ts, mine }: { ts: number; mine: boolean }) {
  return (
    <span className="float-right ml-2 mt-1 flex translate-y-1 items-center gap-0.5 text-[10px] text-slate-500">
      {formatTime(ts)}
      {mine && <span className="text-wa-tick">✓✓</span>}
    </span>
  );
}

export function MessageBubble({ message: m, showQuickReplies }: { message: ChatMessage; showQuickReplies: boolean }) {
  if (m.from === 'system') {
    return (
      <div className="mx-auto w-fit max-w-[85%] rounded-md bg-sky-50 px-2.5 py-1 text-center text-[11px] text-sky-900 shadow-sm">
        {m.text}
      </div>
    );
  }

  const mine = m.from === 'bystander';
  const bubble = cn(
    'relative max-w-[82%] rounded-lg px-2.5 py-1.5 text-[14.5px] leading-snug text-slate-900 shadow-sm',
    mine ? 'ml-auto rounded-tr-none bg-wa-bubble' : 'mr-auto rounded-tl-none bg-white',
  );

  if (m.kind === 'gps' && m.lat !== undefined && m.lng !== undefined) {
    return (
      <div className={cn(bubble, 'p-1')}>
        <a
          href={`https://www.google.com/maps?q=${m.lat},${m.lng}`}
          target="_blank"
          rel="noreferrer"
          className="block w-60 overflow-hidden rounded-md"
        >
          <div className="map-tile relative h-28">
            <PinIcon className="absolute left-1/2 top-1/2 h-9 w-9 -translate-x-1/2 -translate-y-full fill-red-500 text-red-700 drop-shadow" />
          </div>
          <div className="px-1.5 pt-1 text-[13px] font-semibold text-slate-800">📍 Live location</div>
          <div className="px-1.5 pb-0.5 text-[11px] text-slate-500">
            {m.lat.toFixed(4)}, {m.lng.toFixed(4)} · {m.gpsSource === 'device' ? 'GPS' : 'approx (fallback)'}
          </div>
        </a>
        <div className="px-1.5 pb-0.5">
          <Meta ts={m.ts} mine={mine} />
          <span className="block h-3" />
        </div>
      </div>
    );
  }

  if (m.kind === 'photo' && m.imageUrl) {
    return (
      <div className={cn(bubble, 'p-1')}>
        <div className="relative h-44 w-60 overflow-hidden rounded-md bg-slate-200">
          <img
            src={m.imageUrl}
            alt="Crash scene photo"
            className={cn('h-full w-full object-cover', m.blurry && 'scale-110 blur-[7px]')}
          />
          {m.blurry && (
            <span className="absolute inset-x-0 bottom-2 mx-auto w-fit rounded-full bg-black/60 px-2.5 py-0.5 text-xs font-semibold text-white">
              Photo saaf nahi
            </span>
          )}
        </div>
        <div className="px-1.5 pb-0.5">
          <Meta ts={m.ts} mine={mine} />
          <span className="block h-3" />
        </div>
      </div>
    );
  }

  return (
    <div className={bubble}>
      <p className={cn(m.lowConfidence && 'italic text-slate-500')}>
        {m.text}
        {m.lowConfidence && <span className="ml-1 text-[11px] not-italic text-amber-700">🔇 unclear</span>}
      </p>
      {m.subtitle && <p className="mt-0.5 text-[12px] leading-snug text-slate-500">{m.subtitle}</p>}
      {m.source === 'ai' && (
        <span className="mt-0.5 inline-block rounded bg-emerald-50 px-1 text-[9px] font-bold uppercase tracking-wide text-emerald-700">AI</span>
      )}
      {showQuickReplies && (
        <div className="mt-2 w-64 max-w-full">
          <QuickReplies />
        </div>
      )}
      <Meta ts={m.ts} mine={mine} />
      <span className="block h-1" />
    </div>
  );
}
