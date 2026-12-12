import { callerRecord } from '../logic/media';
import { indicatorLines } from '../logic/traumaIndicators';
import { stepGapText } from '../logic/firstAid';
import { hospitalById } from '../data/hospitals';
import { gcsOf } from '../logic/gcs';
import { destinationOf } from '../logic/referral';
import { scenePhotosLine } from '../logic/scenePhotos';
import { transcriptLabel } from '../logic/transcript';
import { triageForState } from '../logic/triage';
import { FLAG_META, type AbcdeLetter, type SharedState, type TriageLevel, type TrendKey } from '../types';

/**
 * EMT / MLC handover report as structured data - the single source the PDF renders and the
 * evaluation harness grades. Built only from CONFIRMED state: unconfirmed dictation is listed
 * separately and never mixed into the vitals.
 */
export interface HandoverReport {
  caseId: string | null;
  /** Who called 108 (name for the records, or Anonymous - Good Samaritan, Section 134A). */
  caller: string;
  /** Where the unit was sent, and how that was known (spoken landmark / live link pin). */
  location: string;
  /** What the caller sent from the SMS live link ("1 photo, 1 video (0:08) …"). */
  callerMedia: string;
  triage: { level: TriageLevel; reasons: string[] };
  flags: string[];
  confirmedVitals: Array<{ key: string; label: string; value: string }>;
  trends: Array<{ key: TrendKey; label: string; trend: string }>;
  /** Read back but not confirmed - excluded from triage and from confirmedVitals. */
  unconfirmed: string | null;
  gcs: string | null;
  abcdeNotes: Array<{ letter: AbcdeLetter; note: string }>;
  handoff: string;
  erAlert: string;
  destination: string;
  /** "Scene & injury photos attached (N)" when the EMT attached any; null otherwise. */
  photos: string | null;
  /** First-aid steps the bystander could NOT do on the 108 call ("Bleeding pressure not applied — no cloth on scene"). */
  bystanderGaps: string[];
  /** Trauma cues the bystander reported on the 108 call ("Reported: … → Suspected …"). */
  voiceIndicators: string[];
  /** Pre-hospital interventions (gear applied to the patient), oldest first. */
  interventions: Array<{ item: string; at: number }>;
  /** Doctor's Hub orders (superseded ones left out) and do-not-give warnings. */
  specialistOrders: Array<{ text: string; by: string; at: number; status: string; ackAt?: number; startedAt?: number }>;
  doNotGive: Array<{ text: string; by: string; at: number }>;
  transcript: Array<{ speaker: string; label: string; text: string; ts: number }>;
}

const TREND_LABEL: Record<TrendKey, string> = { spo2: 'SpO2', sbp: 'BP', hr: 'HR', rr: 'RR' };

export function buildHandoverReport(s: SharedState): HandoverReport {
  const v = s.vitals;
  const confirmedVitals: HandoverReport['confirmedVitals'] = [];
  if (v.airway) confirmedVitals.push({ key: 'airway', label: 'Airway', value: v.airway });
  if (v.spo2 !== undefined) confirmedVitals.push({ key: 'spo2', label: 'SpO2', value: `${v.spo2}%` });
  if (v.sbp !== undefined) confirmedVitals.push({ key: 'sbp', label: 'Blood pressure', value: `${v.sbp}/${v.dbp ?? '-'} mmHg` });
  if (v.rr !== undefined) confirmedVitals.push({ key: 'rr', label: 'Respiratory rate', value: `${v.rr}/min` });
  if (v.hr !== undefined) confirmedVitals.push({ key: 'hr', label: 'Heart rate', value: `${v.hr}/min` });

  const pending = Object.entries(s.pendingVitals).filter(([, x]) => x !== undefined);
  const total = gcsOf(v);
  const triage = triageForState(s);
  const dest = destinationOf(s);
  const accepted = s.erDecision.acceptedHospitalId === dest.id;

  const rec = callerRecord(s);
  return {
    caseId: s.caseId,
    caller: rec.caller,
    location: rec.location,
    callerMedia: rec.media,
    triage: { level: triage.level, reasons: triage.reasons },
    flags: s.flags.map((f) => FLAG_META[f].label),
    confirmedVitals,
    trends: (Object.entries(s.trends) as Array<[TrendKey, string]>)
      .filter(([k]) => (k === 'sbp' ? v.sbp : v[k]) !== undefined)
      .map(([key, trend]) => ({ key, label: TREND_LABEL[key], trend })),
    interventions: [...(s.gearApplied ?? [])].sort((a, b) => a.at - b.at),
    bystanderGaps: (s.bystanderStepStatus ?? []).filter((g) => g.status === 'unable').map(stepGapText),
    voiceIndicators: indicatorLines(s.voiceIndicators),
    specialistOrders: (s.specialistOrders ?? []).filter((o) => o.status !== 'superseded').map((o) => ({ text: o.text, by: o.by, at: o.at, status: o.status, ackAt: o.ackAt, startedAt: o.startedAt })),
    doNotGive: (s.doNotGive ?? []).map((d) => ({ text: d.text, by: d.by, at: d.at })),
    unconfirmed: pending.length ? pending.map(([k, x]) => `${k} ${x}`).join(', ') : null,
    gcs: total !== null ? `E${v.gcsE} V${v.gcsV} M${v.gcsM} = ${total}/15` : null,
    abcdeNotes: (['A', 'B', 'C', 'D', 'E'] as const).filter((l) => s.abcdeNotes[l]).map((letter) => ({ letter, note: s.abcdeNotes[letter]! })),
    handoff: s.handoffAt
      ? `Handed over to the ambulance crew (${s.handoffBy === 'emt' ? 'confirmed by EMT' : 'reported by bystander'})`
      : 'Bystander still on scene',
    erAlert: s.erAlert ? `Sent (${s.erAlert.mode})` : 'Not sent',
    destination: `${dest.name}${accepted ? ' - accepted, bay locked' : ''}${
      s.erDecision.diversions.length
        ? ` (diverted from ${s.erDecision.diversions.map((d) => hospitalById(d.from)?.name ?? d.from).join(', ')})`
        : ''
    }`,
    photos: scenePhotosLine(s.scenePhotos.length),
    transcript: s.transcript.map((t) => ({ speaker: t.speaker, label: transcriptLabel(t.speaker), text: t.text, ts: t.ts })),
  };
}
