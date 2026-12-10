import { useEffect, useRef, useState } from 'react';
import { HUB_NAME, QUICK_ORDERS, specialistById, specialistLabel, SPECIALISTS, type SpecialistStatus } from '../../data/specialists';
import { useEngines, useMicState } from '../../hooks/useEngines';
import { useStore } from '../../state/store';
import { buildHubReport } from '../../logic/hub';
import { useNow } from '../../hooks/useNow';
import type { HubMessage, HubReport } from '../../types';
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

  const stage = mic.on ? (mic.stage === 'transcribing' ? 'Transcribing your voice note…' : mic.stage === 'thinking' ? 'Thinking…' : 'Listening… speak your order') : null;

  return (
    // Desktop: the group chat with its composer pinned to the bottom + a "case & live orders"
    // panel; phone: one column, the composer always on screen (never below the fold).
    <div className="mx-auto grid h-full max-w-6xl gap-4 p-0 sm:p-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="flex min-h-0 flex-col overflow-hidden bg-[#efeae2] shadow-md sm:rounded-2xl" data-testid="hub-view">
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
              placeholder={stage ?? (state.started ? 'Type an order, or tap the mic for a voice note' : 'No active case')}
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
          {stage && <p data-testid="hub-mic-stage" className="mt-1 px-2 text-[11px] font-semibold text-violet-700">{stage}</p>}
          {mic.lastHeard && <p className="mt-1 truncate px-2 text-[11px] text-slate-500">Heard: “{mic.lastHeard}”</p>}
        </div>
      </div>
      <HubCasePanel />
    </div>
  );
}

/** Desktop side panel: the live case (refreshes by itself) and every order with its EMT status. */
function HubCasePanel() {
  const { state } = useStore();
  const orders = state.specialistOrders.filter((o) => o.status !== 'superseded');
  return (
    <aside className="hidden min-h-0 flex-col gap-3 overflow-y-auto lg:flex" data-testid="hub-case-panel">
      {state.hubReport ? (
        <div className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-slate-200">
          <ReportCard r={state.hubReport} />
        </div>
      ) : (
        <div className="rounded-2xl bg-white p-3 text-sm text-slate-500 shadow-sm ring-1 ring-slate-200">No case report yet — the ER sends it from ER Trauma Bay.</div>
      )}
      <div className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-slate-200">
        <h3 className="text-xs font-bold uppercase tracking-wide text-violet-800">Live orders · EMT & ER</h3>
        {orders.length === 0 && state.doNotGive.length === 0 ? (
          <p className="mt-1 text-sm text-slate-500">None yet. Say or type an order — drug, dose and route.</p>
        ) : (
          <ul className="mt-1.5 space-y-1">
            {orders.map((o) => (
              <li key={o.id} className="rounded-lg bg-violet-50 px-2 py-1 text-[13px] text-violet-950">
                <b>{o.text}</b> <OrderStatus status={o.status} ackAt={o.ackAt} startedAt={o.startedAt} />
                {o.caution && <span className="block text-[11px] font-semibold text-amber-800">⚠ {o.caution}</span>}
              </li>
            ))}
            {state.doNotGive.length > 0 && <li className="rounded-lg bg-red-600 px-2 py-1 text-[12.5px] font-bold text-white">⛔ {state.doNotGive.map((d) => d.text).join(' · ')}</li>}
          </ul>
        )}
      </div>
    </aside>
  );
}

function OrderStatus({ status, ackAt, startedAt }: { status: string; ackAt?: number; startedAt?: number }) {
  const text = status === 'started' ? `started ${formatTime(startedAt!)}` : status === 'acknowledged' ? `EMT ack ${formatTime(ackAt!)}` : status === 'conflict' ? 'conflict — hold' : 'sent';
  return <span className="text-[10.5px] font-bold uppercase text-violet-500">{text}</span>;
}

/**
 * The ER's case card. Sent once, then kept LIVE from the shared case (photos, gear applied,
 * referral destination, vitals) - a stale "Photos 0 · Going to Hosur Road" misled a live test.
 */
function ReportCard({ r }: { r: HubReport }) {
  const { state } = useStore();
  const now = useNow(5000);
  const live = state.started ? buildHubReport(state, now) : r;
  return (
    <>
      <p className="text-[11.5px] font-bold text-red-700">
        ER Trauma Bay · case report <span className="font-medium text-slate-400">· sent {formatTime(r.sentAt)} · live</span>
      </p>
      <div className="mt-1 flex items-center gap-2">
        <span className={cn('rounded px-2 py-0.5 text-xs font-black text-white', live.triage === 'RED' ? 'bg-red-600' : live.triage === 'YELLOW' ? 'bg-amber-500' : 'bg-emerald-600')}>{live.triage}</span>
        <span className="font-mono text-xs text-slate-600">{live.caseId}</span>
        <span className="ml-auto text-xs font-semibold text-slate-700">{live.etaMins !== null ? `ETA ${live.etaMins} min` : ''}</span>
      </div>
      <dl className="mt-1.5 grid grid-cols-[5.5rem_1fr] gap-x-2 gap-y-0.5 text-[12.5px]">
        <dt className="text-slate-400">Findings</dt>
        <dd>{live.flags.join(', ') || '—'}</dd>
        <dt className="text-slate-400">Vitals</dt>
        <dd>{live.vitals || 'Not confirmed yet'}</dd>
        <dt className="text-slate-400">GCS</dt>
        <dd>{live.gcs ?? '—'}</dd>
        <dt className="text-slate-400">Gear applied</dt>
        <dd>{live.gearApplied.join(', ') || '—'}</dd>
        <dt className="text-slate-400">Photos</dt>
        <dd data-testid="hub-photos">{live.photos}</dd>
        <dt className="text-slate-400">Readiness</dt>
        <dd className={live.readinessGaps.length ? 'text-red-700' : ''}>{live.readinessGaps.join('; ') || 'No gaps'}</dd>
        <dt className="text-slate-400">Going to</dt>
        <dd>{live.destination}</dd>
      </dl>
    </>
  );
}

function HubBubble({ m, mine }: { m: HubMessage; mine: boolean }) {
  const { state } = useStore();
  if (m.kind === 'report' && state.hubReport) {
    return (
      <div className="mr-auto w-[min(92%,26rem)] rounded-lg rounded-tl-none bg-white p-2 shadow-sm" data-testid="hub-report-card">
        <ReportCard r={state.hubReport} />
        <span className="float-right text-[10px] text-slate-500">{formatTime(m.at)}</span>
        <span className="block h-3" />
      </div>
    );
  }
  const agent = m.from === 'agent';
  const orders = m.kind === 'orders' ? state.specialistOrders.filter((o) => m.orderIds?.includes(o.id)) : [];
  const noteDont = m.kind === 'orders' && m.noteId ? state.doNotGive.filter((d) => d.noteId === m.noteId) : [];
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
              • {o.text} <OrderStatus status={o.status} ackAt={o.ackAt} startedAt={o.startedAt} />
              {o.caution && <span className="block text-[11px] font-semibold text-amber-800">⚠ {o.caution}</span>}
            </li>
          ))}
        </ul>
      )}
      {m.kind === 'orders' && noteDont.length > 0 && <p className="mt-1 text-[12px] font-semibold text-red-700">⛔ {noteDont.map((d) => d.text).join(' · ')}</p>}
      {m.kind === 'orders' && (orders.length > 0 || noteDont.length > 0) && (
        <p data-testid="hub-synced" className="mt-1 inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white">
          {orders.length > 0 && orders.every((o) => o.status === 'acknowledged' || o.status === 'started') ? `✓ Acknowledged by EMT` : `✓ Synced to EMT & ER · ${formatTime(m.at)}`}
        </p>
      )}
      <span className="float-right ml-2 mt-0.5 text-[10px] text-slate-500">{formatTime(m.at)}</span>
      <span className="block h-1" />
    </div>
  );
}
