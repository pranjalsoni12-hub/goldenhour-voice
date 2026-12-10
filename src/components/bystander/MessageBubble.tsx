import { entryText, type CompanionEntry } from '../../companion/companionView';
import type { Dialect } from '../../types';
import { CPR_BPM } from '../../engine/bystanderEngine';
import { cprPulseSeconds, GUIDE_CARDS } from '../../logic/guides';
import { cn } from '../../utils/misc';
import { formatTime } from '../../utils/time';
import { PinIcon } from '../ui/Icons';
import { useNow } from '../../hooks/useNow';
import { etaMinutes, formatKm, liveAmbulance, sceneProgress, SIMULATED_TAG, UNIT_LABEL } from '../../logic/telemetry';
import { useStore } from '../../state/store';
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
 * One chat bubble. What GoldenHour Voice says is incoming (left, white, "GoldenHour Voice:");
 * what the bystander said is shown like their own WhatsApp message: outgoing (right, green),
 * no sender header, same font. (The real WhatsApp mirror still relays it with a "मददगार:" prefix.)
 */
export function MessageBubble({ entry, showQuickReplies, dialect = 'hi' }: { entry: CompanionEntry; showQuickReplies: boolean; dialect?: Dialect }) {
  const m = entry.message;
  const text = entryText(entry, dialect);
  const outgoing = entry.speaker === 'bystander';
  const bubble = cn(
    'relative max-w-[86%] rounded-lg px-2.5 py-1.5 text-[14.5px] leading-snug text-slate-900 shadow-sm',
    outgoing ? 'ml-auto rounded-tr-none bg-[#d9fdd3]' : 'mr-auto rounded-tl-none bg-white',
    m.from === 'system' && m.kind !== 'guide' && 'bg-sky-50 text-[13px] text-sky-900',
  );
  const dir = outgoing ? { 'data-outgoing': 'true' } : { 'data-incoming': 'true' };
  const prefix = outgoing ? null : <Prefix entry={entry} />;

  if (m.kind === 'gps' && m.lat !== undefined && m.lng !== undefined) {
    return (
      <div className={cn(bubble, 'p-1')} {...dir}>
        <div className="px-1.5 pt-0.5">
          {prefix}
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
          <div className="px-1.5 pt-1 text-[13px] font-semibold text-slate-800">📍 लाइव लोकेशन</div>
          <div className="px-1.5 pb-0.5 text-[11px] text-slate-500">
            {m.lat.toFixed(4)}, {m.lng.toFixed(4)} · {m.gpsSource === 'device' ? 'GPS' : m.gpsSource === 'demo' ? 'GPS · demo corridor' : 'approx (fallback)'}
          </div>
        </a>
        <div className="px-1.5 pb-0.5">
          <Meta ts={m.ts} />
          <span className="block h-3" />
        </div>
      </div>
    );
  }

  if (m.kind === 'guide' && m.guide) {
    const card = GUIDE_CARDS[m.guide];
    return (
      <div className={cn(bubble, 'w-[260px] p-1')} {...dir} data-guide={m.guide}>
        <div className="px-1.5 pt-0.5">
          {prefix}
        </div>
        <div className="relative mt-1 overflow-hidden rounded-md ring-1 ring-black/5">
          <img src={card.src} alt={card.subtitle} className="block h-auto w-full" />
          {m.guide === 'cpr' && (
            // Pulse ring synced to the coaching tempo (110 / min).
            <span
              aria-hidden
              className="pointer-events-none absolute left-[43%] top-[57%] h-7 w-7 -translate-x-1/2 -translate-y-1/2 animate-ping rounded-full border-[3px] border-red-500"
              style={{ animationDuration: `${cprPulseSeconds(CPR_BPM)}s` }}
            />
          )}
          <span className="absolute right-1.5 top-1.5 rounded bg-white/90 px-1.5 py-px text-[9px] font-bold uppercase tracking-wide text-red-700">
            Red Cross · IFRC
          </span>
        </div>
        <div className="px-1.5 pb-0.5 pt-1">
          <p className="text-[13.5px] font-semibold leading-snug">{text}</p>
          {m.subtitle && <p className="mt-0.5 text-[11.5px] leading-snug text-slate-500">{m.subtitle}</p>}
          <Meta ts={m.ts} />
          <span className="block h-3" />
        </div>
      </div>
    );
  }

  if (m.kind === 'ambulance') {
    return (
      <div className={cn(bubble, 'w-[272px] p-1')} {...dir} data-ambulance-card="true">
        <div className="px-1.5 pt-0.5">
          {prefix}
        </div>
        <AmbulanceCard dialect={dialect} />
        <div className="px-1.5 pb-0.5">
          <Meta ts={m.ts} />
          <span className="block h-3" />
        </div>
      </div>
    );
  }

  if (m.kind === 'photo' && m.imageUrl) {
    return (
      <div className={cn(bubble, 'p-1')} {...dir}>
        <div className="px-1.5 pb-1 pt-0.5">
          {prefix}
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
    <div className={bubble} {...dir}>
      {prefix}
      <p className={cn(m.lowConfidence && 'italic text-slate-500')}>
        {text}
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

/** Live 108 dispatch card: unit, distance / ETA to the accident site, progress, tracking link. */
function AmbulanceCard({ dialect }: { dialect: Dialect }) {
  const { state, handle } = useStore();
  const now = useNow(1000);
  const amb = liveAmbulance(state, now);
  if (!amb) return null;
  const arrived = state.handoffAt !== null || amb.leg === 'hospital' || amb.status === 'at_scene';
  const pct = Math.round(sceneProgress(amb) * 100);
  const bun = dialect === 'bun';
  const title = arrived ? (bun ? '108 एम्बुलेंस आ गई ✓' : '108 एम्बुलेंस पहुँच गई ✓') : bun ? '108 एम्बुलेंस निकर चुकी है' : '108 एम्बुलेंस रवाना हो चुकी है';
  return (
    <div className="mt-1 overflow-hidden rounded-md bg-slate-900 text-slate-100 ring-1 ring-black/5">
      <div className="flex items-center gap-2 px-2.5 pt-2">
        <span className="text-lg" aria-hidden>
          🚑
        </span>
        <div className="min-w-0">
          <p className="text-[13.5px] font-bold leading-tight">{title}</p>
          <p className="text-[11px] text-slate-400">
            {UNIT_LABEL} · {SIMULATED_TAG}
          </p>
        </div>
      </div>
      <p className="px-2.5 pt-1.5 text-[13px] font-semibold tabular-nums" data-testid="ambulance-card-eta">
        {arrived ? 'Arrived · crew with the patient' : `${formatKm(amb.toScene.distanceKm)} away · ${etaMinutes(amb.toScene.etaSeconds)} min ETA`}
      </p>
      <div className="mx-2.5 mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-700" role="progressbar" aria-valuenow={arrived ? 100 : pct} aria-valuemin={0} aria-valuemax={100}>
        <div className={cn('h-full rounded-full transition-all duration-700', arrived ? 'bg-emerald-400' : 'bg-rose-500')} style={{ width: `${arrived ? 100 : pct}%` }} />
      </div>
      <a
        href="?view=track"
        onClick={(e) => {
          e.preventDefault();
          handle.setLocal({ tracker: true });
        }}
        className="block px-2.5 pb-2 pt-1.5 text-[13px] font-bold text-sky-300 hover:underline"
      >
        Track Ambulance Live →
      </a>
    </div>
  );
}
