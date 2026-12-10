import type { Flag, SharedState, VitalsValues } from '../types';

/** Gear to prep per finding (Indian 108 BLS / ALS kit names). */
export const GEAR_BY_FLAG: Partial<Record<Flag, readonly string[]>> = {
  suspected_spine: ['Cervical collar', 'Spine board'],
  suspected_fracture: ['Air splint'],
  severe_bleeding: ['Trauma dressings', 'Tourniquet', 'IV fluids'],
  not_breathing: ['BVM', 'AED', 'Oxygen'],
  breathing_restored: ['BVM', 'AED', 'Oxygen'],
  suspected_head_injury: ['Cervical collar', 'Spine board', 'Trauma dressings', 'Suction unit', 'Oxygen'],
  unconscious: ['Suction unit', 'Oxygen'],
};

/**
 * Standard 108 ambulance kit, all Available on board from the start. The items this patient
 * needs (GEAR_BY_FLAG) are highlighted; using one on the patient marks it Applied.
 */
export const AMBULANCE_KIT: readonly string[] = [
  'Cervical collar',
  'Oxygen',
  'BVM',
  'Trauma dressings',
  'Suction unit',
  'IV fluids',
  'Tourniquet',
  'Spine board',
  'AED',
];

export interface GearItem {
  item: string;
  /** Why it is on the list: the flags (and "SpO2 < 94") that call for it. */
  flags: Flag[];
  because: string[];
}

/** Auto-generated, de-duplicated gear prep list from detected flags (+ low SpO2 -> oxygen). */
export function gearForFlags(flags: readonly Flag[], vitals: VitalsValues = {}): GearItem[] {
  const map = new Map<string, GearItem>();
  const add = (item: string, flag: Flag | null, because: string) => {
    const g = map.get(item) ?? { item, flags: [], because: [] };
    if (flag && !g.flags.includes(flag)) g.flags.push(flag);
    if (!g.because.includes(because)) g.because.push(because);
    map.set(item, g);
  };
  for (const flag of flags) for (const item of GEAR_BY_FLAG[flag] ?? []) add(item, flag, flag);
  if (vitals.spo2 !== undefined && vitals.spo2 < 94) add('Oxygen', null, `SpO2 ${vitals.spo2} < 94`);
  return [...map.values()];
}

export const gearForState = (s: Pick<SharedState, 'flags' | 'vitals'>): GearItem[] => gearForFlags(s.flags, s.vitals);

/** Spoken / matched names per item ("collar ready", "oxygen ready", "BVM ready"...). */
const GEAR_ALIASES: Record<string, RegExp> = {
  'Cervical collar': /\b(?:c[- ]?collar|cervical collar|collar|neck collar)\b|कॉलर|कोलर/,
  'Spine board': /\b(?:spine ?board|spinal board|back ?board|long board)\b|स्पाइन बोर्ड/,
  'Trauma dressings': /\b(?:trauma dressings?|dressings?|bandages?|gauze)\b|पट्टी|ड्रेसिंग/,
  'Suction unit': /\b(?:suction(?: unit)?|sucker)\b|सक्शन/,
  Oxygen: /\b(?:oxygen|o2|o two|cylinder)\b|ऑक्सीजन|आक्सीजन/,
  BVM: /\b(?:bvm|b v m|ambu(?: bag)?|bag valve mask|bag mask)\b|अम्बु/,
  AED: /\b(?:aed|a e d|defib(?:rillator)?)\b/,
  Tourniquet: /\b(?:tourniquet|tq)\b/,
  'IV fluids': /\b(?:iv(?: fluids?| line)?|fluids?|drip|cannula|saline)\b/,
  'Air splint': /\b(?:air splint|splint)\b/,
};

/** "I put on trauma dressing", "oxygen lagaya hai", "collar applied", "IV chalu", "tourniquet laga diya". */
const APPLIED =
  /\b(?:applied|apply kiya|put on|putting on|put|placed|started|starting|given|attached|connected|fitted|running|in place|lagaya|lagayi|lagaye|laga diya|laga di|laga dia|laga hai|lag gaya|chalu|chaalu|shuru)\b|लगाया|लगाई|लगा दिया|लगा दी|लगा है|चालू|शुरू/;
const NOT_APPLIED = /\b(?:remove|removed|taken off|hata|hataya|hata diya|band kar|stopped)\b|हटा|बंद कर/;

/**
 * Gear used on the patient -> mark Applied (with time). Any kit item counts, not only the
 * recommended ones. null when the utterance is not about applying gear.
 */
export function parseGearApplied(text: string): { items: string[]; applied: boolean } | null {
  const t = text.toLowerCase();
  const applied = APPLIED.test(t);
  const removed = NOT_APPLIED.test(t);
  if (!applied && !removed) return null;
  const items = AMBULANCE_KIT.filter((item) => GEAR_ALIASES[item]?.test(t));
  return items.length ? { items, applied: !removed } : null;
}

const READY = /\b(?:ready|done|set|prepped|prepared|packed|checked|on board|loaded|taiyar|taiyaar|ready hai)\b|तैयार|रेडी|हो गया|हो गई/;
const NOT_READY = /\b(?:not ready|isn'?t ready|missing|not (?:there|here|available)|nahi(?:n)? (?:hai|mila)|khatam)\b|नहीं है|तैयार नहीं|नहीं मिला/;
const ALL_GEAR = /\b(?:all (?:the )?gear|gear|everything|all (?:the )?items|saara saamaan)\b(?=.*\b(?:ready|done|set|prepped|taiyar)\b)|सब तैयार|सारा सामान तैयार/;

export interface GearCommand {
  items: string[];
  ready: boolean;
}

/**
 * "collar ready", "oxygen and suction ready", "BVM not ready", "all gear ready" -> which listed
 * items to tick (or untick). Only items on the current list; null when it is not a gear command.
 */
export function parseGearCommand(text: string, listed: readonly string[]): GearCommand | null {
  const t = text.toLowerCase();
  if (!READY.test(t) && !NOT_READY.test(t)) return null;
  const ready = !NOT_READY.test(t);
  if (ready && ALL_GEAR.test(t) && !listed.some((item) => GEAR_ALIASES[item]?.test(t))) return listed.length ? { items: [...listed], ready: true } : null;
  const items = listed.filter((item) => GEAR_ALIASES[item]?.test(t));
  return items.length ? { items, ready } : null;
}

/** Spoken finding names (short: the brief must fit one breath, <= 140 characters). */
const FINDING_NAME: Partial<Record<Flag, string>> = {
  suspected_head_injury: 'head injury',
  severe_bleeding: 'severe bleeding',
  not_breathing: 'not breathing',
  breathing_restored: 'breathing back after CPR',
  unconscious: 'unconscious',
  suspected_spine: 'spine injury',
  suspected_fracture: 'fracture',
};
/** Longest spoken sentence the voice check allows. */
export const GEAR_BRIEF_MAX = 140;

/**
 * "Head injury and not breathing reported — prep the collar, suction, BVM, AED and oxygen."
 * Never longer than GEAR_BRIEF_MAX: with many items the tail becomes "...and the rest on the
 * checklist". `only` limits it to items still open.
 */
export function gearBrief(s: Pick<SharedState, 'flags' | 'vitals'>, flagLabel: (f: Flag) => string, only?: readonly string[]): string | null {
  const items = gearForState(s).filter((g) => !only || only.includes(g.item));
  if (!items.length) return null;
  const findings = s.flags.filter((f) => GEAR_BY_FLAG[f]).map((f) => FINDING_NAME[f] ?? flagLabel(f).toLowerCase());
  let what = findings.length ? `${listText(findings)} reported` : 'Low SpO2';
  if (findings.length > 3) what = `${findings.length} findings reported`;
  what = what.replace(/^./, (c) => c.toUpperCase());
  const names = items.map((g) => SHORT_NAME[g.item] ?? g.item.toLowerCase());
  for (let k = names.length; k >= 1; k--) {
    const list = k === names.length ? listText(names) : `${names.slice(0, k).join(', ')} and the rest on the checklist`;
    const line = `${what} — prep the ${list}.`;
    if (line.length <= GEAR_BRIEF_MAX) return line;
  }
  return `${what} — gear prep list is on screen.`;
}

const SHORT_NAME: Record<string, string> = {
  'Cervical collar': 'collar',
  'Spine board': 'spine board',
  'Trauma dressings': 'trauma dressings',
  'Suction unit': 'suction',
  Oxygen: 'oxygen',
  BVM: 'BVM',
  AED: 'AED',
  Tourniquet: 'tourniquet',
  'IV fluids': 'IV fluids',
  'Air splint': 'air splint',
};

function listText(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
