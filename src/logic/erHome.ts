import { HOSPITALS, hospitalById, type Hospital, type Specialty } from '../data/hospitals';
import type { DoorTargetId, SharedState } from '../types';
import { destinationOf } from './referral';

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
