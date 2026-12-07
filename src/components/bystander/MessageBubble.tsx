import type { CompanionEntry } from '../../companion/companionView';
import { cn } from '../../utils/misc';
import { formatTime } from '../../utils/time';
import { PinIcon } from '../ui/Icons';
import { QuickReplies } from './QuickReplies';

/** Incoming-only meta: time, never read ticks (nothing here is sent by the bystander). */
function Meta({ ts }: { ts: number }) {
  return <span className="float-right ml-2 mt-1 translate-y-1 text-[10px] text-slate-500">{formatTime(ts)}</span>;
}

function Prefix({ entry }: { entry: CompanionEntry }) {
  return (
    <span className={cn('block text-[11.5px] font-bold leading-tight', entry.speaker === 'bot' ? 'text-wa-teal' : 'text-amber-700')}>
      {entry.prefix}
    </span>
  );
}

/**
 * One companion-feed bubble. Sole-sender model: every bubble is an INCOMING message from
 * GoldenHour Voice (left-aligned, white). The bystander's own words appear as a relayed
 * transcript line ("मददगार: …"), never as an outgoing green bubble.
 */
export function MessageBubble({ entry, showQuickReplies }: { entry: CompanionEntry; showQuickReplies: boolean }) {
  const m = entry.message;
  const relayed = entry.speaker === 'bystander';
  const bubble = cn(
    'relative mr-auto max-w-[86%] rounded-lg rounded-tl-none px-2.5 py-1.5 text-[14.5px] leading-snug text-slate-900 shadow-sm',
    relayed ? 'border-l-[3px] border-amber-400 bg-amber-50/90' : 'bg-white',
    m.from === 'system' && 'bg-sky-50 text-[13px] text-sky-900',
  );

  if (m.kind === 'gps' && m.lat !== undefined && m.lng !== undefined) {
    return (
      <div className={cn(bubble, 'p-1')} data-incoming="true">
        <div className="px-1.5 pt-0.5">
          <Prefix entry={entry} />
        </div>
        <a
          href={`https://www.google.com/maps?q=${m.lat},${m.lng}`}
          target="_blank"
          rel="noreferrer"
          className="mt-1 block w-60 overflow-hidden rounded-md"
        >
          <div className="map-tile relative h-28">
            <PinIcon className="absolute left-1/2 top-1/2 h-9 w-9 -translate-x-1/2 -translate-y-full fill-red-500 text-red-700 drop-shadow" />
          </div>
          <div className="px-1.5 pt-1 text-[13px] font-semibold text-slate-800">📍 मददगार की लाइव लोकेशन</div>
          <div className="px-1.5 pb-0.5 text-[11px] text-slate-500">
            {m.lat.toFixed(4)}, {m.lng.toFixed(4)} · {m.gpsSource === 'device' ? 'GPS' : 'approx (fallback)'}
          </div>
        </a>
        <div className="px-1.5 pb-0.5">
          <Meta ts={m.ts} />
          <span className="block h-3" />
        </div>
      </div>
    );
  }

  if (m.kind === 'photo' && m.imageUrl) {
    return (
      <div className={cn(bubble, 'p-1')} data-incoming="true">
        <div className="px-1.5 pb-1 pt-0.5">
          <Prefix entry={entry} />
        </div>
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
          <Meta ts={m.ts} />
          <span className="block h-3" />
        </div>
      </div>
    );
  }

  return (
    <div className={bubble} data-incoming="true">
      <Prefix entry={entry} />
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
      <Meta ts={m.ts} />
      <span className="block h-1" />
    </div>
  );
}
