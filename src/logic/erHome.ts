import { HOSPITALS, hospitalById, type Hospital, type Specialty } from '../data/hospitals';
import type { DoorTargetId, SharedState } from '../types';
import { capabilityGaps, destinationOf } from './referral';
import { recommendedDiversion } from './clinicalQa';
import { extraMinutes } from './erBrief';
import { hospitalArrivalAt, liveAmbulance } from './telemetry';

/**
 * The ER Trauma Bay screen belongs to the PRE-ALERTED hospital (the first destination). After a
 * diversion it is the referring hospital: its primary action is "Refer Patient", never "Accept"
 * on behalf of the other hospital.
 */
export function homeHospital(s: Pick<SharedState, 'erDecision' | 'destinationId'>): Hospital {
  return hospitalById(s.erDecision.diversions[0]?.from ?? s.destinationId) ?? destinationOf(s);
}

/** The destination is now another hospital: this ER refers rather than accepts. */
export const referredAway = (s: Pick<SharedState, 'erDecision' | 'destinationId'>) => destinationOf(s).id !== homeHospital(s).id;

// ---------------------------------------------------------------- capability profile

/** What each readiness item needs on site (none = every ER has it). */
const NEEDS: Partial<Record<string, Specialty>> = {
  team: 'Level-1 Trauma',
  ct: 'Neurosurgery',
  xray: 'Orthopedics',
};

export interface Capability {
  available: boolean;
  /** Plain note: "On site" / "No Neurosurgery on site". */
  note: string;
  /** Nearest hospital that covers the gap. */
  coveredBy?: Hospital;
}

/** Baseline readiness of a hospital for one checklist item (realistic, from its specialties). */
export function capabilityFor(h: Hospital, itemId: string): Capability {
  const need = NEEDS[itemId];
  if (!need || h.specialties.includes(need)) return { available: true, note: 'On site' };
  const coveredBy = [...HOSPITALS].filter((x) => x.id !== h.id && x.specialties.includes(need) && x.icuBedsAvailable > 0).sort((a, b) => a.etaMins - b.etaMins)[0];
  return { available: false, note: `No ${need} on site`, coveredBy };
}

/**
 * Hospital identity badge: this pre-alerted ER is "Govt · This Hospital"; any other is a referral
 * hospital ("Private · Level-1 Trauma · Referral Hospital"). This hospital = Accept, any other =
 * Refer - the ER never accepts on another hospital's behalf.
 */
export function hospitalBadge(h: Hospital, home: Hospital): { owner: string; role: string; isHome: boolean } {
  const owner = h.ownership === 'govt' ? 'Govt' : 'Private';
  if (h.id === home.id) return { owner, role: 'This Hospital', isHome: true };
  const main = h.specialties.includes('Level-1 Trauma') ? 'Level-1 Trauma' : (h.specialties[0] ?? 'Hospital');
  return { owner: `${owner} · ${main}`, role: 'Referral Hospital', isHome: false };
}

/**
 * "What is missing from hospital readiness?" / "why should we refer?" - the missing capabilities
 * here and the nearest capable referral hospital, in 1-2 sentences (never the available list).
 */
export function readinessGapAnswer(s: SharedState, now: number = Date.now()): string {
  const home = homeHospital(s);
  const gaps = capabilityGaps(home, s.flags).map((g) => g.specialty);
  if (!gaps.length) return `${home.name} has what this patient needs — no capability gaps. Prep the bay and accept.`;
  const best = recommendedDiversion(s);
  const lacks = `${home.name} lacks ${gaps.length > 1 ? `${gaps.slice(0, -1).join(', ')} and ${gaps[gaps.length - 1]}` : gaps[0]}`;
  if (!best) return `${lacks}, and no capable hospital has a free ICU bed — accept and stabilise here.`;
  const extra = extraMinutes(s, best, now);
  const has = gaps.length > 1 ? 'has both' : `has ${gaps[0]}`;
  return `${lacks}. ${best.name} ${has}, ${extra > 0 ? `+${extra} min` : extra < 0 ? `${extra} min` : 'same time'} — I recommend referring there.`;
}
export const isReadinessGapQuestion = (text: string) =>
  /\b(?:what(?:'s| is)?\s+(?:\w+\s+){0,3}missing|what (?:do|does) (?:we|this hospital|our hospital) (?:lack|not have)|what (?:are we|is this hospital) (?:lacking|missing)|why (?:should|do|must|would) we (?:refer|divert|transfer)|why (?:refer|divert|transfer)|which (?:capabilit\w+|specialt\w+) (?:are|is) missing|missing from (?:the )?(?:hospital )?readiness|readiness gaps?)\b|क्या (?:कमी|नहीं है)|क्यों रेफर/i.test(text.replace(/[’']/g, "'"));

/** When the door clocks start: the moment the patient reaches this ER (telemetry), never the pre-alert. */
export function doorOpenedAt(s: Pick<SharedState, 'ambulance'>, now: number): number | null {
  const live = liveAmbulance(s, now);
  if (!live || live.status !== 'at_hospital') return null;
  return hospitalArrivalAt(s.ambulance) ?? live.updatedAt;
}

// ---------------------------------------------------------------- door-to targets

export interface DoorTarget {
  id: DoorTargetId;
  label: string;
  /** Minutes from the ER pre-alert. */
  minutes: number;
}

export const DOOR_TARGETS: readonly DoorTarget[] = [
  { id: 'triage', label: 'Door-to-Triage', minutes: 10 },
  { id: 'ct', label: 'Door-to-CT', minutes: 30 },
  { id: 'ot', label: 'Door-to-OT', minutes: 60 },
];

const TARGET_ALIASES: Record<DoorTargetId, RegExp> = {
  triage: /\btriage\b|ट्राइएज/,
  ct: /\bct(?: scan| head)?\b|\bscanner\b|सीटी/,
  ot: /\b(?:ot|o t|operation theatre|operation theater|theatre|theater)\b|ओटी|ऑपरेशन थिएटर/,
};
const T_DONE = /\b(?:done|complete|completed|finished|over)\b|हो गया|हो गई/;
const T_READY = /\b(?:ready|set|cleared|open|available|booked)\b|तैयार|रेडी/;

/** "triage done", "CT ready", "OT ready", "CT done" -> which door targets move. */
export function parseDoorTarget(text: string): Array<{ target: DoorTargetId; status: 'ready' | 'done' }> {
  const t = text.toLowerCase();
  const status = T_DONE.test(t) ? 'done' : T_READY.test(t) ? 'ready' : null;
  if (!status) return [];
  return (Object.keys(TARGET_ALIASES) as DoorTargetId[]).filter((id) => TARGET_ALIASES[id].test(t)).map((target) => ({ target, status }));
}

// ---------------------------------------------------------------- hospital names from speech

const STOP = new Set(['hospital', 'centre', 'center', 'the', 'and', 'of', 'trauma', 'road', '&', 'institute', 'unit']);
const words = (t: string) => t.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);

/** Edit distance (short words only - names in a sentence). */
function lev(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/**
 * A hospital named in noisy speech, grounded to the known list only: every distinctive word of
 * the name ("electronic", "city"; "silk", "board"...) must be heard (close spelling allowed).
 * "Esco Airport" matches nothing - it can never become a destination.
 */
export function groundHospital(raw: string): Hospital | null {
  const heard = words(raw);
  const close = (w: string) => heard.some((h) => h === w || (w.length >= 5 && h.length >= 4 && lev(h, w) <= 2));
  let best: { h: Hospital; score: number } | null = null;
  for (const h of HOSPITALS) {
    const key = words(h.name).filter((w) => !STOP.has(w));
    const hit = key.filter(close).length;
    if (hit === key.length || (key.length >= 3 && hit >= key.length - 1)) {
      if (!best || hit > best.score) best = { h, score: hit };
    }
  }
  return best?.h ?? null;
}
