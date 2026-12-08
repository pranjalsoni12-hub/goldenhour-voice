import { HOSPITALS, type Hospital } from '../data/hospitals';
import type { SharedState } from '../types';
import { injurySummary, isQuestion, recommendedDiversion, speakable, spokenHospital } from './clinicalQa';
import { capabilityGaps, destinationOf, rankDiversions } from './referral';
import { displayTriage } from './triage';

/**
 * ER on-duty doctor voice assistant: proactive briefing + deterministic Accept / Divert
 * commands. Pure functions over the shared state (no LLM decides a clinical action).
 */

const list = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/** SpO2 phrase with its spoken trend: "SpO2 dropped to 80" / "SpO2 at 96". */
function spo2Phrase(s: SharedState): string | null {
  const v = s.vitals.spo2;
  if (v === undefined) return null;
  if (s.trends.spo2 === 'dropping') return `SpO2 dropped to ${v}`;
  if (s.trends.spo2 === 'rising') return `SpO2 up to ${v}`;
  return `SpO2 ${v}`;
}

/** The recommendation part alone (shown under the panel and spoken at the end of the briefing). */
export function erRecommendation(s: SharedState): { action: 'accept' | 'divert' | 'none'; text: string; to?: Hospital } {
  const dest = destinationOf(s);
  if (s.erDecision.acceptedHospitalId === dest.id) return { action: 'none', text: `Accepted at ${spokenHospital(dest)}; the bay is locked.` };
  const gaps = capabilityGaps(dest, s.flags);
  if (!gaps.length) return { action: 'accept', text: 'This hospital can take the patient — I recommend accepting. Should I accept?' };
  const best = recommendedDiversion(s);
  const lacks = `This hospital lacks ${list(gaps.map((g) => g.specialty))}`;
  if (!best) return { action: 'accept', text: `${lacks}, and no capable hospital has a free ICU bed — accept and stabilise, or refer manually.` };
  return { action: 'divert', to: best, text: speakable(`${lacks} — I recommend diverting to ${spokenHospital(best)}, ${best.etaMins} minutes away. Should I divert or accept?`) };
}

/**
 * Concise proactive briefing, e.g. "Incoming critical trauma patient: suspected head injury.
 * SpO2 dropped to 80. This hospital lacks Neurosurgery — I recommend diverting to Electronic
 * City Trauma Centre, 11 minutes away. Should I divert or accept?"
 * `spo2: false` leaves the SpO2 sentence out when the caller has just said it (urgent update).
 */
export function erBriefing(s: SharedState, opts: { spo2?: boolean } = {}): string {
  if (!s.started) return 'No incoming patient yet.';
  const level = displayTriage(s);
  const spo2 = opts.spo2 === false ? null : spo2Phrase(s);
  const lead = `Incoming ${level === 'RED' ? 'critical ' : ''}trauma patient: ${injurySummary(s)}.`;
  return speakable([lead, spo2 ? `${spo2}.` : '', erRecommendation(s).text].filter(Boolean).join(' '));
}

/** Changes when anything the doctor should hear again changes (case, destination, gaps, SpO2, decision). */
export function briefingKey(s: SharedState): string {
  const dest = destinationOf(s);
  return [s.caseId, dest.id, capabilityGaps(dest, s.flags).map((g) => g.specialty).join('+'), s.vitals.spo2, s.trends.spo2, s.erDecision.acceptedHospitalId].join('|');
}

// ------------------------------------------------------------------ voice commands

export type ErCommand = { type: 'accept' } | { type: 'divert'; to: string | null };

const HOSPITAL_ALIASES: ReadonlyArray<[RegExp, string]> = [
  [/electronic city|e city|ecity/, 'ecity-trauma'],
  [/burns|plastics/, 'hosur-burns-unit'],
  [/bommasandra|heart (?:hospital|and multi)|multispecialty/, 'bommasandra-cardiac'],
  [/silk board|spine institute|neuro and spine|neuro & spine/, 'silk-board-neuro'],
  [/hosur road general|general hospital/, 'hosur-road-general'],
];

/** Hospital named in the utterance, if any. */
export function hospitalNamed(raw: string): Hospital | null {
  const t = raw.toLowerCase();
  const hit = HOSPITAL_ALIASES.find(([re]) => re.test(t));
  return hit ? (HOSPITALS.find((h) => h.id === hit[1]) ?? null) : null;
}

const ACCEPT = /\b(?:accept|accepted|we(?:'ll| will) take (?:him|her|them|the patient|it)|take the patient|admit (?:him|her|them|the patient)|bring (?:him|her|them|the patient) here|yes,? accept)\b|स्वीकार|ले लेंगे|यहीं ले आओ|accept karo/;
const DIVERT = /\b(?:divert|diversion|refer|redirect|re-route|reroute|transfer (?:him|her|them|the patient)|send (?:him|her|them|the patient|it) to)\b|भेज दो|भेजो|रेफर|divert karo/;
const NEGATED = /\b(?:don'?t|do not|dont|never|no need to|not)\s+(?:\w+\s+){0,2}(?:accept|divert|refer|transfer|send)|मत (?:भेजो|करो)/;

/**
 * Accept / Divert by voice - deterministic. Questions ("why should we divert?", "can we
 * accept?", "क्यों भेजें?") and negations ("don't divert") are NOT commands: they go to Q&A.
 */
export function parseErCommand(raw: string, s: SharedState): ErCommand | null {
  const t = raw.trim().toLowerCase();
  if (!t || isQuestion(raw) || NEGATED.test(t)) return null;
  const divert = DIVERT.test(t);
  const accept = ACCEPT.test(t);
  if (divert && !accept) {
    const named = hospitalNamed(t);
    const dest = destinationOf(s);
    const fallback = recommendedDiversion(s) ?? rankDiversions(s.flags, dest.id)[0]?.hospital ?? null;
    const to = named && named.id !== dest.id ? named : fallback;
    return { type: 'divert', to: to?.id ?? null };
  }
  if (accept && !divert) return { type: 'accept' };
  return null; // both or neither: ambiguous -> ask, never guess
}
