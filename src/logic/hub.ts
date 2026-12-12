import { callerRecord, callerVideos, casePhotoTotal } from './media';
import { indicatorLines } from './traumaIndicators';
import { stepGapText } from './firstAid';
import { HOSPITALS } from '../data/hospitals';
import { specialistById } from '../data/specialists';
import type { DoNotGive, HubReport, SharedState, SpecialistOrder } from '../types';
import { FLAG_META } from '../types';
import { injurySummary, vitalsSummary } from './clinicalQa';
import { capabilityFor, homeHospital } from './erHome';
import { gcsOf } from './gcs';
import { activeOrders, spokenOrder } from './orders';
import { buildReadiness } from './readiness';
import { destinationOf } from './referral';
import { etaMinutes, liveAmbulance } from './telemetry';
import { triageForState } from './triage';

/** All photos on the case (the caller's live-link photos + EMT scene photos). */
export const casePhotoCount = casePhotoTotal;

/** ER -> Doctor's Hub case bundle, from confirmed shared state only. */
export function buildHubReport(s: SharedState, now = Date.now()): Omit<HubReport, 'sentAt'> {
  const triage = triageForState(s).level;
  const amb = liveAmbulance(s, now);
  const dest = destinationOf(s);
  const etaMins = amb ? etaMinutes(amb.toHospital.etaSeconds) : s.erAlert ? Math.max(1, Math.round((s.erAlert.etaAt - now) / 60_000)) : null;
  const home = homeHospital(s);
  const readinessGaps = buildReadiness(s)
    .map((it) => ({ it, cap: capabilityFor(home, it.id) }))
    .filter((x) => !x.cap.available)
    .map((x) => `${x.cap.note}${x.cap.coveredBy ? ` (covered by ${x.cap.coveredBy.name})` : ''}`);
  const report = {
    caseId: s.caseId,
    triage,
    etaMins,
    destination: dest.name,
    vitals: vitalsSummary(s),
    gcs: gcsOf(s.vitals),
    flags: s.flags.map((f) => FLAG_META[f].label),
    gearApplied: s.gearApplied.map((g) => g.item),
    // Every photo the case has: the caller's live-link photos and the crew's scene photos.
    photos: casePhotoCount(s),
    videos: callerVideos(s).length,
    caller: callerRecord(s).caller,
    location: callerRecord(s).location,
    readinessGaps: [...new Set(readinessGaps)],
    bystanderGaps: (s.bystanderStepStatus ?? []).filter((g) => g.status === 'unable').map(stepGapText),
    voiceIndicators: indicatorLines(s.voiceIndicators),
    brief: '',
  };
  report.brief = hubBrief(s, report);
  return report;
}

/**
 * The agent's spoken brief to the specialists (1-2 sentences):
 * "Incoming RED trauma, 6 minutes out — suspected head injury, GCS 3, SpO2 90, BP 100/80. Need
 * pre-hospital treatment orders and contraindications for the EMT."
 */
export function hubBrief(s: SharedState, r: Pick<HubReport, 'triage' | 'etaMins' | 'gcs'>): string {
  const v = s.vitals;
  const nums = [r.gcs !== null ? `GCS ${r.gcs}` : '', v.spo2 !== undefined ? `SpO2 ${v.spo2}` : '', v.sbp !== undefined ? `BP ${v.sbp}${v.dbp !== undefined ? `/${v.dbp}` : ''}` : '']
    .filter(Boolean)
    .join(', ');
  const eta = r.etaMins !== null ? `, ${r.etaMins} minute${r.etaMins === 1 ? '' : 's'} out` : '';
  const what = injurySummary(s).replace(/^suspected /, 'suspected ');
  return `Incoming ${r.triage} trauma${eta} — ${what}${nums ? `, ${nums}` : ''}. Need pre-hospital treatment orders and contraindications for the EMT.`;
}

const HUB_WORD = String.raw`(?:doctors?'?s?\s*hub|doctor\s*hub|\bhub\b|specialists?|specialist\s*team)`;
const HUB_SEND_RE = new RegExp(
  String.raw`\b(?:send|forward|share|push|post|update|pass|give|escalate|alert|notify|loop in)\b[^.?!]{0,70}?` + HUB_WORD + '|' +
    String.raw`\bconsult (?:a |the )?(?:specialists?|neuro ?surgeon|neurosurgery)\b|\bget (?:a |the )?specialist (?:opinion|consult|input)\b|` +
    String.raw`^\s*(?:the\s+)?doctors?'?s?\s*hub\s*[.!]?\s*$|(?:doctors?'?s? )?hub (?:ko )?(?:bhej|send)|डॉक्टर्स हब|डॉक्टर हब|स्पेशलिस्ट को भेज`,
  'i',
);

/**
 * ER voice: every natural way to escalate - "send the patient's conditions to the doctor's hub",
 * "update the doctor hub", "send the update to the Doctor's Hub", "consult specialist",
 * "escalate to hub" (a live test sent nothing for the first three). "Any update FROM the hub?"
 * is a question about the Hub, not a send.
 */
export const isHubRequest = (text: string) => {
  const t = text.replace(/[’']/g, "'");
  if (/\b(?:from|by) (?:the )?(?:doctors?'?s?\s*)?hub\b/i.test(t)) return false;
  return HUB_SEND_RE.test(t);
};

/** An AI reply that says the case went to the Hub ("Sending patients' conditions to Doctor's Hub now"). */
export const HUB_SEND_CLAIM = /\b(?:sending|sent|forwarded|forwarding|escalat\w*|shared|posted|notified)\b[^.]*\b(?:doctor'?s? hub|the hub|hub|specialists?)\b/i;

// ---------------------------------------------------------------- EMT side

/** "orders acknowledged", "acknowledge", "ऑर्डर मिल गया", "order mil gaya", "copy that". */
export const isOrderAck = (text: string) =>
  /\b(?:orders? (?:acknowledged|received|noted|copied)|acknowledged?|ack|copy that|roger|orders? (?:mil|mila) (?:gaya|gaye|gya))\b|ऑर्डर मिल ग|ऑर्डर मिले/i.test(text);

/** "Mannitol started", "drip chalu kar diya", "orders started", "started" -> which active orders. */
export function parseOrderStarted(text: string, orders: readonly SpecialistOrder[]): string[] | null {
  const t = text.toLowerCase();
  if (!/\b(?:started|starting|running|given|chalu|shuru|de diya|laga diya)\b|शुरू|चालू|दे दिया/.test(t)) return null;
  const live = activeOrders(orders).filter((o) => o.status !== 'conflict' && o.status !== 'started');
  if (!live.length) return null;
  const named = live.filter((o) => {
    const word = o.text.split(/[\s(—]/)[0].toLowerCase();
    return word.length > 2 && t.includes(word);
  });
  if (named.length) return named.map((o) => o.id);
  return /\b(?:orders?|all|sab|everything|drip)\b|सब/.test(t) || t.trim().split(/\s+/).length <= 2 ? live.map((o) => o.id) : null;
}

/**
 * EMT read-out of new orders (2 short sentences, crisp):
 * "New order from Dr. Arvind Nair: Mannitol 20% IV drip, 20 to 30 drops a minute; elevate head 30
 * degrees. Do not give hypotonic fluids or nasal intubation — say started when it is running."
 */
export function emtOrderAnnouncement(orders: readonly SpecialistOrder[], dont: readonly DoNotGive[]): string | null {
  const live = orders.filter((o) => o.status === 'new');
  const conflicts = orders.filter((o) => o.status === 'conflict');
  if (conflicts.length) return `Conflicting orders on ${conflicts[0].text.split(' —')[0]} — hold it, the Hub is confirming.`;
  if (!live.length && !dont.length) return null;
  const by = live[0]?.by ?? dont[0]?.by ?? 'the Doctor\'s Hub';
  const doctor = by.split(' · ')[0];
  const ordersText = live.slice(0, 2).map((o) => spokenOrder(o.text)).join('; ');
  const more = live.length > 2 ? ` and ${live.length - 2} more on screen` : '';
  const donts = dont.map((d) => d.text.replace(/^NO /, '').replace(/\s*\(.*\)$/, ''));
  const first = ordersText ? `New order from ${doctor}: ${ordersText}${more}.` : `New warning from ${doctor}.`;
  const second = donts.length ? ` Do not give ${donts.slice(0, 3).join(' or ')} — say started when it is running.` : ' Say started when it is running.';
  return `${first}${second}`;
}

/**
 * Specialist confirmation in the group, built ONLY from what was committed to the shared case:
 * "Got it, Dr. Nair — sent to the EMT and ER: Metoprolol, 30 drops a minute; no antibiotics."
 * A caution on an order is added as a second short sentence (the order still went out).
 */
export function hubConfirmation(specialistId: string, orders: ReadonlyArray<{ text: string; caution?: string }>, dont: ReadonlyArray<{ text: string }>): string {
  const s = specialistById(specialistId);
  const short = s ? `Dr. ${s.name.split(' ').slice(-1)[0]}` : 'Doctor';
  const what = orders.map((o) => spokenOrder(o.text)).slice(0, 3);
  if (orders.length > 3) what.push(`${orders.length - 3} more`);
  const donts = dont.slice(0, 3).map((d) => d.text.replace(/^NO /, 'no ').replace(/\s*\(.*\)$/, ''));
  const items = [what.join(', '), donts.join(', ')].filter(Boolean).join('; ');
  const caution = orders.find((o) => o.caution)?.caution;
  return `Got it, ${short} — sent to the EMT and ER: ${items}.${caution ? ` Caution: ${caution}.` : ''}`;
}

/** "What can we give?": the agent gives the case facts and asks for the specialist's own order. */
export function caseForSpecialist(s: SharedState, dr: string): string {
  const v = s.vitals;
  const nums = [gcsOf(v) !== null ? `GCS ${gcsOf(v)}` : '', v.spo2 !== undefined ? `SpO2 ${v.spo2}` : '', v.sbp !== undefined ? `BP ${v.sbp}${v.dbp !== undefined ? `/${v.dbp}` : ''}` : ''].filter(Boolean).join(', ');
  return `${dr}, the case: ${injurySummary(s)}${nums ? `, ${nums}` : ''}. The orders are yours — say the drug, dose and route, and anything to avoid, and I'll send them to the EMT and ER.`;
}

/** Hospitals list for context (no "(demo)"). */
export const hubHospitals = () => HOSPITALS.map((h) => ({ id: h.id, name: h.name, specialties: h.specialties }));

/** A case worth showing / briefing on the Hub: something was reported (flags, vitals, voice cues). */
export const liveCase = (s: Pick<SharedState, 'started' | 'flags' | 'vitals' | 'voiceIndicators' | 'hubReport'>): boolean =>
  s.started && (s.hubReport !== null || s.flags.length > 0 || Object.keys(s.vitals).length > 0 || (s.voiceIndicators ?? []).length > 0);

export const NO_CASE_LINE = 'No active emergency case yet — waiting for the ER.';
