import { callerRecord, callerVideos } from '../logic/media';
import { indicatorLines } from '../logic/traumaIndicators';
import { hospitalById } from '../data/hospitals';
import { vitalsSummary } from '../logic/clinicalQa';
import { homeHospital, hospitalBadge } from '../logic/erHome';
import { casePhotoCount } from '../logic/hub';
import { gcsOf } from '../logic/gcs';
import { destinationOf } from '../logic/referral';
import { etaMinutes, liveAmbulance } from '../logic/telemetry';
import { triageForState } from '../logic/triage';
import { FLAG_META, type SharedState } from '../types';
import { formatDateTime, formatTime } from '../utils/time';

/**
 * Structured Hospital Referral Email from the referring ER to the receiving hospital's ER desk.
 * Built from confirmed shared state only (no AI): the same facts the MLC report carries.
 */
export interface ReferralEmail {
  /** Receiving hospital ER desk (display name). */
  recipient: string;
  subject: string;
  /** Plain text body (also used for Copy and Open in Mail). */
  text: string;
  fields: Array<{ label: string; value: string }>;
}

export function buildReferralEmail(s: SharedState, now = Date.now(), note?: string): ReferralEmail {
  const to = hospitalById(s.referral?.to) ?? destinationOf(s);
  const from = homeHospital(s);
  const triage = triageForState(s);
  const amb = liveAmbulance(s, now);
  const eta = amb ? `${etaMinutes(amb.toHospital.etaSeconds)} min (live 108 GPS)` : `${to.etaMins} min (estimate)`;
  const gcs = gcsOf(s.vitals);
  const v = s.vitals;
  const gcsText = gcs === null ? 'Not recorded' : v.gcsE !== undefined && v.gcsV !== undefined && v.gcsM !== undefined ? `${gcs}/15 (E${v.gcsE} V${v.gcsV} M${v.gcsM})` : `${gcs}/15 (reported total)`;
  const applied = [...s.gearApplied].sort((a, b) => a.at - b.at);
  const orders = s.specialistOrders.filter((o) => o.status !== 'superseded');
  const fields: ReferralEmail['fields'] = [
    { label: 'Receiving hospital', value: `${to.name} (${hospitalBadge(to, from).owner} · ${hospitalBadge(to, from).role})` },
    { label: 'Referring hospital', value: `${from.name} (Govt · This Hospital · ${from.onDutyDoctor})` },
    { label: 'MLC case ID', value: s.caseId ?? '—' },
    { label: '108 caller', value: callerRecord(s).caller },
    { label: 'Scene location', value: callerRecord(s).location },
    { label: 'Triage', value: `${triage.level}${triage.reasons.length ? ` — ${triage.reasons.join('; ')}` : ''}` },
    { label: 'Live ETA', value: eta },
    { label: 'Vitals', value: vitalsSummary(s) || 'Not yet confirmed' },
    { label: 'GCS', value: gcsText },
    { label: 'Injury flags', value: s.flags.map((f) => FLAG_META[f].label).join(', ') || 'None reported' },
    { label: 'Photos', value: `${casePhotoCount(s)} attached (caller link + EMT)` },
    ...(callerVideos(s).length ? [{ label: 'Caller videos', value: callerRecord(s).media }] : []),
    ...(s.voiceIndicators?.length ? [{ label: 'Voice-reported trauma indicators (108 call)', value: indicatorLines(s.voiceIndicators).join('; ') }] : []),
    { label: 'Pre-hospital interventions', value: applied.length ? applied.map((g) => `${g.item} ${formatTime(g.at)}`).join(', ') : 'None recorded' },
  ];
  if (orders.length) {
    fields.push({ label: 'Specialist orders', value: orders.map((o) => `${o.text} (${o.by})`).join('; ') });
  }
  if (s.doNotGive.length) fields.push({ label: 'Do NOT give', value: [...new Set(s.doNotGive.map((d) => d.text))].join('; ') });
  fields.push({ label: 'Referring ER note', value: note?.trim() || `Needs care not available at ${from.name}. Referred ${s.referral ? formatTime(s.referral.at) : formatTime(now)}.` });
  const subject = `Trauma referral ${triage.level} · ${s.caseId ?? 'case'} · ETA ${eta.split(' ')[0]} min → ${to.name}`;
  const text = [
    `To: ${to.name} — ER desk`,
    `From: ${from.name} ER`,
    `Sent: ${formatDateTime(now)}`,
    '',
    ...fields.map((f) => `${f.label}: ${f.value}`),
    '',
    'GoldenHour Voice prehospital record (first aid per IFRC / WHO; not a diagnosis).',
  ].join('\n');
  return { recipient: `${to.name} ER desk`, subject, text, fields };
}
