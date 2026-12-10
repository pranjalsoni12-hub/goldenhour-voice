import type { DoNotGive, SpecialistOrder } from '../types';
import { wordsToDigits } from './numbers';

/**
 * Doctor's Hub orders - deterministic and number-safe. A specialist's voice note / text becomes:
 *  - orders: drug + concentration + route + rate exactly as said, or a measure (head elevation,
 *    SpO2 target);
 *  - do-not-give warnings ("avoid D5W", "no nasal intubation", "NSAIDs mat dijiye");
 *  - needsRepeat: an item whose number is missing or outside a sane range - it is HELD, never sent.
 * The AI's extraction is only accepted where every number it gives was actually spoken.
 */

export interface ParsedOrder {
  key: string;
  text: string;
}
export interface ParsedNote {
  orders: ParsedOrder[];
  dont: ParsedOrder[];
  needsRepeat: string[];
}

interface Drug {
  key: string;
  name: string;
  re: RegExp;
}
const DRUGS: readonly Drug[] = [
  { key: 'mannitol', name: 'Mannitol', re: /\bmann?itol\b|मैनिटोल|मैनीटोल|मनिटोल/ },
  { key: 'hypertonic_saline', name: 'Hypertonic saline', re: /\bhypertonic saline\b|\b3 ?(?:%|percent) saline\b/ },
  { key: 'txa', name: 'Tranexamic acid (TXA)', re: /\btxa\b|\btranexamic\b/ },
  { key: 'normal_saline', name: 'Normal saline', re: /\bnormal saline\b|\bns\b|\b0\.9 ?(?:%|percent) saline\b/ },
  { key: 'ringer_lactate', name: "Ringer's lactate", re: /\bringer'?s?(?: lactate)?\b|\brl\b/ },
  { key: 'oxygen', name: 'Oxygen', re: /\boxygen\b|\bo2\b|ऑक्सीजन/ },
  { key: 'ondansetron', name: 'Ondansetron', re: /\bondansetron\b|\bzofran\b/ },
  { key: 'd5w', name: 'D5W (5% dextrose)', re: /\bd5w\b|\bd 5 w\b|\bdextrose\b/ },
];

/** Do-not-give vocabulary: key -> display + what it covers. */
const DONT: ReadonlyArray<{ key: string; text: string; re: RegExp; covers: readonly string[] }> = [
  { key: 'hypotonic', text: 'NO hypotonic fluids (D5W)', re: /\bhypotonic\b|\bd5w\b|\bd 5 w\b|\bdextrose\b/, covers: ['d5w'] },
  { key: 'nasal_intubation', text: 'NO nasal intubation', re: /\bnasal (?:intubation|tube|airway)\b|\bnasotracheal\b|\bng tube\b|\bnasogastric\b/, covers: [] },
  { key: 'nsaid', text: 'NO NSAIDs', re: /\bnsaids?\b|\bibuprofen\b|\bdiclofenac\b|\baspirin\b/, covers: [] },
  { key: 'sedative', text: 'NO sedatives', re: /\bsedatives?\b|\bsedation\b|\bmidazolam\b|\bdiazepam\b|\bbenzo(?:diazepine)?s?\b/, covers: [] },
  { key: 'hypotension', text: 'NO hypotension (keep SBP up)', re: /\bhypotension\b/, covers: [] },
];

const AVOID = /\b(?:avoid|avoiding|no|not|never|don ?t|do not|dont|stop|withhold|contraindicated|strictly avoid|without|mat|nahi dena|na dein)\b|मत|न दें|नहीं देना|ना दें/;
const NUM = '(\\d+(?:\\.\\d+)?)';

/** Plain text for parsing: lower case, Hindi / English number words -> digits, "%" kept, commas as clause breaks. */
export function normalizeOrderText(raw: string): string {
  return wordsToDigits(
    raw
      .toLowerCase()
      .replace(/[;:!?()"“”‘’]/g, ' ')
      .replace(/,/g, ' , ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
    .replace(/(\d)\s*(?:percent|pratishat|प्रतिशत)\b/g, '$1%')
    .replace(/\s+/g, ' ');
}

/** Every number in a text ("20–30" -> 20, 30). */
export const numbersIn = (t: string) => (normalizeOrderText(t).match(/\d+(?:\.\d+)?/g) ?? []).map(Number);

/** Clauses: commas, sentence ends, "and", "also", "then" (keeps "20 to 30" together). */
function clauses(t: string): string[] {
  return t
    .split(/\s*,\s*|(?<!\d)\.(?!\d)|\s+(?:and|also|then|aur|plus|as well as)\s+/)
    .map((c) => c.trim())
    .filter(Boolean);
}

const UNIT = '(drops?\\s*(?:per|a|\\/)\\s*min(?:ute)?|dpm|ml\\s*(?:per|\\/)\\s*(?:hr|hour)|(?:l|litres?|liters?)\\s*(?:per|\\/)\\s*min(?:ute)?|g\\s*\\/\\s*kg|(?:grams?|gm)\\s+per\\s+kg|mg|gm|grams?|g|ml)\\b';
const DOSE = new RegExp(`${NUM}(?:\\s*(?:to|-|–|se|or)\\s*${NUM})?\\s*${UNIT}`);
const unitLabel = (u: string) =>
  /drop|dpm/.test(u) ? 'drops/min' : /ml\s*(?:per|\/)/.test(u) ? 'ml/hr' : /^(?:l|lit)/.test(u) ? 'L/min' : /kg/.test(u) ? 'g/kg' : u === 'mg' ? 'mg' : u === 'ml' ? 'ml' : 'g';

function drugLine(drug: Drug, c: string): { line: string | null; repeat?: string } {
  const conc = new RegExp(`${NUM}\\s*%`).exec(c);
  const route = /\b(?:iv|intravenous)\b/.test(c) ? (/\b(?:drip|infusion)\b/.test(c) ? 'IV drip' : /\bbolus\b/.test(c) ? 'IV bolus' : 'IV') : /\b(?:oral|by mouth)\b/.test(c) ? 'oral' : /\b(?:mask|nrbm|non rebreather)\b/.test(c) ? 'by mask' : /\b(?:drip|infusion)\b/.test(c) ? 'drip' : '';
  // The dose / rate is a number glued to its unit ("20 to 30 drops per minute", "1 g") - never
  // just "the last number" (that would turn "1 g over 10 minutes" into 10 g).
  const d = DOSE.exec(c);
  const over = /\bover\s+(\d+)\s*(?:min(?:ute)?s?)\b/.exec(c);
  const parts = [drug.name, conc ? `${conc[1]}%` : '', route].filter(Boolean).join(' ');
  if (!d) {
    // Oxygen may be ordered without a flow; any drug needs its dose or rate said.
    return drug.key === 'oxygen' ? { line: parts } : { line: null, repeat: `the ${drug.name} dose or rate` };
  }
  const lo = Number(d[1]);
  const hi = d[2] ? Number(d[2]) : lo;
  const unit = unitLabel(d[3]);
  // Sanity: a rate outside a plausible range is held for confirmation, never sent.
  if (unit === 'drops/min' && (lo < 5 || hi > 120 || lo > hi)) return { line: null, repeat: `the ${drug.name} rate` };
  if (unit === 'L/min' && (hi < 1 || hi > 15)) return { line: null, repeat: `the ${drug.name} flow` };
  const value = d[2] ? `${d[1]}–${d[2]}` : d[1];
  return { line: `${parts} — ${value} ${unit}${over ? ` over ${over[1]} min` : ''}` };
}

/** Parse one specialist note. */
export function parseSpecialistNote(raw: string): ParsedNote {
  const t = normalizeOrderText(raw);
  const out: ParsedNote = { orders: [], dont: [], needsRepeat: [] };
  const addOrder = (o: ParsedOrder) => !out.orders.some((x) => x.key === o.key) && out.orders.push(o);
  const addDont = (o: ParsedOrder) => !out.dont.some((x) => x.key === o.key) && out.dont.push(o);
  let avoiding = false;
  const list = clauses(t);
  for (let i = 0; i < list.length; i++) {
    let c = list[i];
    // "Mannitol 20% IV chalu karo, 20 se 30 drops per minute": the rate may follow in the next clause.
    const next = list[i + 1];
    if (next && DRUGS.some((d) => d.re.test(c)) && !DOSE.test(c) && DOSE.test(next) && !DRUGS.some((d) => d.re.test(next))) {
      c = `${c} ${next}`;
      i += 1;
    }
    // "avoid D5W or nasal intubation": the avoid cue carries over to "or ..." items in the same clause.
    const avoid = AVOID.test(c) || (avoiding && /^(?:or|ya|nor)\b/.test(c));
    if (avoid) {
      let hit = false;
      for (const d of DONT) if (d.re.test(c)) (addDont({ key: d.key, text: d.text }), (hit = true));
      avoiding = hit;
      if (hit) continue;
    } else avoiding = false;
    // Head elevation: "head up 30 degrees", "elevate the head 30°", "sir 30 degree upar".
    if (/\bhead\b.*\b(?:up|elevat\w*|raise\w*|end)\b|\belevat\w*\b.*\bhead\b|\b(?:sir|sar)\b.*\b(?:upar|utha\w*)\b|सिर.*(?:ऊपर|उठा)/.test(c)) {
      const deg = /(\d{1,2})\s*(?:°|degrees?|deg|डिग्री)/.exec(c);
      if (deg && (Number(deg[1]) < 15 || Number(deg[1]) > 45)) out.needsRepeat.push('the head elevation angle');
      else addOrder({ key: 'head_elevation', text: deg ? `Elevate head ${deg[1]}°` : 'Elevate head of the stretcher' });
      continue;
    }
    // SpO2 target: "maintain SpO2 above 94", "SpO2 > 94 rakhiye".
    const sat = /\bspo2\b.*?(?:above|over|more than|greater than|at least|>|≥|upar)\s*(\d{2,3})|(?:maintain|keep).*?\bspo2\b.*?(\d{2,3})/.exec(c);
    if (sat) {
      const n = Number(sat[1] ?? sat[2]);
      if (n < 88 || n > 100) out.needsRepeat.push('the SpO2 target');
      else addOrder({ key: 'spo2_target', text: `Maintain SpO2 > ${n}%` });
      continue;
    }
    for (const d of DRUGS) {
      if (!d.re.test(c) || d.key === 'd5w') continue;
      const { line, repeat } = drugLine(d, c);
      if (line) addOrder({ key: d.key, text: line });
      if (repeat) out.needsRepeat.push(repeat);
      break;
    }
  }
  return out;
}

/**
 * The AI's extracted lines, kept only where every number was actually spoken (and the drug or
 * measure is one the deterministic parser can name). Returns the parsed lines + rejected ones.
 */
export function groundAiLines(utterance: string, lines: readonly string[] = [], kind: 'order' | 'dont' = 'order'): { kept: ParsedOrder[]; rejected: string[] } {
  const said = new Set(numbersIn(utterance));
  const kept: ParsedOrder[] = [];
  const rejected: string[] = [];
  for (const line of lines) {
    const nums = numbersIn(line);
    if (nums.some((n) => !said.has(n))) {
      rejected.push(line);
      continue;
    }
    const p = parseSpecialistNote(kind === 'dont' && !AVOID.test(normalizeOrderText(line)) ? `avoid ${line}` : line);
    const items = kind === 'dont' ? p.dont : p.orders;
    if (items.length) kept.push(...items);
    else rejected.push(line);
  }
  return { kept, rejected };
}

/** Deterministic parse first; AI-only items join it when grounded. */
export function mergeParsed(det: ParsedNote, ai?: { orders?: string[]; contraindications?: string[] }, utterance = ''): ParsedNote {
  const out: ParsedNote = { orders: [...det.orders], dont: [...det.dont], needsRepeat: [...det.needsRepeat] };
  if (!ai) return out;
  for (const o of groundAiLines(utterance, ai.orders, 'order').kept) if (!out.orders.some((x) => x.key === o.key)) out.orders.push(o);
  for (const d of groundAiLines(utterance, ai.contraindications, 'dont').kept) if (!out.dont.some((x) => x.key === d.key)) out.dont.push(d);
  return out;
}

// ---------------------------------------------------------------- shared-state merge

export interface IncomingNote {
  noteId: string;
  by: string;
  specialistId: string;
  at: number;
  orders: Array<{ id: string; key: string; text: string }>;
  dont: Array<{ id: string; key: string; text: string }>;
}

const coveredBy = (dontKey: string) => DONT.find((d) => d.key === dontKey)?.covers ?? [];

/**
 * Add a specialist note to the live orders:
 *  - the same specialist re-ordering the same drug / measure supersedes their earlier order;
 *  - a different specialist ordering it differently -> both CONFLICT;
 *  - an order that a standing do-not-give covers (D5W vs "no hypotonic fluids") -> CONFLICT.
 */
export function mergeOrders(orders: readonly SpecialistOrder[], dont: readonly DoNotGive[], note: IncomingNote): { orders: SpecialistOrder[]; dont: DoNotGive[] } {
  let next = orders.map((o) => ({ ...o }));
  const nextDont = [...dont];
  for (const d of note.dont) if (!nextDont.some((x) => x.key === d.key)) nextDont.push({ id: d.id, noteId: note.noteId, by: note.by, at: note.at, text: d.text, key: d.key });
  for (const o of note.orders) {
    const fresh: SpecialistOrder = { id: o.id, noteId: note.noteId, by: note.by, specialistId: note.specialistId, at: note.at, text: o.text, key: o.key, status: 'new' };
    for (const prev of next) {
      if (prev.key !== o.key || prev.status === 'superseded') continue;
      if (prev.specialistId === note.specialistId) prev.status = 'superseded';
      else if (prev.text !== o.text) {
        prev.status = 'conflict';
        prev.conflictWith = fresh.id;
        fresh.status = 'conflict';
        fresh.conflictWith = prev.id;
      } else prev.status = 'superseded'; // same order from a colleague: one line is enough
    }
    const banned = nextDont.find((d) => coveredBy(d.key).includes(o.key));
    if (banned) {
      fresh.status = 'conflict';
      fresh.conflictWith = banned.id;
    }
    next.push(fresh);
  }
  // A new do-not-give against an order already sent.
  for (const d of nextDont) for (const o of next) if (o.status !== 'superseded' && coveredBy(d.key).includes(o.key)) (o.status = 'conflict'), (o.conflictWith = d.id);
  next = next.slice(-30);
  return { orders: next, dont: nextDont };
}

export const activeOrders = (orders: readonly SpecialistOrder[]) => orders.filter((o) => o.status !== 'superseded');
export const hasConflict = (orders: readonly SpecialistOrder[]) => orders.some((o) => o.status === 'conflict');

/** "Mannitol 20% IV drip — 20–30 drops/min" spoken: "Mannitol 20% IV drip, 20 to 30 drops a minute". */
export function spokenOrder(text: string): string {
  // Measures read as instructions mid-sentence: "elevate head 30 degrees", "maintain SpO2 above 94".
  return text
    .replace(/^(Elevate|Maintain)\b/, (w) => w.toLowerCase())
    .replace(/SpO2 > (\d+)%/, 'SpO2 above $1').replace(/\s*—\s*/g, ', ').replace(/(\d)–(\d)/g, '$1 to $2').replace(/drops\/min/g, 'drops a minute').replace(/L\/min/g, 'litres a minute').replace(/ml\/hr/g, 'ml an hour').replace(/°/g, ' degrees');
}
