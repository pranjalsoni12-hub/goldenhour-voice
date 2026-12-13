import { useEffect, useRef, useState } from 'react';
import { companionView, mediaView, voiceCaptions } from '../../companion/companionView';
import { callElapsed, cprModuleVisible, LIVE_LINK, trackerVisible } from '../../companion/phoneScreen';
import { CHIP_TEXT } from '../../engine/bystanderEngine';
import { useBeat, useEngines, useSttStats } from '../../hooks/useEngines';
import { useNow } from '../../hooks/useNow';
import { currentCardLine } from '../../logic/firstAid';
import { clipLength, locationLocked, lockedPlace } from '../../logic/media';
import { useStore } from '../../state/store';
import type { NoiseChip } from '../../types';
import { cn } from '../../utils/misc';
import { formatClock } from '../../utils/time';
import { AgentPill, useAgentState } from './KeypadCallScreen';
import { MessageBubble } from './MessageBubble';

/** Photos one link may send (the EMT, ER and Hub show every one). */
export const MAX_PHOTOS = 4;

const CHIPS: ReadonlyArray<{ id: NoiseChip; label: string; tone: string }> = [
  { id: 'not_breathing', label: 'साँस नहीं आ रही · CPR', tone: 'bg-red-600 text-white' },
  { id: 'bleeding', label: 'बहुत खून बह रहा है', tone: 'bg-red-800 text-white' },
  { id: 'arrived', label: CHIP_TEXT.arrived, tone: 'bg-emerald-700 text-white' },
];

/** The interactive CPR module: the 110 BPM pulse on the same beat as her count, placement, Stop, Pause / Resume. */
function CprModule() {
  const { state } = useStore();
  const { bystander } = useEngines();
  const beat = useBeat();
  const paused = state.cprPausedAt !== null;
  return (
    <section data-testid="cpr-module" data-paused={paused} className="shrink-0 border-b border-red-200 bg-red-600 px-3 py-2.5 text-white">
      <div className="flex items-center gap-3">
        <div className="relative grid h-16 w-16 shrink-0 place-items-center">
          {!paused && <span className="absolute inset-0 animate-cpr rounded-full bg-white/30" />}
          <span className="relative grid h-14 w-14 place-items-center rounded-full bg-white text-3xl font-black tabular-nums text-red-600 shadow-lg" data-testid="cpr-beat">
            {paused ? '❚❚' : beat || '•'}
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-bold uppercase tracking-[0.14em] text-red-100">{paused ? 'CPR paused' : 'Live CPR · 110 / min'}</div>
          <p className="text-[14px] font-bold leading-snug">छाती के बीच — ज़ोर से, तेज़ · 100–120/min</p>
          <p className="text-[11px] text-red-100">Centre of the chest, both hands, push hard and fast with her count.</p>
        </div>
      </div>
      <CprDemoVideo running={!paused} />
      {!paused && (
        <button
          type="button"
          data-testid="stop-cpr-now"
          onClick={() => bystander.pauseCpr()}
          className="mt-2 w-full rounded-xl bg-red-800 py-2.5 text-[16px] font-black uppercase tracking-wide text-white shadow-lg ring-2 ring-white"
        >
          ■ STOP CPR
        </button>
      )}
      <div className={cn('mt-2 grid gap-2', paused ? 'grid-cols-2' : 'grid-cols-1')}>
        <button type="button" data-testid="stop-cpr" onClick={() => bystander.reportBreathingReturned()} className="rounded-full bg-white py-1.5 text-[13px] font-bold text-red-700 shadow">
          साँस आ गई (Stop)
        </button>
        {paused && (
          <button
            type="button"
            data-testid="resume-cpr"
            onClick={() => bystander.resumeCpr()}
            className="rounded-full bg-red-800 py-1.5 text-[13px] font-bold text-white ring-1 ring-white/40"
          >
            ▶ Resume
          </button>
        )}
      </div>
    </section>
  );
}

/**
 * The 20 s hands-only CPR demo, looping while CPR runs. Always muted (its own spoken count must
 * never reach the mic); paused, rewound and hidden the moment CPR pauses or stops.
 */
function CprDemoVideo({ running }: { running: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const v = ref.current;
    const reset = () => {
      if (!v) return;
      v.pause();
      v.currentTime = 0;
    };
    if (!running) reset();
    return reset;
  }, [running]);
  if (!running || failed) return null;
  return (
    <video
      ref={ref}
      data-testid="cpr-demo-video"
      src="/cpr-demo.mp4"
      autoPlay
      loop
      muted
      playsInline
      preload="auto"
      onError={() => setFailed(true)}
      className="mt-2 aspect-video max-h-40 w-full rounded-lg bg-black object-cover"
    />
  );
}

/**
 * State B - the 108 Live Browser Companion: the page the SMS link opens, inside the SAME phone.
 * The 108 voice call carries on hands-free (pinned bar; "← Keypad Call" goes back to it). CPR
 * module while CPR runs, live captions, Share Location / Send Photo / Send Video (synced to the
 * EMT, ER and Hub at once), the ambulance tracker only once the location is locked, and three
 * 1-tap emergency chips for when talking is not possible.
 */
export function BrowserCompanion({ onBack }: { onBack: () => void }) {
  const { state, local } = useStore();
  const { bystander } = useEngines();
  const agent = useAgentState();
  const stt = useSttStats();
  const now = useNow(1000);
  const photoRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLInputElement>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  const [locNote, setLocNote] = useState<string | null>(null);
  const live = state.handoffAt === null;
  const captions = voiceCaptions(state.messages, local.dialect, state.bystanderLang).slice(-30);
  const sent = state.messages.filter((m) => m.from === 'bystander' && (m.kind === 'photo' || m.kind === 'video'));
  const photos = sent.filter((m) => m.kind === 'photo').length;
  const photoRoom = Math.max(0, MAX_PHOTOS - photos);
  const ended = state.callEndedAt !== null;
  const tracker = trackerVisible(state) ? companionView(state.messages).find((e) => e.message.kind === 'ambulance') : undefined;
  const guides = mediaView(state).filter((e) => e.message.kind === 'guide' && e.message.guide !== 'cpr');
  const backup = Boolean(state.demoFallbacks?.sarvamDown) || stt.engine === 'browser' || stt.engine === 'backoff';
  const locked = locationLocked(state);
  const step = state.phase === 'steps' ? currentCardLine(state).line : null;

  useEffect(() => {
    const el = feedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [captions.length]);

  const share = async () => {
    const r = await bystander.shareLocation();
    setLocNote(r === 'unavailable' ? 'GPS unavailable — tell 108 your nearest landmark' : null);
  };

  // Up to 4 photos in one pick: each goes live to the EMT, ER and Hub; only the last one is acknowledged aloud.
  const sendPhotos = async (files: File[]) => {
    const batch = files.slice(0, photoRoom);
    for (let i = 0; i < batch.length; i++) await bystander.handlePhoto(batch[i], { quiet: i < batch.length - 1 });
  };

  return (
    <section data-testid="browser-companion" className="flex h-full min-h-0 flex-col bg-slate-100 text-slate-900">
      <div className="shrink-0 bg-emerald-700 px-3 py-1.5 text-white">
        <div className="flex items-center justify-between gap-2">
          <button type="button" data-testid="back-to-keypad" onClick={onBack} className="shrink-0 rounded-full bg-white/15 px-2.5 py-0.5 text-[11.5px] font-semibold hover:bg-white/25">
            ← Keypad Call
          </button>
          <span data-testid="hands-free-bar" className="flex min-w-0 items-center gap-1.5 truncate text-[12px] font-bold">
            <span className={cn('h-2 w-2 rounded-full', ended ? 'bg-slate-300' : 'animate-pulse bg-emerald-200')} />
            {ended ? '108 Call Ended · Case Live' : `108 Call Active · Hands-Free · ${formatClock(callElapsed(state, now))}`}
          </span>
          {live && (
            <button
              type="button"
              data-testid={ended ? 'companion-reconnect' : 'companion-call-108'}
              onClick={() => (ended ? bystander.reconnectCall() : onBack())}
              className={cn(
                'shrink-0 rounded-full px-2.5 py-0.5 text-[11.5px] font-black shadow ring-1',
                ended ? 'animate-pulse bg-white text-red-700 ring-red-200' : 'bg-white text-emerald-800 ring-emerald-200',
              )}
            >
              {ended ? '📞 Reconnect Call' : '📞 Call 108'}
            </button>
          )}
        </div>
        <div className="mt-1 flex items-center justify-between gap-2">
          <span className="truncate rounded-md bg-emerald-900/40 px-2 py-0.5 font-mono text-[10.5px] text-emerald-50">🔒 {LIVE_LINK}</span>
          <AgentPill agent={agent} className="!py-0.5" />
        </div>
        {backup && (
          <div data-testid="browser-voice-backup" className="mt-1 rounded bg-amber-300/90 px-2 py-0.5 text-center text-[10.5px] font-bold text-amber-950">
            Browser Voice Backup Active
          </div>
        )}
      </div>

      {cprModuleVisible(state) && <CprModule />}
      {step && live && (
        <div className="shrink-0 border-b border-slate-200 bg-white px-3 py-1.5">
          <span className="text-[10px] font-bold uppercase tracking-wide text-red-600">Now · Red Cross</span>
          <p className="text-[13px] font-semibold leading-snug">{local.dialect === 'bun' && step.bun ? step.bun : step.dev}</p>
        </div>
      )}

      <div ref={feedRef} data-testid="companion-captions" className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-3 py-2">
        {captions.length === 0 ? (
          <p className="text-center text-[12px] text-slate-400">What 108 hears and says appears here, live.</p>
        ) : (
          captions.map((c) => (
            <p
              key={c.id}
              data-speaker={c.speaker}
              className={cn(
                'w-fit max-w-[86%] rounded-2xl px-3 py-1.5 text-[13px] leading-snug shadow-sm',
                c.speaker === 'bot' ? 'mr-auto rounded-tl-sm bg-white' : 'ml-auto rounded-tr-sm bg-emerald-100',
              )}
            >
              {c.text}
            </p>
          ))
        )}
        {guides.map((e) => (
          <MessageBubble key={e.message.id} entry={e} dialect={local.dialect} showQuickReplies={false} />
        ))}
        {tracker && (
          <div data-testid="eta-tracker">
            <MessageBubble entry={tracker} dialect={local.dialect} showQuickReplies={false} />
          </div>
        )}
      </div>

      {live && (
        <div className="shrink-0 space-y-1.5 border-t border-slate-200 bg-white px-2.5 pb-2.5 pt-2">
          {sent.length > 0 && (
            <div data-testid="companion-sent" className="flex gap-1.5 overflow-x-auto">
              {sent.map((m) => (
                <span key={m.id} className="relative h-10 w-14 shrink-0 overflow-hidden rounded-md bg-slate-200 ring-1 ring-slate-300" data-kind={m.kind}>
                  {(m.kind === 'video' ? m.posterUrl : m.imageUrl) && <img src={m.kind === 'video' ? m.posterUrl : m.imageUrl} alt="" className="h-full w-full object-cover" />}
                  {m.kind === 'video' && <span className="absolute bottom-0 right-0 rounded-tl bg-black/60 px-1 text-[9px] text-white">▶ {clipLength(m.durationSec)}</span>}
                </span>
              ))}
            </div>
          )}
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              data-testid="share-location"
              disabled={locked}
              onClick={() => void share()}
              className={cn('rounded-xl px-1 py-2 text-[12px] font-bold shadow-sm ring-1', locked ? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : 'bg-slate-900 text-white ring-slate-900')}
            >
              {locked ? '📍 Location ✓' : '📍 Share Location'}
            </button>
            <button
              type="button"
              data-testid="send-photo"
              disabled={photoRoom === 0}
              onClick={() => photoRef.current?.click()}
              className="rounded-xl bg-slate-900 px-1 py-2 text-[12px] font-bold text-white shadow-sm disabled:opacity-40"
            >
              {photos ? `📷 Photo (${photos}/${MAX_PHOTOS})` : '📷 Send Photo'}
            </button>
            <button type="button" data-testid="send-video" onClick={() => videoRef.current?.click()} className="rounded-xl bg-slate-900 px-1 py-2 text-[12px] font-bold text-white shadow-sm">
              🎥 Send Video
            </button>
          </div>
          {locNote && (
            <p data-testid="location-note" className="rounded-lg bg-amber-50 px-2 py-1 text-[11.5px] font-semibold text-amber-900 ring-1 ring-amber-200">
              {locNote}
            </p>
          )}
          {locked && <p className="truncate text-[11px] text-emerald-800">Location locked · {lockedPlace(state)}</p>}
          <div className="flex justify-center gap-3 text-[11px] text-slate-500">
            <button type="button" data-testid="demo-photo" disabled={photoRoom === 0} onClick={() => void bystander.handlePhoto(null)} className="underline decoration-dotted disabled:opacity-40">
              Sample photo
            </button>
            <button type="button" data-testid="demo-video" onClick={() => void bystander.handleVideo(null)} className="underline decoration-dotted">
              Sample clip
            </button>
          </div>
          <input
            ref={photoRef}
            type="file"
            accept="image/*"
            capture="environment"
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              if (files.length) void sendPhotos(files);
            }}
          />
          <input
            ref={videoRef}
            type="file"
            accept="video/*"
            capture="environment"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              e.target.value = '';
              if (file) void bystander.handleVideo(file);
            }}
          />
          <div data-testid="fallback-chips" role="group" aria-label="1-tap emergency" className="grid grid-cols-3 gap-1.5">
            {CHIPS.map((c) => (
              <button key={c.id} type="button" data-chip={c.id} onClick={() => bystander.chip(c.id)} className={cn('rounded-xl px-1 py-1.5 text-[11.5px] font-bold leading-tight shadow-sm active:scale-95', c.tone)}>
                {c.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
