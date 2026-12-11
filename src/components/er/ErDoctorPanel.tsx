import { useEffect, useRef, useState } from 'react';
import { DEMO_DATA_LABEL, hospitalById, type Hospital } from '../../data/hospitals';
import { useEngines, useMicState } from '../../hooks/useEngines';
import { erRecommendation, extraMinutes } from '../../logic/erBrief';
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
import { homeHospital, hospitalBadge, referredAway } from '../../logic/erHome';
import { recommendedDiversion } from '../../logic/clinicalQa';
import { gcsOf } from '../../logic/gcs';
import { ReferralEmailDrawer } from './ReferralEmailDrawer';
import { SendToHubButton } from './SendToHubButton';
import { HeardLine } from '../voice/HeardLine';
import { NoisyVenueToggle } from '../voice/NoisyVenueToggle';

/** "Govt · This Hospital" / "Private · Level-1 Trauma · Referral Hospital". */
export function HospitalBadge({ hospital, home }: { hospital: Hospital; home: Hospital }) {
  const b = hospitalBadge(hospital, home);
  return (
    <span
      data-testid="hospital-badge"
      data-home={b.isHome}
      className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wide', b.isHome ? 'bg-emerald-100 text-emerald-800' : 'bg-sky-100 text-sky-800')}
    >
      {b.owner} · {b.role}
    </span>
  );
}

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

/** Hands-free assistant strip: status pill, current recommendation, last heard, and a typed fallback. */
function ErVoiceStrip() {
  const { state } = useStore();
  const { er } = useEngines();
  const mic = useMicState(er);
  const [draft, setDraft] = useState('');
  const rec = erRecommendation(state);
  return (
    <div className="mb-3 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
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
        Say <b>“accept”</b>, <b>“refer to Electronic City”</b>, <b>“send report to Doctor’s Hub”</b>, ask <b>“what is missing here?”</b> or “what’s the ETA?”. Say <b>“stop”</b> to pause.
      </p>
<HeardLine mic={mic} />
        <div className="mt-1.5"><NoisyVenueToggle /></div>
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
          placeholder="Type to the assistant: accept, refer, what is missing?…"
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
  const { state, local, handle } = useStore();
  const now = useNow(5000);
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
  // Consciousness follows the GCS (a live test showed "Not reported unconscious" beside GCS 5).
  const gcs = gcsOf(state.vitals);
  const consciousness =
    gcs !== null ? (gcs <= 8 ? `Unresponsive (GCS ${gcs})` : gcs <= 12 ? `Drowsy (GCS ${gcs})` : `Alert (GCS ${gcs})`) : state.flags.includes('unconscious') ? 'Unconscious' : 'Not assessed';
  // The newest finding wins: an EMT / re-arrest "not breathing" clears "breathing back after CPR"
  // (a live test showed "Breathing" beside the red "not breathing — CPR started" banner).
  const apnoea = state.flags.includes('not_breathing') && !state.flags.includes('breathing_restored');
  const inadequate = /inadequate/i.test(state.abcdeNotes.B ?? '');
  const breathing = apnoea || (state.breathing === 'no' && !state.flags.includes('breathing_restored'))
    ? 'NOT breathing'
    : state.breathing === 'yes' || state.flags.includes('breathing_restored')
      ? inadequate ? 'Breathing — inadequate (BVM)' : 'Breathing'
      : 'Not confirmed';
  // This screen is the pre-alerted hospital: after a diversion it REFERS (never accepts for another hospital).
  const home = homeHospital(state);
  const away = referredAway(state);
  const referral = state.referral && state.referral.to === dest.id ? state.referral : null;
  // The one referral target: an option the doctor asked for, else the recommended capable hospital.
  const optionId = local.erOptions?.ids.find((id) => id !== dest.id);
  const referTo = away ? null : ((optionId ? hospitalById(optionId) : undefined) ?? recommendedDiversion(state) ?? null);
  const referMins = referTo ? extraMinutes(state, referTo, now) : 0;
  const referNow = (to: Hospital) => {
    handle.dispatch({ type: 'DIVERT', to: to.id, reason: gaps.length ? `needs ${gaps.map((g) => g.specialty).join(', ')}` : 'referred by on-duty doctor' });
    handle.dispatch({ type: 'REFER_PATIENT', to: to.id });
  };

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
          <dd className={cn('font-medium', (breathing === 'NOT breathing' || inadequate) && 'text-red-700')}>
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
            {state.arrivedAt ? `Crew at scene ${formatTime(state.arrivedAt)}` : state.handoffAt ? `Crew took over ${formatTime(state.handoffAt)}` : 'Bystander on scene'}
          </dd>
        </div>
      </dl>

      {/* Receiving hospital */}
      <div className={cn('mt-3 rounded-xl p-3 ring-1', gaps.length ? 'bg-red-50 ring-red-200' : 'bg-slate-50 ring-slate-200')}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{away ? `Referral · from ${home.name}` : 'Receiving hospital · this ER'}</div>
            <div className="flex flex-wrap items-center gap-2 font-semibold">
              {dest.name} <HospitalBadge hospital={dest} home={home} />
            </div>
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
                {referral ? `✓ Referred to ${dest.name} · ${formatTime(referral.at)}` : `Refer to ${dest.name}`}
              </button>
              {referral && (
                <button type="button" onClick={() => setEmailOpen(true)} className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-sky-800 ring-1 ring-sky-300 hover:bg-sky-50">
                  {referral.email ? `✉ Email ${referral.email.mode === 'sent' ? 'sent' : 'logged'} ${formatTime(referral.email.at)}` : '✉ Send Referral Email'}
                </button>
              )}
            </div>
          ) : null}
        </div>
        {/* Primary actions: THIS hospital = Accept; any other hospital = Refer (never Accept on its behalf). */}
        {!away && (
          <div className="mt-2 flex flex-wrap gap-2" data-testid="er-primary-actions">
            <button
              type="button"
              data-testid="accept-patient"
              disabled={accepted}
              onClick={() => handle.dispatch({ type: 'ACCEPT_PATIENT' })}
              className="rounded-full bg-emerald-600 px-4 py-2 text-sm font-bold text-white shadow hover:bg-emerald-500 disabled:bg-emerald-100 disabled:text-emerald-800"
            >
              {accepted ? `✓ Accepted here · ${formatTime(state.erDecision.acceptedAt!)}` : `Accept Patient · ${home.name}`}
            </button>
            {referTo && !accepted && (
              <button
                type="button"
                data-testid="refer-to"
                data-target={referTo.id}
                onClick={() => referNow(referTo)}
                className="rounded-full bg-sky-600 px-4 py-2 text-sm font-bold text-white shadow hover:bg-sky-500"
              >
                Refer to {referTo.name} ({referMins >= 0 ? `+${referMins}` : referMins} min)
              </button>
            )}
          </div>
        )}
        <div className="mt-2">
          <SendToHubButton />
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
      {needed.length > 0 && !away && (
        <details className="mt-3">
          <summary className="cursor-pointer text-[11px] font-bold uppercase tracking-wide text-slate-500">
            Other referral hospitals · needs {neededNames.join(', ')}
          </summary>
          <ul className="space-y-1.5">
            {options.map(({ hospital, missing, capable }) => (
              <li key={hospital.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white p-2 ring-1 ring-slate-200">
                <div className="min-w-0">
                  <div className="text-sm font-semibold">
                    {hospital.name} <HospitalBadge hospital={hospital} home={home} />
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
                  onClick={() => referNow(hospital)}
                  className={cn(
                    'rounded-full px-3 py-1.5 text-xs font-bold text-white shadow',
                    capable ? 'bg-sky-600 hover:bg-sky-500' : 'bg-slate-400 hover:bg-slate-500',
                  )}
                >
                  Refer
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {emailOpen && referral && <ReferralEmailDrawer onClose={() => setEmailOpen(false)} />}
      {state.erDecision.diversions.length > 0 && (
        <ol className="mt-3 space-y-0.5 border-t border-slate-100 pt-2 text-xs text-slate-600">
          {state.erDecision.diversions.map((d) => (
            <li key={`${d.at}-${d.to}`}>
              {formatTime(d.at)} · referred {hospitalById(d.from)?.name ?? d.from} → <b>{hospitalById(d.to)?.name ?? d.to}</b> ({d.reason})
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
