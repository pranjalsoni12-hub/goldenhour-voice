import { useEffect, useRef, useState } from 'react';
import { HUB_NAME, QUICK_ORDERS, specialistById, specialistLabel, SPECIALISTS, type SpecialistStatus } from '../../data/specialists';
import { useEngines, useMicState } from '../../hooks/useEngines';
import { useStore } from '../../state/store';
import type { HubMessage } from '../../types';
import { cn } from '../../utils/misc';
import { formatTime } from '../../utils/time';
import { SttLangToggle } from '../SttLangToggle';
import { MicIcon } from '../ui/Icons';

const STATUS_TONE: Record<SpecialistStatus, string> = {
  Available: 'bg-emerald-100 text-emerald-800',
  'In OT': 'bg-amber-100 text-amber-800',
  'On Call': 'bg-sky-100 text-sky-800',
};

/**
 * Doctor's Hub: the trauma specialists' WhatsApp group with the 4th agent. The ER's case card and
 * the agent's brief arrive here; a specialist answers by voice note (tap the mic), text or a
 * quick protocol chip, and the orders go live to the EMT and the ER.
 */
export function HubView() {
  const { state, local, handle } = useStore();
  const { hub } = useEngines();
  const mic = useMicState(hub);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const me = specialistById(local.hubSpecialist) ?? SPECIALISTS[0];
  const online = SPECIALISTS.length;

  // Seen on screen -> the unread badge clears.
  useEffect(() => {
    handle.setLocal({ hubSeenAt: Date.now() });
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.hubMessages.length, handle]);

  const send = (text: string, kind: 'text' | 'voice' = 'text', specialistId = me.id) => {
    if (!text.trim()) return;
    void hub.specialistNote(text.trim(), kind, specialistId);
  };

  return (
    <div className="mx-auto flex h-full max-w-3xl flex-col p-0 sm:p-4">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#efeae2] shadow-md sm:rounded-2xl" data-testid="hub-view">
        {/* Group header */}
        <header className="bg-[#075e54] px-3 py-2 text-white">
          <button type="button" onClick={() => setRosterOpen((o) => !o)} className="flex w-full items-center gap-3 text-left" aria-expanded={rosterOpen}>
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/15 text-lg font-black">🩺</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold">{HUB_NAME}</span>
              <span className="block truncate text-xs text-emerald-100">
                {online} Specialists Online · {SPECIALISTS.map((s) => s.name.split(' ').slice(-1)[0]).join(', ')}
              </span>
            </span>
            <span className="text-xs text-emerald-100">{rosterOpen ? 'Hide' : 'Roster'} ▾</span>
          </button>
          {rosterOpen && (
            <ul data-testid="hub-roster" className="mt-2 grid gap-1 rounded-xl bg-white/10 p-2 sm:grid-cols-2">
              {SPECIALISTS.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-2 rounded-lg bg-white/90 px-2 py-1 text-slate-900">
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold">{s.name}</span>
                    <span className="block text-[11px] text-slate-500">{s.specialty}</span>
                  </span>
                  <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-bold', STATUS_TONE[s.status])}>{s.status}</span>
                </li>
              ))}
            </ul>
          )}
        </header>

        {/* Thread */}
        <div ref={scrollRef} className="wa-pattern min-h-0 flex-1 space-y-1.5 overflow-y-auto px-2.5 py-3" data-testid="hub-thread">
          <div className="mx-auto w-fit rounded-md bg-white/90 px-2.5 py-0.5 text-[11px] font-medium text-slate-500 shadow-sm">TODAY</div>
          {!state.hubReport && (
            <div className="mx-auto max-w-[90%] rounded-md bg-amber-50 px-3 py-2 text-center text-[12.5px] text-amber-900 shadow-sm">
              Waiting for the ER — on <b>ER Trauma Bay</b>, tap <b>Send Report to Doctor's Hub</b> (or say it).
            </div>
          )}
          {state.hubMessages.map((m) => (
            <HubBubble key={m.id} m={m} mine={m.from === 'specialist' && m.specialistId === me.id} />
          ))}
        </div>

        {/* Composer */}
        <div className="border-t border-black/5 bg-[#f0f2f5] p-2">
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
            <label className="flex items-center gap-1 rounded-full bg-white px-2 py-1 text-[12px] font-semibold text-slate-700 ring-1 ring-slate-200">
              Replying as
              <select
                data-testid="hub-specialist"
                value={me.id}
                onChange={(e) => handle.setLocal({ hubSpecialist: e.target.value })}
                className="max-w-[13rem] bg-transparent font-bold text-[#075e54] outline-none"
              >
                {SPECIALISTS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {specialistLabel(s)}
                  </option>
                ))}
              </select>
            </label>
            <SttLangToggle screen="hub" />
          </div>
          <div className="mb-1.5 flex flex-wrap gap-1.5" aria-label="Quick specialist orders">
            {QUICK_ORDERS.map((q) => (
              <button
                key={q.id}
                type="button"
                data-testid="quick-order"
                disabled={!state.started}
                onClick={() => {
                  handle.setLocal({ hubSpecialist: q.specialistId });
                  send(q.text, 'text', q.specialistId);
                }}
                className="rounded-full bg-white px-2.5 py-1 text-[12px] font-semibold text-violet-800 ring-1 ring-violet-200 hover:bg-violet-50 disabled:opacity-40"
              >
                ⚡ {q.label}
              </button>
            ))}
          </div>
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              send(draft);
              setDraft('');
            }}
          >
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              disabled={!state.started}
              aria-label="Message the Doctor's Hub"
              placeholder={mic.on ? 'Listening… speak your order' : state.started ? 'Type an order, or tap the mic for a voice note' : 'No active case'}
              className="min-w-0 flex-1 rounded-full border-0 bg-white px-4 py-2.5 text-sm shadow-sm outline-none ring-1 ring-slate-200 focus:ring-[#075e54]"
            />
            <button
              type="button"
              data-testid="hub-mic"
              disabled={!state.started || !mic.supported}
              aria-pressed={mic.on}
              aria-label={mic.on ? 'Stop the voice note' : 'Record a voice note'}
              onClick={() => hub.toggleMic()}
              className={cn('grid h-11 w-11 shrink-0 place-items-center rounded-full text-white shadow disabled:opacity-40', mic.on ? 'animate-pulse bg-red-600' : 'bg-[#00a884]')}
            >
              <MicIcon className="h-5 w-5" />
            </button>
          </form>
          {mic.lastHeard && <p className="mt-1 truncate px-2 text-[11px] text-slate-500">Heard: “{mic.lastHeard}”</p>}
        </div>
      </div>
    </div>
  );
}

function HubBubble({ m, mine }: { m: HubMessage; mine: boolean }) {
  const { state } = useStore();
  if (m.kind === 'report' && state.hubReport) {
    const r = state.hubReport;
    return (
      <div className="mr-auto w-[min(92%,26rem)] rounded-lg rounded-tl-none bg-white p-2 shadow-sm" data-testid="hub-report-card">
        <p className="text-[11.5px] font-bold text-red-700">ER Trauma Bay · case report</p>
        <div className="mt-1 flex items-center gap-2">
          <span className={cn('rounded px-2 py-0.5 text-xs font-black text-white', r.triage === 'RED' ? 'bg-red-600' : r.triage === 'YELLOW' ? 'bg-amber-500' : 'bg-emerald-600')}>{r.triage}</span>
          <span className="font-mono text-xs text-slate-600">{r.caseId}</span>
          <span className="ml-auto text-xs font-semibold text-slate-700">{r.etaMins !== null ? `ETA ${r.etaMins} min` : ''}</span>
        </div>
        <dl className="mt-1.5 grid grid-cols-[5.5rem_1fr] gap-x-2 gap-y-0.5 text-[12.5px]">
          <dt className="text-slate-400">Findings</dt>
          <dd>{r.flags.join(', ') || '—'}</dd>
          <dt className="text-slate-400">Vitals</dt>
          <dd>{r.vitals || 'Not confirmed yet'}</dd>
          <dt className="text-slate-400">GCS</dt>
          <dd>{r.gcs ?? '—'}</dd>
          <dt className="text-slate-400">Gear applied</dt>
          <dd>{r.gearApplied.join(', ') || '—'}</dd>
          <dt className="text-slate-400">Photos</dt>
          <dd>{r.photos}</dd>
          <dt className="text-slate-400">Readiness</dt>
          <dd className={r.readinessGaps.length ? 'text-red-700' : ''}>{r.readinessGaps.join('; ') || 'No gaps'}</dd>
          <dt className="text-slate-400">Going to</dt>
          <dd>{r.destination}</dd>
        </dl>
        <span className="float-right text-[10px] text-slate-500">{formatTime(m.at)}</span>
        <span className="block h-3" />
      </div>
    );
  }
  const agent = m.from === 'agent';
  const orders = m.kind === 'orders' ? state.specialistOrders.filter((o) => m.orderIds?.includes(o.id)) : [];
  return (
    <div
      data-testid={`hub-msg-${m.from}`}
      className={cn('max-w-[86%] rounded-lg px-2.5 py-1.5 text-[14px] leading-snug text-slate-900 shadow-sm', mine ? 'ml-auto rounded-tr-none bg-[#d9fdd3]' : 'mr-auto rounded-tl-none bg-white')}
    >
      {!mine && <span className={cn('block text-[11.5px] font-bold', agent ? 'text-[#075e54]' : 'text-violet-700')}>{agent ? 'GoldenHour Voice' : m.by}</span>}
      {m.kind === 'voice' && (
        <span className="mb-0.5 flex items-center gap-2 text-[#075e54]">
          <span aria-hidden>▶</span>
          <span className="h-1.5 w-28 rounded-full bg-[#075e54]/30" aria-hidden />
          <span className="text-[11px] text-slate-500">voice note</span>
        </span>
      )}
      <p className={m.kind === 'voice' ? 'text-[13px] italic text-slate-700' : ''}>{m.text}</p>
      {orders.length > 0 && (
        <ul className="mt-1 space-y-0.5 rounded-md bg-violet-50 px-2 py-1 text-[12.5px] text-violet-900">
          {orders.map((o) => (
            <li key={o.id}>
              • {o.text} <span className="text-[10.5px] font-bold uppercase text-violet-500">{o.status === 'started' ? `started ${formatTime(o.startedAt!)}` : o.status === 'acknowledged' ? `EMT ack ${formatTime(o.ackAt!)}` : o.status === 'conflict' ? 'conflict' : 'sent'}</span>
            </li>
          ))}
        </ul>
      )}
      {m.kind === 'orders' && state.doNotGive.length > 0 && <p className="mt-1 text-[12px] font-semibold text-red-700">⛔ {state.doNotGive.map((d) => d.text).join(' · ')}</p>}
      <span className="float-right ml-2 mt-0.5 text-[10px] text-slate-500">{formatTime(m.at)}</span>
      <span className="block h-1" />
    </div>
  );
}
