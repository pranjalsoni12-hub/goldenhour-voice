import { HOSPITALS, hospitalById, type Hospital } from '../data/hospitals';
import { groundHospital, homeHospital } from './erHome';
import type { SharedState } from '../types';
import { injurySummary, isQuestion, recommendedDiversion, speakable, spokenHospital } from './clinicalQa';
import { capabilityGaps, destinationOf, rankDiversions } from './referral';
import { displayTriage } from './triage';
import { ACCIDENT_SITE, computeEta } from './geo';
import { liveAmbulance } from './telemetry';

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
export function erRecommendation(s: SharedState): { action: 'accept' | 'divert' | 'none'; text: string; statement: string; question: string; to?: Hospital } {
  const dest = destinationOf(s);
  const out = (action: 'accept' | 'divert' | 'none', statement: string, question = '', to?: Hospital) => ({
    action,
    statement,
    question,
    text: speakable(question ? `${statement} ${question}` : statement),
    to,
  });
  if (s.erDecision.acceptedHospitalId === dest.id) return out('none', `Accepted at ${spokenHospital(dest)}; the bay is locked.`);
  // Already referred away: say where and why - never "this hospital can take the patient, should I
  // accept?" about the referral hospital (a live test said it right after "Referred to …").
  if (dest.id !== homeHospital(s).id && (s.referral || s.erDecision.diversions.length)) {
    const needed = capabilityGaps(homeHospital(s), s.flags).map((g) => g.specialty);
    const amb = liveAmbulance(s, Date.now());
    const eta = amb ? Math.max(1, Math.round(amb.toHospital.etaSeconds / 60)) : null;
    return out('none', `Referred to ${spokenHospital(dest)}${needed.length ? ` — ${list(needed)} there` : ''}${eta ? `, ${eta} minutes out` : ''}.`);
  }
  const gaps = capabilityGaps(dest, s.flags);
  if (!gaps.length) return out('accept', 'This hospital can take the patient — I recommend accepting.', 'Should I accept?');
  const best = recommendedDiversion(s);
  const lacks = `This hospital lacks ${list(gaps.map((g) => g.specialty))}`;
  if (!best) return out('accept', `${lacks}, and no capable hospital has a free ICU bed — accept and stabilise, or refer manually.`);
  // One live number everywhere: the same "+N min" as the Refer button (a live test showed
  // "11 minutes away", "+5 min" and "6 minutes out" for one trip).
  return out('divert', `${lacks} — I recommend referring to ${spokenHospital(best)}, ${extraLabel(extraMinutes(s, best, Date.now()))}.`, 'Refer, or accept here?', best);
}

// ------------------------------------------------------------------ live route comparison + closing prompt

/** Seconds from the ambulance's live position to hospital `h` (through the accident site before pickup). */
export function routeSecondsTo(s: Pick<SharedState, 'ambulance'>, h: Hospital, now: number): number {
  const amb = liveAmbulance(s, now);
  if (!amb) return h.etaMins * 60;
  if (amb.leg === 'scene') return amb.toScene.etaSeconds + computeEta(ACCIDENT_SITE, h).etaSeconds;
  return computeEta(amb, h).etaSeconds;
}

/** Extra whole minutes if the patient goes to `to` instead of the current destination (negative = sooner). */
export function extraMinutes(s: SharedState, to: Hospital, now: number): number {
  return Math.round((routeSecondsTo(s, to, now) - routeSecondsTo(s, destinationOf(s), now)) / 60);
}

export const extraLabel = (n: number) => (n === 0 ? 'about the same time' : n > 0 ? `${n} more minute${n === 1 ? '' : 's'}` : `${-n} minute${n === -1 ? '' : 's'} sooner`);

/** The ambulance is still on its way (or not tracked): there is time to change the destination. */
export function ambulanceAway(s: Pick<SharedState, 'ambulance'>, now: number): boolean {
  const amb = liveAmbulance(s, now);
  return !amb || (amb.status !== 'at_hospital' && amb.toHospital.distanceKm > 0.5);
}

/** Last ER decision on the destination (accept or divert). */
export function lastErDecisionAt(s: Pick<SharedState, 'erDecision'>): number {
  const d = s.erDecision.diversions[s.erDecision.diversions.length - 1];
  return Math.max(s.erDecision.acceptedAt ?? 0, d?.at ?? 0);
}

/** Serious enough to ask the ER to check its own readiness. */
export function seriousCase(s: SharedState): boolean {
  return displayTriage(s) === 'RED' || s.flags.includes('suspected_head_injury') || s.trends.spo2 === 'dropping' || capabilityGaps(destinationOf(s), s.flags).length > 0;
}

export type ClosingPrompt =
  | { kind: 'confirm'; text: string; current: Hospital; to: Hospital; extraMins: number }
  | { kind: 'readiness-gap'; text: string }
  | { kind: 'readiness'; text: string }
  | { kind: 'none'; text: '' };

/**
 * The ONE question that closes an ER briefing (never two stacked):
 *  - confirm: a gap, a capable alternative and a new crew update → refer there or keep here;
 *  - readiness-gap: a gap, nothing to confirm yet → check if we can handle it, or ask me to look;
 *  - readiness: serious, no listed gap, after a crew update → check team / ICU / equipment.
 * Only while the ambulance is still away and the case is not yet accepted here.
 */
export function erClosingPrompt(s: SharedState, now: number = Date.now()): ClosingPrompt {
  const none = { kind: 'none', text: '' } as const;
  if (!s.started) return none;
  const dest = destinationOf(s);
  if (s.erDecision.acceptedHospitalId === dest.id || !ambulanceAway(s, now)) return none;
  const gaps = capabilityGaps(dest, s.flags).map((g) => g.specialty);
  const crewUpdate = (s.lastEmtUpdateAt ?? 0) > lastErDecisionAt(s);
  const best = recommendedDiversion(s);
  if (gaps.length && best && crewUpdate) {
    const extraMins = extraMinutes(s, best, now);
    return { kind: 'confirm', current: dest, to: best, extraMins, text: speakable('Refer there, or accept here?') };
  }
  if (gaps.length) {
    return {
      kind: 'readiness-gap',
      text: speakable(`Serious case inbound. ${list(gaps)} ${gaps.length > 1 ? 'are' : 'is'} missing here. Check if we can handle this, or tell me to look for nearby hospitals.`),
    };
  }
  if (seriousCase(s) && crewUpdate) {
    return { kind: 'readiness', text: 'Critical case inbound. Please check if our team, ICU, and equipment are ready. If not, tell me to look for nearby hospitals.' };
  }
  return none;
}

/** Nearest better-equipped alternatives (capable, free ICU bed first), with live extra minutes. */
export function hospitalOptions(s: SharedState, now: number = Date.now(), max = 2): Array<{ hospital: Hospital; extraMins: number; capable: boolean }> {
  const dest = destinationOf(s);
  const ranked = rankDiversions(s.flags, dest.id);
  const capable = ranked.filter((r) => r.capable);
  return (capable.length ? capable : ranked)
    .slice(0, max)
    .map((r) => ({ hospital: r.hospital, capable: r.capable, extraMins: extraMinutes(s, r.hospital, now) }));
}

/** Spoken answer to "look for nearby hospitals" - reads the options, never changes the destination. */
export function hospitalOptionsReply(options: ReturnType<typeof hospitalOptions>): string {
  if (!options.length) return 'There is no other hospital on the list. Keep the patient here and stabilise.';
  // Spoken short: the top option only (the full list is on screen).
  const [first] = options;
  return speakable(`Nearest better-equipped option: ${spokenHospital(first.hospital)}, ${extraLabel(first.extraMins)}. Refer there, or accept here?`);
}

/**
 * Concise proactive briefing, e.g. "Incoming critical trauma patient: suspected head injury.
 * SpO2 dropped to 80. This hospital lacks Neurosurgery — I recommend diverting to Electronic
 * City Trauma Centre, 11 minutes away. Refer there, 5 more minutes, or keep the patient here?"
 * It always ends with ONE question: the closing prompt when one applies, else the
 * recommendation's own question. `spo2: false` leaves the SpO2 sentence out when the caller
 * has just said it (urgent update).
 */
export function erBriefing(s: SharedState, opts: { spo2?: boolean; now?: number } = {}): string {
  if (!s.started) return 'No incoming patient yet.';
  const level = displayTriage(s);
  const spo2 = opts.spo2 === false ? null : spo2Phrase(s);
  const lead = `Incoming ${level === 'RED' ? 'critical ' : ''}trauma patient: ${injurySummary(s)}.`;
  const rec = erRecommendation(s);
  const closing = erClosingPrompt(s, opts.now ?? Date.now());
  const tail =
    closing.kind === 'none'
      ? rec.text
      : closing.kind === 'readiness-gap'
        ? closing.text // already names what is missing
        : `${rec.statement} ${closing.text}`;
  return speakable([lead, spo2 ? `${spo2}.` : '', tail].filter(Boolean).join(' '));
}

/** Changes when anything the doctor should hear again changes (case, destination, gaps, SpO2, decision). */
export function briefingKey(s: SharedState): string {
  const dest = destinationOf(s);
  return [s.caseId, dest.id, capabilityGaps(dest, s.flags).map((g) => g.specialty).join('+'), s.vitals.spo2, s.trends.spo2, s.erDecision.acceptedHospitalId, erClosingPrompt(s).kind].join('|');
}

// ------------------------------------------------------------------ voice commands

export type ErCommand = { type: 'accept' } | { type: 'divert'; to: string | null } | { type: 'find' };

const HOSPITAL_ALIASES: ReadonlyArray<[RegExp, string]> = [
  [/electronic city|electronic ct|e[- ]city|ecity|ई सिटी|इलेक्ट्रॉनिक सिटी/, 'ecity-trauma'],
  [/burns|plastics/, 'hosur-burns-unit'],
  [/bommasandra|heart (?:hospital|and multi)|multispecialty/, 'bommasandra-cardiac'],
  [/silk board|spine institute|neuro and spine|neuro & spine/, 'silk-board-neuro'],
  [/hosur road general|general hospital/, 'hosur-road-general'],
];

/** Hospital named in the utterance, if any - aliases first, then grounded fuzzy matching (known list only). */
export function hospitalNamed(raw: string): Hospital | null {
  const t = raw.toLowerCase();
  const hit = HOSPITAL_ALIASES.find(([re]) => re.test(t));
  return hit ? (HOSPITALS.find((h) => h.id === hit[1]) ?? null) : groundHospital(raw);
}

const ACCEPT = /\b(?:accept|accepted|we(?:'ll| will) take (?:him|her|them|the patient|it)|take the patient|admit (?:him|her|them|the patient)|bring (?:him|her|them|the patient) here|yes,? accept|keep (?:the )?same(?: hospital)?|keep (?:him|her|them|the patient|it) here|keep here)\b|स्वीकार|ले लेंगे|यहीं ले आओ|यहीं रखो|accept karo/;
const DIVERT = /\b(?:divert|diversion|refer|redirect|re-route|reroute|transfer (?:him|her|them|the patient)|send (?:him|her|them|the patient|it) to)\b|भेज दो|भेजो|रेफर|divert karo/;
const NEGATED = /\b(?:don'?t|do not|dont|never|no need to|not)\s+(?:\w+\s+){0,2}(?:accept|divert|refer|transfer|send|keep)|मत (?:भेजो|करो|रखो)/;
/** "Look for nearby hospitals" / "not ready" / "no bed" / "CT down": read options, change nothing. */
const FIND = /\b(?:look for (?:the |a |an )?(?:nearest|nearby|other|another|better) hospitals?|find (?:a |the |an )?(?:better|nearest|nearby|another|other) hospitals?|check (?:the )?(?:nearby|nearest|other) hospitals?|(?:nearest|nearby) hospitals?|not ready|no (?:icu )?beds?|ct (?:is |scanner is )?(?:down|not working))\b|पास के अस्पताल|दूसरा अस्पताल|बेड नहीं/;

/**
 * Accept / Divert by voice - deterministic. Questions ("why should we divert?", "can we
 * accept?", "क्यों भेजें?") and negations ("don't divert") are NOT commands: they go to Q&A.
 */
/** The utterance itself asks to refer / divert ("refer kar dete hain", "send him to E-City"). */
export const hasReferVerb = (raw: string) =>
  DIVERT.test(raw.trim().toLowerCase()) || /refer kar|रेफर कर|\bsend (?:him|her|them|the patient|it) there\b|\bgo to\b|\bshould go\b/.test(raw.toLowerCase());

/** "don't divert", "do not accept", "मत भेजो": a negated command is never executed. */
export const isNegatedCommand = (raw: string) => NEGATED.test(raw.trim().toLowerCase());

/**
 * Where a divert goes: a hospital named now -> the option just read out -> the recommendation ->
 * the top ranked one (never the current destination). Shared by the voice parser and the AI path.
 */
export function divertTarget(s: SharedState, preferredId?: string | null, namedId?: string | null): string | null {
  const dest = destinationOf(s);
  const named = namedId && namedId !== dest.id ? (hospitalById(namedId) ?? null) : null;
  if (named) return named.id;
  const preferred = preferredId && preferredId !== dest.id ? (hospitalById(preferredId) ?? null) : null;
  const to = preferred ?? recommendedDiversion(s) ?? rankDiversions(s.flags, dest.id)[0]?.hospital ?? null;
  return to?.id ?? null;
}

/**
 * A refused / negated command changes nothing: one sentence saying what will NOT happen, plus
 * the single next action with its live number. "don't keep him here" -> "Okay, not keeping him
 * here — divert to Electronic City Trauma Centre, 5 more minutes?"
 */
export function negatedCommandReply(raw: string, s: SharedState, now: number = Date.now()): string {
  const t = raw.trim().toLowerCase();
  const refusesKeep = /(?:accept|keep|take|admit)\b|मत रखो|यहाँ मत|यहां मत/.test(t);
  if (refusesKeep) {
    const [top] = hospitalOptions(s, now, 1);
    return top
      ? speakable(`Okay, not keeping the patient here — divert to ${spokenHospital(top.hospital)}, ${extraLabel(top.extraMins)}?`)
      : 'Okay, not accepting yet. There is no other hospital on the list, so say accept when the bay is ready.';
  }
  return 'Okay, not diverting. Say accept when the bay is ready.';
}

export function parseErCommand(raw: string, s: SharedState, preferredId?: string | null): ErCommand | null {
  const t = raw.trim().toLowerCase();
  if (!t || isQuestion(raw) || NEGATED.test(t)) return null;
  const divert = DIVERT.test(t);
  const accept = ACCEPT.test(t);
  if (divert && !accept) return { type: 'divert', to: divertTarget(s, preferredId, hospitalNamed(t)?.id ?? null) };
  if (accept && !divert) return { type: 'accept' };
  if (!divert && !accept && FIND.test(t)) return { type: 'find' };
  return null; // both or neither: ambiguous -> ask, never guess
}
