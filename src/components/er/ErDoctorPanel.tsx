import { useEffect, useRef, useState } from 'react';
import { DEMO_DATA_LABEL, hospitalById, type Hospital } from '../../data/hospitals';
import { useEngines, useMicState } from '../../hooks/useEngines';
import { erClosingPrompt, erRecommendation, extraMinutes } from '../../logic/erBrief';
import { useNow } from '../../hooks/useNow';
import { HandsFreePill } from '../HandsFreePill';
import { SttLangToggle } from '../SttLangToggle';
import { buildReferralReport } from '../../report/referralReport';
import { capabilityGaps, cprStartedAt, destinationOf, rankDiversions, requiredSpecialties } from '../../logic/referral';
import { useStore } from '../../state/store';
import { FLAG_META } from '../../types';
import { cn } from '../../utils/misc';
import { formatTime } from '../../utils/time';
import { Card } from '../ui/Card';
import { InfoTip } from '../ui/InfoTip';
import { homeHospital, referredAway } from '../../logic/erHome';
import { ReferralEmailDrawer } from './ReferralEmailDrawer';

function SpecialtyChips({ hospital, needed }: { hospital: Hospital; needed: string[] }) {
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {hospital.specialties.map((sp) => (
        <span
          key={sp}
          className={cn(
            'rounded px-1.5 py-px text-[10.5px] font-semibold ring-1',
            needed.includes(sp) ? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : 'bg-slate-50 text-slate-600 ring-slate-200',
          )}
        >
          {sp}
        </span>
      ))}
    </div>
  );
}

/**
 * ER on-duty doctor: incoming clinical summary, capability check against the receiving
 * hospital, Accept (locks the bay) or 1-tap Divert to the nearest capable hospital with
 * a free ICU bed. Every decision lands on the shared incident timeline.
 */
/** Structured referral summary (the same model the evaluation harness grades). */
function ReferralSummary() {
  const { state } = useStore();
  const r = buildReferralReport(state);
  return (
    <div data-testid="referral-report">
      {r.missingSpecialties.length > 0 && (
        <p className="mt-1 text-slate-700">
          <b>Needs:</b> {r.missingSpecialties.join(', ')} (not available at {r.origin.name}: {r.reasons.join('; ')})
        </p>
      )}
      {r.latestVitals && (
        <p className="mt-0.5 text-slate-700">
          <b>Latest vitals:</b> {r.latestVitals}
        </p>
      )}
      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-700">
        {r.briefLines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * ER confirmation after a crew update (or after "look for nearby hospitals"): refer / divert to
 * the better-equipped hospital (+N min on the live route), or keep the patient here (accept).
 * Reads the same model as the spoken closing prompt, so screen and voice never disagree.
 */
function ErConfirmBar() {
  const { state, local, handle } = useStore();
  const now = useNow(5000);
  const prompt = erClosingPrompt(state, now);
  const dest = destinationOf(state);
  const optionId = local.erOptions?.ids.find((id) => id !== dest.id);
  const option = optionId ? hospitalById(optionId) : undefined;
  const to = option ?? (prompt.kind === 'confirm' ? prompt.to : undefined);
  if (!state.started || !to || state.erDecision.acceptedHospitalId === dest.id) return null;
  const extra = extraMinutes(state, to, now);
  const short = (h: Hospital) => h.name.replace(/\s*\(demo\)\s*$/i, '');
  return (
    <div
      className={cn('mb-3 rounded-xl border-2 p-3 shadow-sm', option ? 'border-sky-400 bg-sky-50' : 'border-amber-400 bg-amber-50')}
      data-testid="er-confirm-bar"
      data-target={to.id}
    >
      <p className="text-sm font-bold text-slate-900">
        {option ? 'Nearby better-equipped option — confirm:' : 'EMT update while the ambulance is on its way — confirm the destination:'}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => handle.dispatch({ type: 'DIVERT', to: to.id, reason: capabilityGaps(dest, state.flags).length ? `needs ${capabilityGaps(dest, state.flags).map((g) => g.specialty).join(', ')}` : 'referred by on-duty doctor' })}
          className="rounded-lg bg-amber-500 px-3 py-2 text-sm font-bold text-slate-950 shadow hover:bg-amber-400"
        >
          Refer / Divert to {short(to)} ({extra >= 0 ? `+${extra}` : extra} min)
        </button>
        <button
          type="button"
          onClick={() => handle.dispatch({ type: 'ACCEPT_PATIENT' })}
          className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-bold text-white shadow hover:bg-emerald-500"
        >
          Keep Same Hospital ({short(dest)})
        </button>
      </div>
    </div>
  );
}

/** Hands-free assistant strip: status pill, current recommendation, last heard, and a typed fallback. */
function ErVoiceStrip() {
  const { state } = useStore();
  const { er } = useEngines();
  const mic = useMicState(er);
  const [draft, setDraft] = useState('');
  const rec = erRecommendation(state);
  return (
    <div className="mb-3 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
      <ErConfirmBar />
      <div className="flex flex-wrap items-center gap-2">
        <HandsFreePill engine={er} role="ER" />
        <SttLangToggle screen="er" />
        <button
          type="button"
          onClick={() => er.brief({ force: true })}
          className="rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 ring-1 ring-slate-300 hover:bg-slate-100"
        >
          Brief me
        </button>
      </div>
      <p data-testid="er-recommendation" className={cn('mt-2 text-sm font-semibold', rec.action === 'divert' ? 'text-red-700' : 'text-slate-800')}>
        {rec.text}
      </p>
      <p className="mt-0.5 text-xs text-slate-500">
        Say <b>“accept”</b> / <b>“keep same”</b>, <b>“divert”</b> (or “refer to Electronic City”), <b>“look for nearby hospitals”</b> / “not ready”, ask “why divert?” or “what’s the ETA?”, or update ABCDE. Say <b>“stop”</b> to pause.
      </p>
      {mic.lastHeard && (
        <p className="mt-1 truncate text-xs text-slate-600">
          Heard: <span className="italic">“{mic.lastHeard}”</span>
        </p>
      )}
      <form
        className="mt-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!draft.trim()) return;
          er.handleUtterance(draft, 1);
          setDraft('');
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-label="Type to the ER assistant"
          placeholder="Type to the assistant: accept, divert, why divert?…"
          className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-100"
        />
        <button type="submit" className="rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-slate-700">
          Send
        </button>
      </form>
    </div>
  );
}

export function ErDoctorPanel() {
  const { state, handle } = useStore();
  const [emailOpen, setEmailOpen] = useState(false);
  // A new referral (tap or voice) opens the email preview once.
  const seenReferral = useRef<number | null>(state.referral?.at ?? null);
  useEffect(() => {
    const at = state.referral?.at ?? null;
    if (at !== null && at !== seenReferral.current) setEmailOpen(true);
    seenReferral.current = at;
  }, [state.referral?.at]);
  if (!state.started) return null;

  const dest = destinationOf(state);
  const needed = requiredSpecialties(state.flags);
  const neededNames = needed.map((n) => n.specialty);
  const gaps = capabilityGaps(dest, state.flags);
  const accepted = state.erDecision.acceptedHospitalId === dest.id;
  const options = rankDiversions(state.flags, dest.id).slice(0, 3);
  const cprAt = cprStartedAt(state);
  const injuries = state.flags.filter((f) => f !== 'not_breathing').map((f) => FLAG_META[f].label);
  const consciousness = state.flags.includes('unconscious') ? 'Unconscious' : state.flags.length ? 'Not reported unconscious' : 'Unknown';
  const breathing = state.breathing === 'yes' ? 'Breathing' : state.breathing === 'no' ? 'NOT breathing' : 'Not confirmed';
  // This screen is the pre-alerted hospital: after a diversion it REFERS (never accepts for another hospital).
  const home = homeHospital(state);
  const away = referredAway(state);
  const referral = state.referral && state.referral.to === dest.id ? state.referral : null;

  return (
    <Card title="On-duty doctor · receiving & referral" right={<span className="text-[10px] font-medium uppercase tracking-wide text-slate-400">{DEMO_DATA_LABEL}</span>}>
      <ErVoiceStrip />
      {/* Incoming ambulance clinical summary */}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-[11px] font-semibold uppercase text-slate-400">Suspected injury</dt>
          <dd className="font-medium">{injuries.join(', ') || '—'}</dd>
        </div>
        <div>
          <dt className="text-[11px] font-semibold uppercase text-slate-400">Consciousness / breathing</dt>
          <dd className={cn('font-medium', state.breathing === 'no' && 'text-red-700')}>
            {consciousness} · {breathing}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] font-semibold uppercase text-slate-400">CPR started</dt>
          <dd className="font-mono font-medium">{cprAt ? formatTime(cprAt) : '—'}</dd>
        </div>
        <div>
          <dt className="text-[11px] font-semibold uppercase text-slate-400">Handoff</dt>
          <dd className="font-medium">
            {state.arrivedAt ? `At ER ${formatTime(state.arrivedAt)}` : state.handoffAt ? `Crew took over ${formatTime(state.handoffAt)}` : 'Bystander on scene'}
          </dd>
        </div>
      </dl>

      {/* Receiving hospital */}
      <div className={cn('mt-3 rounded-xl p-3 ring-1', gaps.length ? 'bg-red-50 ring-red-200' : 'bg-slate-50 ring-slate-200')}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{away ? `Referral · from ${home.name}` : 'Receiving hospital · this ER'}</div>
            <div className="font-semibold">{dest.name}</div>
            <div className="text-xs text-slate-500">
              {dest.distanceKm} km · {dest.etaMins} min from accident site · ICU beds {dest.icuBedsAvailable} · {dest.onDutyDoctor}
            </div>
            <SpecialtyChips hospital={dest} needed={neededNames} />
          </div>
          {away ? (
            <div className="flex flex-col items-end gap-1.5">
              <button
                type="button"
                data-testid="refer-patient"
                disabled={Boolean(referral)}
                onClick={() => handle.dispatch({ type: 'REFER_PATIENT', to: dest.id })}
                className="rounded-full bg-sky-600 px-4 py-2 text-sm font-bold text-white shadow hover:bg-sky-500 disabled:bg-sky-100 disabled:text-sky-900"
              >
                {referral ? `✓ Referred to ${dest.name} · ${formatTime(referral.at)}` : 'Refer Patient'}
              </button>
              {referral && (
                <button type="button" onClick={() => setEmailOpen(true)} className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-sky-800 ring-1 ring-sky-300 hover:bg-sky-50">
                  {referral.email ? `✉ Email ${referral.email.mode === 'sent' ? 'sent' : 'logged'} ${formatTime(referral.email.at)}` : '✉ Send Referral Email'}
                </button>
              )}
            </div>
          ) : (
            <button
              type="button"
              data-testid="accept-patient"
              disabled={accepted}
              onClick={() => handle.dispatch({ type: 'ACCEPT_PATIENT' })}
              className="rounded-full bg-emerald-600 px-4 py-2 text-sm font-bold text-white shadow hover:bg-emerald-500 disabled:bg-emerald-100 disabled:text-emerald-800"
            >
              {accepted ? `✓ Accepted · bay locked ${formatTime(state.erDecision.acceptedAt!)}` : 'Accept Patient'}
            </button>
          )}
        </div>
        {gaps.length > 0 && (
          <p className="mt-2 flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-sm font-bold text-white">
            ⚠ Capability gap: no {gaps.map((g) => g.specialty).join(', ')} here ({gaps.map((g) => g.because).join('; ')})
            <InfoTip label="capability gap">
              This hospital lacks a specialty the patient needs. Refer to the hospital that has it, or keep the patient here if they are too unstable to travel.
            </InfoTip>
          </p>
        )}
        {away && (
          <div className="mt-2 rounded-lg bg-white p-2 text-xs ring-1 ring-sky-200">
            <div className="font-bold text-sky-800">
              Referral note to {dest.name}
              {referral ? ` · referred ${formatTime(referral.at)}` : ' · not referred yet'}
            </div>
            <ReferralSummary />
            {state.stepsGiven.length > 0 && (
              <div className="mt-1 text-slate-600">
                <b>CPR / first-aid timeline:</b>{' '}
                {state.stepsGiven.map((g) => `${formatTime(g.ts)} ${g.id}`).join(' → ')}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Refer / divert */}
      {needed.length > 0 && (
        <div className="mt-3">
          <div className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-500">
            Refer / divert · needs {neededNames.join(', ')}
          </div>
          <ul className="space-y-1.5">
            {options.map(({ hospital, missing, capable }) => (
              <li key={hospital.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white p-2 ring-1 ring-slate-200">
                <div className="min-w-0">
                  <div className="text-sm font-semibold">
                    {hospital.name}
                    {capable ? (
                      <span className="ml-2 rounded bg-emerald-50 px-1.5 py-px text-[10px] font-bold text-emerald-700">CAPABLE</span>
                    ) : (
                      <span className="ml-2 rounded bg-amber-50 px-1.5 py-px text-[10px] font-bold text-amber-700">
                        {hospital.icuBedsAvailable === 0 ? 'ICU FULL' : `NO ${missing.map((m) => m.specialty).join(', ')}`}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-500">
                    {hospital.distanceKm} km · {hospital.etaMins} min from site · ICU {hospital.icuBedsAvailable} · {hospital.onDutyDoctor}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    handle.dispatch({
                      type: 'DIVERT',
                      to: hospital.id,
                      reason: gaps.length ? `needs ${gaps.map((g) => g.specialty).join(', ')}` : 'referred by on-duty doctor',
                    })
                  }
                  className={cn(
                    'rounded-full px-3 py-1.5 text-xs font-bold text-white shadow',
                    capable ? 'bg-sky-600 hover:bg-sky-500' : 'bg-slate-400 hover:bg-slate-500',
                  )}
                >
                  1-Tap Divert
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {emailOpen && referral && <ReferralEmailDrawer onClose={() => setEmailOpen(false)} />}
      {state.erDecision.diversions.length > 0 && (
        <ol className="mt-3 space-y-0.5 border-t border-slate-100 pt-2 text-xs text-slate-600">
          {state.erDecision.diversions.map((d) => (
            <li key={`${d.at}-${d.to}`}>
              {formatTime(d.at)} · diverted {hospitalById(d.from)?.name ?? d.from} → <b>{hospitalById(d.to)?.name ?? d.to}</b> ({d.reason})
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
