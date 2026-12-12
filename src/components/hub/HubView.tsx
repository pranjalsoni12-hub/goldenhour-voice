import { useEffect, useRef, useState } from 'react';
import { CallerBadge, LocationBadge } from '../LocationBadge';
import { liveCase } from '../../logic/hub';
import { VoiceIndicatorList } from '../VoiceIndicators';
import { QUICK_ORDERS, rosterSummary, specialistById, specialistLabel, SPECIALISTS, type SpecialistStatus } from '../../data/specialists';
import { useEngines, useMicState } from '../../hooks/useEngines';
import { useNow } from '../../hooks/useNow';
import { buildHubReport } from '../../logic/hub';
import { useStore } from '../../state/store';
import type { DoNotGive, HubMessage, HubReport, SpecialistOrder } from '../../types';
import { cn } from '../../utils/misc';
import { formatTime } from '../../utils/time';
import { HandsFreePill } from '../HandsFreePill';
import { SttLangToggle } from '../SttLangToggle';
import { HeardLine } from '../voice/HeardLine';
import { PttHoldButton } from '../voice/NoisyVenueToggle';

const STATUS_TONE: Record<SpecialistStatus, string> = {
  Online: 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/40',
  'In OT': 'bg-amber-500/15 text-amber-200 ring-amber-400/40',
  Notified: 'bg-sky-500/15 text-sky-200 ring-sky-400/40',
};

/**
 * Tab 4 - Doctor's Hub: the specialist trauma consult. Hands-free like the EMT and ER screens:
 * the specialist just talks (Listening -> Transcribing -> Thinking -> Speaking, barge-in, pause),
 * orders go live to the EMT and ER, and the right column keeps the live case, every order with
 * its sync / EMT acknowledgement / started time, and the do-not-give list.
 */
export function HubView() {
  const { state, local, handle } = useStore();
  const { hub } = useEngines();
  const mic = useMicState(hub);
  const [draft, setDraft] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const me = specialistById(local.hubSpecialist) ?? SPECIALISTS[0];

  // Seen on screen -> the unread badge clears; the transcript follows the newest line.
  useEffect(() => {
    handle.setLocal({ hubSeenAt: Date.now() });
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.hubMessages.length, handle]);

  const send = (text: string, specialistId = me.id) => {
    if (!text.trim()) return;
    void hub.specialistNote(text.trim(), 'text', specialistId);
  };
  const stage = mic.stage === 'transcribing' ? 'Transcribing…' : mic.stage === 'thinking' ? 'Thinking…' : null;

  return (
    <div className="mx-auto max-w-7xl space-y-3 p-3 sm:p-4" data-testid="hub-view">
      <header className="rounded-2xl bg-slate-900 px-4 py-3 text-white shadow-md">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-lg font-black leading-tight">Doctor's Hub — Specialist Trauma Consult</h1>
            <p className="text-xs text-slate-300">Orders you say go live to the ambulance crew and the ER, with their acknowledgement.</p>
          </div>
          <span data-testid="hub-roster-badge" className="rounded-full bg-emerald-500 px-3 py-1 text-sm font-bold text-emerald-950 shadow">
            {rosterSummary()}
          </span>
        </div>
        <ul data-testid="hub-roster" className="mt-2.5 flex flex-wrap gap-1.5">
          {SPECIALISTS.map((s) => (
            <li key={s.id} className={cn('rounded-full px-2.5 py-1 text-[11.5px] font-semibold ring-1', STATUS_TONE[s.status])}>
              {s.name} <span className="font-normal opacity-80">· {s.specialty} · {s.status}</span>
            </li>
          ))}
        </ul>
      </header>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_24rem]">
        {/* Left: the always-on voice console + live clinical transcript */}
        <section className="flex min-h-[28rem] flex-col overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200 lg:h-[calc(100dvh-15rem)]" data-testid="hub-console">
          <div className="border-b border-slate-100 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <HandsFreePill engine={hub} role="Hub" />
              <label className="flex items-center gap-1 rounded-full bg-slate-50 px-2.5 py-1.5 text-[12px] font-semibold text-slate-700 ring-1 ring-slate-200">
                Speaking as
                <select
                  data-testid="hub-specialist"
                  value={me.id}
                  onChange={(e) => handle.setLocal({ hubSpecialist: e.target.value })}
                  className="max-w-[14rem] bg-transparent font-bold text-violet-800 outline-none"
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
            {stage && (
              <p data-testid="hub-mic-stage" className="mt-1.5 text-[12px] font-semibold text-violet-700">
                {stage}
              </p>
            )}
            <HeardLine mic={mic} />
            {mic.hint && <p className="mt-1 text-xs font-medium text-amber-800">{mic.hint}</p>}
            <div className="mt-1.5">
              <PttHoldButton />
            </div>
          </div>

          <div ref={scrollRef} className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-slate-50 px-3 py-3" data-testid="hub-thread">
            {!state.hubReport && (
              <div className="mx-auto max-w-md rounded-xl bg-amber-50 px-3 py-2 text-center text-[12.5px] text-amber-900 ring-1 ring-amber-200">
                {liveCase(state) ? (
                  <>
                    The live case is synced on the right — ask “brief me” any time. The ER escalates it from <b>ER Trauma Bay</b>.
                  </>
                ) : (
                  <>
                    Waiting for the ER — on <b>ER Trauma Bay</b>, say “send the report to Doctor’s Hub” (or tap it).
                  </>
                )}
              </div>
            )}
            {state.hubMessages.map((m) => (
              <TranscriptLine key={m.id} m={m} />
            ))}
          </div>

          <div className="border-t border-slate-100 p-2.5">
            <div className="mb-1.5 flex flex-wrap gap-1.5" aria-label="Quick specialist orders">
              {QUICK_ORDERS.map((q) => (
                <button
                  key={q.id}
                  type="button"
                  data-testid="quick-order"
                  disabled={!state.started}
                  onClick={() => {
                    handle.setLocal({ hubSpecialist: q.specialistId });
                    send(q.text, q.specialistId);
                  }}
                  className="rounded-full bg-violet-50 px-2.5 py-1 text-[12px] font-semibold text-violet-800 ring-1 ring-violet-200 hover:bg-violet-100 disabled:opacity-40"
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
                aria-label="Type an order for the Doctor's Hub"
                placeholder={state.started ? 'Optional: type an order (voice is always on)' : 'No active case'}
                className="min-w-0 flex-1 rounded-full border-0 bg-slate-50 px-4 py-2.5 text-sm outline-none ring-1 ring-slate-200 focus:ring-violet-400"
              />
              <button type="submit" disabled={!state.started || !draft.trim()} className="rounded-full bg-violet-600 px-4 py-2.5 text-sm font-bold text-white shadow disabled:opacity-40">
                Send
              </button>
            </form>
          </div>
        </section>

        {/* Right: sticky live case + orders + do-not-give */}
        <aside className="flex flex-col gap-3 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-15rem)] lg:self-start lg:overflow-y-auto" data-testid="hub-case-panel">
          <div className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-slate-200">
            {/* The live case is here the moment anything is reported - never a blank "No case report
                yet" mid-emergency. Badged by whether the ER has escalated it. */}
            {state.hubReport ? (
              <ReportCard r={state.hubReport} />
            ) : liveCase(state) ? (
              <ReportCard r={{ ...buildHubReport(state), sentAt: state.crashTime ?? Date.now() }} preEscalation />
            ) : (
              <p className="text-sm text-slate-500" data-testid="hub-no-case">
                No active emergency case yet — waiting for the ER.
              </p>
            )}
          </div>
          <ActiveOrders />
        </aside>
      </div>
    </div>
  );
}

/** Live order status as the Hub and the ER show it. */
export function orderStatusLabel(o: Pick<SpecialistOrder, 'status' | 'ackAt' | 'startedAt'>): string {
  if (o.status === 'started') return `Started · ${formatTime(o.startedAt!)}`;
  if (o.status === 'acknowledged') return `✓ Acknowledged by EMT · ${formatTime(o.ackAt!)}`;
  if (o.status === 'conflict') return 'Conflict — hold';
  return 'Awaiting EMT acknowledgement';
}

function ActiveOrders() {
  const { state } = useStore();
  const orders = state.specialistOrders.filter((o) => o.status !== 'superseded');
  return (
    <>
      <div className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-slate-200" data-testid="hub-active-orders">
        <h3 className="text-xs font-bold uppercase tracking-wide text-violet-800">Active orders · EMT &amp; ER</h3>
        {orders.length === 0 ? (
          <p className="mt-1 text-sm text-slate-500">None yet. Say an order — drug, dose and route, or a position.</p>
        ) : (
          <ul className="mt-1.5 space-y-1.5">
            {orders.map((o) => (
              <li key={o.id} data-testid="hub-order" data-status={o.status} className="rounded-xl bg-violet-50 px-2.5 py-1.5 text-[13px] text-violet-950 ring-1 ring-violet-100">
                <b>{o.text}</b>
                <span className="block text-[11px] text-slate-500">{o.by}</span>
                <span className="mt-0.5 flex flex-wrap gap-1">
                  <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[10.5px] font-bold text-white">✓ Synced to EMT &amp; ER · {formatTime(o.at)}</span>
                  <span
                    data-testid="hub-order-ack"
                    className={cn(
                      'rounded-full px-2 py-0.5 text-[10.5px] font-bold',
                      o.status === 'started' ? 'bg-emerald-100 text-emerald-800' : o.status === 'acknowledged' ? 'bg-sky-100 text-sky-800' : o.status === 'conflict' ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-600',
                    )}
                  >
                    {orderStatusLabel(o)}
                  </span>
                </span>
                {o.caution && <span className="mt-0.5 block text-[11px] font-semibold text-amber-800">⚠ {o.caution}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      {state.doNotGive.length > 0 && <DoNotGiveCard items={state.doNotGive} />}
    </>
  );
}

function DoNotGiveCard({ items }: { items: readonly DoNotGive[] }) {
  return (
    <div className="rounded-2xl bg-red-600 p-3 text-white shadow-sm" data-testid="hub-do-not-give">
      <h3 className="text-xs font-black uppercase tracking-wide text-red-100">⛔ Do not give</h3>
      <ul className="mt-1 space-y-0.5 text-sm font-bold">
        {items.map((d) => (
          <li key={d.id}>
            {d.text.replace(/^NO /, '')}
            <span className="ml-1 text-[11px] font-medium text-red-100">
              · {d.by.split(' · ')[0]} · {d.ackAt ? `✓ Acknowledged by EMT · ${formatTime(d.ackAt)}` : `sent ${formatTime(d.at)}`}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The ER's case card, kept LIVE from the shared case (vitals, GCS, gear, bystander gaps, photos,
 * referral destination) - a stale "Photos 0 · Going to Hosur Road" misled a live test.
 */
function ReportCard({ r, preEscalation = false }: { r: HubReport; preEscalation?: boolean }) {
  const { state } = useStore();
  const now = useNow(5000);
  const live = state.started ? buildHubReport(state, now) : r;
  return (
    <>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] font-bold text-red-700">
        <span>Live case</span>
        <span
          data-testid="hub-case-badge"
          className={cn('rounded-full px-2 py-px text-[10.5px] font-bold', preEscalation ? 'bg-amber-100 text-amber-900' : 'bg-red-600 text-white')}
        >
          {preEscalation ? 'Live Case Sync · Pre-Escalation' : `Escalated by ER · ${formatTime(r.sentAt)}`}
        </span>
        <span className="font-medium text-slate-400">auto-refreshing</span>
      </p>
      <div className="mt-1 flex items-center gap-2">
        <span className={cn('rounded px-2 py-0.5 text-xs font-black text-white', live.triage === 'RED' ? 'bg-red-600' : live.triage === 'YELLOW' ? 'bg-amber-500' : 'bg-emerald-600')}>{live.triage}</span>
        <span className="font-mono text-xs text-slate-600">{live.caseId}</span>
        <span className="ml-auto text-xs font-semibold text-slate-700">{live.etaMins !== null ? `ETA ${live.etaMins} min` : ''}</span>
      </div>
      <dl className="mt-1.5 grid grid-cols-[6.5rem_1fr] gap-x-2 gap-y-0.5 text-[12.5px]">
        <dt className="text-slate-400">Findings</dt>
        <dd>{live.flags.join(', ') || '—'}</dd>
        <dt className="text-slate-400">Vitals</dt>
        <dd>{live.vitals || 'Not confirmed yet'}</dd>
        <dt className="text-slate-400">GCS</dt>
        <dd>{live.gcs ?? '—'}</dd>
        <dt className="text-slate-400">Gear applied</dt>
        <dd>{live.gearApplied.join(', ') || '—'}</dd>
        <dt className="text-slate-400">Bystander gaps</dt>
        <dd data-testid="hub-bystander-gaps" className={live.bystanderGaps?.length ? 'font-semibold text-amber-800' : ''}>
          {live.bystanderGaps?.length ? live.bystanderGaps.map((g) => `⚠ ${g}`).join('; ') : 'None reported'}
        </dd>
        <dt className="text-slate-400">Voice indicators</dt>
        <dd data-testid="hub-voice-indicators">
          {state.voiceIndicators?.length ? <VoiceIndicatorList list={state.voiceIndicators} variant="pills" /> : 'None reported'}
        </dd>
        <dt className="text-slate-400">Location</dt>
        <dd>
          <LocationBadge state={state} />
          <CallerBadge state={state} />
        </dd>
        <dt className="text-slate-400">Photos</dt>
        <dd data-testid="hub-photos">
          {live.photos}
          {live.videos ? ` · ${live.videos} caller video${live.videos === 1 ? '' : 's'}` : ''}
        </dd>
        <dt className="text-slate-400">Readiness</dt>
        <dd className={live.readinessGaps.length ? 'text-red-700' : ''}>{live.readinessGaps.join('; ') || 'No gaps'}</dd>
        <dt className="text-slate-400">Going to</dt>
        <dd>{live.destination}</dd>
      </dl>
    </>
  );
}

/** One line of the live clinical transcript (the ER report, the agent, a specialist). */
function TranscriptLine({ m }: { m: HubMessage }) {
  const { state } = useStore();
  if (m.kind === 'report' && state.hubReport) {
    return (
      <div className="rounded-xl bg-white p-2.5 shadow-sm ring-1 ring-red-100" data-testid="hub-report-card">
        <ReportCard r={state.hubReport} />
      </div>
    );
  }
  const agent = m.from === 'agent';
  const orders = m.kind === 'orders' ? state.specialistOrders.filter((o) => m.orderIds?.includes(o.id)) : [];
  const noteDont = m.kind === 'orders' && m.noteId ? state.doNotGive.filter((d) => d.noteId === m.noteId) : [];
  return (
    <div data-testid={`hub-msg-${m.from}`} className={cn('rounded-xl px-3 py-2 text-[14px] leading-snug shadow-sm', agent ? 'mr-8 bg-white ring-1 ring-slate-200' : 'ml-8 bg-violet-50 ring-1 ring-violet-200')}>
      <span className={cn('block text-[11px] font-bold uppercase tracking-wide', agent ? 'text-emerald-700' : 'text-violet-700')}>
        {agent ? 'GoldenHour Voice' : m.by} <span className="font-medium normal-case text-slate-400">· {formatTime(m.at)}</span>
      </span>
      <p className="text-slate-900">{m.text}</p>
      {orders.length > 0 && (
        <ul className="mt-1 space-y-0.5 rounded-md bg-violet-50 px-2 py-1 text-[12.5px] text-violet-900">
          {orders.map((o) => (
            <li key={o.id}>
              • {o.text} <span className="text-[10.5px] font-bold uppercase text-violet-500">{orderStatusLabel(o)}</span>
              {o.caution && <span className="block text-[11px] font-semibold text-amber-800">⚠ {o.caution}</span>}
            </li>
          ))}
        </ul>
      )}
      {m.kind === 'orders' && noteDont.length > 0 && <p className="mt-1 text-[12px] font-semibold text-red-700">⛔ {noteDont.map((d) => d.text).join(' · ')}</p>}
      {m.kind === 'orders' && (orders.length > 0 || noteDont.length > 0) && (
        <p data-testid="hub-synced" className="mt-1 inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white">
          {orders.length > 0 && orders.every((o) => o.status === 'acknowledged' || o.status === 'started')
            ? `✓ Acknowledged by EMT · ${formatTime(Math.max(...orders.map((o) => o.ackAt ?? o.at)))}`
            : `✓ Synced to EMT & ER · ${formatTime(m.at)}`}
        </p>
      )}
    </div>
  );
}
