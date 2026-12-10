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

/** "Head injury and not breathing reported — prep the collar, suction, BVM, AED and oxygen." */
export function gearBrief(s: Pick<SharedState, 'flags' | 'vitals'>, flagLabel: (f: Flag) => string, only?: readonly string[]): string | null {
  const items = gearForState(s).filter((g) => !only || only.includes(g.item));
  if (!items.length) return null;
  const findings = s.flags.filter((f) => GEAR_BY_FLAG[f]).map((f) => flagLabel(f).toLowerCase());
  const what = findings.length ? `${listText(findings).replace(/^./, (c) => c.toUpperCase())} reported` : 'Low SpO2';
  const names = items.map((g) => SHORT_NAME[g.item] ?? g.item.toLowerCase());
  return `${what} — prep the ${listText(names)}.`;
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
