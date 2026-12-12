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
/** Spelling + display for common emergency drugs. Any other drug name is accepted too (OPEN_DRUG). */
const DRUGS: readonly Drug[] = [
  { key: 'mannitol', name: 'Mannitol', re: /\bmann?itol\b|मैनिटोल|मैनीटोल|मनिटोल/ },
  { key: 'metoprolol', name: 'Metoprolol', re: /\bmetopr?olol\b|मेटोप्रोलोल/ },
  { key: 'labetalol', name: 'Labetalol', re: /\blabetalol\b/ },
  { key: 'esmolol', name: 'Esmolol', re: /\besmolol\b/ },
  { key: 'levetiracetam', name: 'Levetiracetam', re: /\blevetiracetam\b|\bkeppra\b/ },
  { key: 'phenytoin', name: 'Phenytoin', re: /\bphenytoin\b|\beptoin\b|\bdilantin\b/ },
  { key: 'atropine', name: 'Atropine', re: /\batropine\b/ },
  { key: 'adrenaline', name: 'Adrenaline', re: /\badrenaline\b|\bepinephrine\b/ },
  { key: 'noradrenaline', name: 'Noradrenaline', re: /\bnoradrenaline\b|\bnorepinephrine\b/ },
  { key: 'fentanyl', name: 'Fentanyl', re: /\bfentanyl\b/ },
  { key: 'morphine', name: 'Morphine', re: /\bmorphine\b/ },
  { key: 'ketamine', name: 'Ketamine', re: /\bketamine\b/ },
  { key: 'midazolam', name: 'Midazolam', re: /\bmidazolam\b/ },
  { key: 'paracetamol', name: 'Paracetamol', re: /\bparacetamol\b|\bacetaminophen\b/ },
  { key: 'ceftriaxone', name: 'Ceftriaxone', re: /\bceftriaxone\b/ },
  { key: 'dexamethasone', name: 'Dexamethasone', re: /\bdexamethasone\b/ },
  { key: 'amiodarone', name: 'Amiodarone', re: /\bamiodarone\b/ },
  { key: 'calcium_gluconate', name: 'Calcium gluconate', re: /\bcalcium gluconate\b/ },
  { key: 'sodium_bicarbonate', name: 'Sodium bicarbonate', re: /\bsodium bicarb(?:onate)?\b/ },
  { key: 'magnesium', name: 'Magnesium sulphate', re: /\bmagnesium(?: sulph?f?ate)?\b/ },
  { key: 'hypertonic_saline', name: 'Hypertonic saline', re: /\bhypertonic saline\b|\b3 ?(?:%|percent) saline\b/ },
  { key: 'txa', name: 'Tranexamic acid (TXA)', re: /\btxa\b|\btranexamic\b/ },
  { key: 'normal_saline', name: 'Normal saline', re: /\bnormal saline\b|\bns\b|\b0\.9 ?(?:%|percent) saline\b/ },
  { key: 'ringer_lactate', name: "Ringer's lactate", re: /\bringer'?s?(?: lactate)?\b|\brl\b/ },
  { key: 'oxygen', name: 'Oxygen', re: /\boxygen\b|\bo2\b|ऑक्सीजन/ },
  { key: 'ondansetron', name: 'Ondansetron', re: /\bondansetron\b|\bzofran\b/ },
  { key: 'd5w', name: 'D5W (5% dextrose)', re: /\bd5w\b|\bd 5 w\b|\bdextrose\b/ },
];

/** "give / start / administer X", "X chalu karo", "X dijiye": any drug name the specialist says. */
const GIVE_VERB = /\b(?:give|start|administer|begin|push|load|infuse|run|commence)\s+(?:(?:him|her|the patient|patient|them|some|a|an|the)\s+){0,2}(?:iv\s+)?([a-z][a-z-]{3,})\b/;
const GIVE_AFTER = /\b([a-z][a-z-]{3,})\s+(?:chalu|shuru|de do|dijiye|dena|do|lagao|start karo)\b/;
/** Words that are never a drug name after "give / start". */
const NOT_A_DRUG = new Set([
  'some', 'more', 'them', 'this', 'that', 'what', 'drip', 'drips', 'fluid', 'fluids', 'dose', 'rate', 'kind', 'type', 'the', 'him', 'her', 'patient', 'immediately', 'right',
  'cpr', 'compressions', 'pressure', 'line', 'access', 'with', 'from', 'after', 'before', 'again', 'oxygen', 'order', 'orders', 'treatment', 'drug', 'drugs', 'medicine', 'medication',
  'nothing', 'anything', 'everything', 'about', 'only', 'also', 'just', 'here', 'there', 'transport', 'transfer', 'moving', 'monitoring', 'please', 'karo', 'abhi', 'nahi', 'mat',
  'strong', 'mild', 'good', 'enough', 'something', 'stuff', 'medicines', 'meds', 'support', 'care', 'attention', 'priority', 'them', 'they', 'those', 'these', 'their', 'ambulance', 'crew',
  // Never a drug name: a live Hub sent "Give · dose to confirm by phone" and "Advisory".
  'give', 'gives', 'giving', 'advisory', 'advice', 'painkiller', 'painkillers', 'injection', 'injections', 'tablet', 'tablets', 'patients',
]);
/** A word that is never a drug name ("give", "advisory", "medicine", "painkiller", "patient"...). */
export const isNonDrugWord = (word: string): boolean => NOT_A_DRUG.has(word.trim().toLowerCase());
const titleCase = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

/** The drug a clause orders: a known one, else any name after "give / start / administer". */
function drugIn(c: string): Drug | null {
  const known = DRUGS.find((d) => d.re.test(c));
  if (known) return known;
  const m = GIVE_VERB.exec(c) ?? GIVE_AFTER.exec(c);
  const word = m?.[1];
  if (!word || NOT_A_DRUG.has(word) || AVOID_WORD.test(word)) return null;
  return { key: word, name: titleCase(word), re: new RegExp(`\\b${word}\\b`) };
}
const AVOID_WORD = /^(?:avoid|stop|withhold|never|not|dont)$/;

/** Do-not-give vocabulary: key -> display + what it covers. */
const DONT: ReadonlyArray<{ key: string; text: string; re: RegExp; covers: readonly string[] }> = [
  { key: 'hypotonic', text: 'NO hypotonic fluids (D5W)', re: /\bhypotonic\b|\bd5w\b|\bd 5 w\b|\bdextrose\b/, covers: ['d5w'] },
  { key: 'nasal_intubation', text: 'NO nasal intubation', re: /\bnasal (?:intubation|tube|airway)\b|\bnasotracheal\b|\bng tube\b|\bnasogastric\b/, covers: [] },
  { key: 'nsaid', text: 'NO NSAIDs', re: /\bnsaids?\b|\bibuprofen\b|\bdiclofenac\b|\baspirin\b/, covers: [] },
  { key: 'sedative', text: 'NO sedatives', re: /\bsedatives?\b|\bsedation\b|\bmidazolam\b|\bdiazepam\b|\bbenzo(?:diazepine)?s?\b/, covers: [] },
  { key: 'hypotension', text: 'NO hypotension (keep SBP up)', re: /\bhypotension\b/, covers: [] },
  { key: 'npo', text: 'No oral medication (NPO)', re: /\b(?:not|no|nothing)\s+(?:by\s+)?(?:oral(?:ly)?|by mouth)\b|\bnil (?:by|per) (?:mouth|os)\b|\bnpo\b|\bnothing per oral\b/, covers: [] },
];
const NPO = DONT.find((d) => d.key === 'npo')!;

/** Drug classes a bare "no X" may name ("no antibiotics", "no steroids"). */
const DRUG_CLASS = /^(?:antibiotics?|steroids?|opioids?|sedatives?|nsaids?|anticoagulants?|blood thinners?|painkillers?|analgesics?|vasopressors?|beta blockers?|diuretics?|dextrose|glucose|sugar|insulin|heparin|aspirin|fluids?|crystalloids?|colloids?)$/;
/** The thing a do-not-give is about, trimmed ("do not give any kind of antibiotic yet because ..."). */
function avoidObject(c: string): string | null {
  const hindi = /(?:^|\s)((?:[a-z0-9-]+\s){0,2}[a-z0-9-]+)\s+(?:mat|मत)\s+(?:dena|dijiye|do|dein|dena hai|दीजिए|देना|दो|दें)\b/.exec(c);
  const eng =
    /\b(?:do not|don ?t|dont|never|avoid|avoiding|withhold|no need (?:of|for)|contraindicated[:]?)\s+(?:give|use|start|administer|giving|using|starting)?\s*(.+)$/.exec(c) ??
    /\b(?:to )?not\s+(?:to\s+)?(?:give|use|start|administer)\s+(.+)$/.exec(c);
  const no = /^(?:and\s+)?no\s+(.+)$/.exec(c);
  let raw = (eng?.[1] ?? hindi?.[1] ?? no?.[1] ?? '').trim();
  if (!raw) return null;
  raw = raw
    .split(/\s+(?:because|as|since|till|until|unless|for now|right now|at all|abhi|kyunki|kyonki|for the|in this|to this|to the patient|to him|to her)\b/)[0]
    .replace(/^(?:give|use|giving|using)\s+/, '')
    .replace(/^(?:any\s+kind\s+of|any\s+type\s+of|any\s+sort\s+of|any|the|a|an|some|kind of|type of)\s+/g, '')
    .replace(/^(?:any\s+kind\s+of|any|the)\s+/, '')
    .replace(/\s+(?:yet|now|please|here|today|ok|okay)$/g, '')
    .trim();
  const words = raw.split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 4 || /\d/.test(raw)) return null;
  // A bare "no X" only for a drug or drug class ("no response", "no pulse" are findings).
  if (!eng && !hindi && !(DRUG_CLASS.test(raw) || DRUGS.some((d) => d.re.test(raw)))) return null;
  if (/^(?:it|that|this|them|him|her|anything|nothing|worry|panic|move|moving|delay|wait|waste|stop)$/.test(words[0])) return null;
  return raw;
}
const plural = (w: string) => (/^(?:antibiotic|steroid|opioid|sedative|nsaid|anticoagulant|painkiller|analgesic|vasopressor|diuretic|beta blocker|crystalloid|colloid)$/.test(w) ? `${w}s` : w);
const dontText = (raw: string) => `NO ${plural(raw).replace(/\bnsaids\b/, 'NSAIDs')}`;
const slug = (raw: string) => plural(raw).replace(/[^a-z0-9]+/g, '_');

const AVOID = /\b(?:avoid|avoiding|no|not|never|don ?t|do not|dont|stop|withhold|contraindicated|strictly avoid|without|mat|nahi dena|na dein)\b|मत|न दें|नहीं देना|ना दें/;
const NUM = '(\\d+(?:\\.\\d+)?)';

/**
 * Speech-to-text spellings of known drugs ("Metabolo" was saved as a new drug in a live test):
 * explicit aliases, then a small edit-distance match on whole words.
 */
const DRUG_ALIASES: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:meta ?b?olo(?:l)?|metabolol|meta ?prolol|metro ?prolol|meto ?prolo|metoprol|metroprolo|metaprolo|matoprolol|metoprolo)\b/g, 'metoprolol'],
  [/\bmanitol\b|\bmannitole?\b|\bmani tol\b/g, 'mannitol'],
  [/\blevitiracetam\b|\blevetiracetum\b/g, 'levetiracetam'],
  [/\bphenytoine?\b|\bphenitoin\b/g, 'phenytoin'],
  [/\bondensetron\b|\bondansetrone\b/g, 'ondansetron'],
  [/\btranexamic acid\b/g, 'tranexamic'],
];
/** Canonical names a misheard word may be corrected to (edit distance, >= 7 letters only). */
const FUZZY_NAMES = ['metoprolol', 'mannitol', 'labetalol', 'levetiracetam', 'phenytoin', 'atropine', 'adrenaline', 'noradrenaline', 'midazolam', 'paracetamol', 'ceftriaxone', 'dexamethasone', 'amiodarone', 'ondansetron', 'tranexamic', 'fentanyl', 'ketamine', 'morphine', 'esmolol'];
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
function fuzzyDrugWord(w: string): string {
  if (w.length < 7 || FUZZY_NAMES.includes(w)) return w;
  for (const name of FUZZY_NAMES) if (Math.abs(name.length - w.length) <= 2 && editDistance(w, name) <= 2) return name;
  return w;
}
/** Spoken hedges that carry no order content ("basically", "something like that", "around"). */
const HEDGES = /\b(?:basically|something like that|or something|something|approximately|approx|roughly|around|about|i think|i guess|maybe|perhaps|kind of|sort of|like|just|actually|you know|please)\b/g;

/** Plain text for parsing: lower case, Hindi / English number words -> digits, "%" kept, commas as clause breaks. */
export function normalizeOrderText(raw: string): string {
  let pre = raw.toLowerCase().replace(/[’']/g, '');
  for (const [re, to] of DRUG_ALIASES) pre = pre.replace(re, to);
  pre = pre.replace(/[a-z]{7,}/g, fuzzyDrugWord).replace(HEDGES, ' ');
  return wordsToDigits(
    pre
      .replace(/[;:!?()"“”‘’]/g, ' ')
      .replace(/,/g, ' , ')
      .replace(/\s+/g, ' ')
      .trim()
      // "do" is also Hindi for 2: never in "do not" / "don't" or the verb "kar do", "de do".
      .replace(/\bdo not\b|\bdont\b/g, 'dont')
      .replace(/\b(kar|de|laga|lagao|chalu kar|shuru kar|start kar|bhej)\s+do\b/g, '$1 dijiye'),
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

/** Leg raise / spinal immobilisation, as said ("elevate leg perpendicular to the ground", "do not move spinal"). */
const LEG_RAISE = /\b(?:elevat\w*|rais\w*|lift\w*|keep|put)\b.*\blegs?\b|\blegs?\b.*\b(?:up|upar|elevat\w*|rais\w*|perpendicular|90|vertical|straight up)\b|\bpassive leg raise\b|पैर.*(?:ऊपर|उठा)|\bpair\b.*\b(?:upar|utha\w*)\b/;
const SPINE_HOLD = /\bspin(?:e|al)\b.*\b(?:immobili[sz]\w*|precaution\w*|board|protect\w*|stable|still|hold)\b|\b(?:immobili[sz]\w*|log ?roll)\b|\b(?:dont|never|no)\s+(?:move|moving|shift|turn|twist)\b.*\b(?:spine|spinal|neck|body|patient|him|her|back)?|\bspinal\b|रीढ़|गर्दन मत हिला/;
function positionOrder(c: string): ParsedOrder | null {
  if (LEG_RAISE.test(c) && !/\b(?:dont|never|no|avoid)\b.*\blegs?\b/.test(c)) return { key: 'leg_raise', text: 'Elevate legs (passive leg raise)' };
  if (SPINE_HOLD.test(c)) return { key: 'spinal_immobilisation', text: 'Strict spinal immobilisation — log-roll only' };
  return null;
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
    if (next && drugIn(c) && !DOSE.test(c) && DOSE.test(next) && !drugIn(next) && !AVOID.test(next)) {
      c = `${c} ${next}`;
      i += 1;
    }
    // Positioning / immobilisation orders come first: "do not move the spine" is an ORDER (strict
    // spinal immobilisation), never a do-not-give, and "leg perpendicular" after "no antibiotics"
    // must not inherit the avoid cue (a live parse produced "NO leg perpendicular").
    // "not oral" / "nothing by mouth" / "NPO": a contraindication even without an avoid word.
    if (NPO.re.test(c)) {
      addDont({ key: NPO.key, text: NPO.text });
      avoiding = false;
      continue;
    }
    const position = positionOrder(c);
    if (position) {
      addOrder(position);
      avoiding = false;
      continue;
    }
    // "avoid D5W or nasal intubation": the avoid cue carries over to "or ..." items in the same clause.
    // "avoid D5W and nasal intubation": a short item right after a do-not-give keeps the cue.
    const carried = avoiding && (/^(?:or|ya|nor)\b/.test(c) || (c.split(' ').length <= 3 && !DOSE.test(c) && !/\b(?:give|start|keep|elevate|maintain)\b/.test(c)));
    const avoid = AVOID.test(c) || carried;
    if (avoid) {
      let hit = false;
      for (const d of DONT) if (d.re.test(c)) (addDont({ key: d.key, text: d.text }), (hit = true));
      // Anything else the specialist says not to give: "do not give any kind of antibiotic yet".
      const obj = hit ? null : avoidObject(carried && !AVOID.test(c) ? `avoid ${c.replace(/^(?:or|ya|nor)\s+/, '')}` : c);
      if (obj) (addDont({ key: slug(obj), text: dontText(obj) }), (hit = true));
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
    const d = drugIn(c);
    if (d && d.key !== 'd5w') {
      const { line, repeat } = drugLine(d, c);
      if (line) addOrder({ key: d.key, text: line });
      if (repeat) out.needsRepeat.push(repeat);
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
    const asSaid = kind === 'dont' ? (AVOID.test(normalizeOrderText(line)) ? line : `avoid ${line}`) : /^\s*(?:give|start|administer)\b/i.test(line) ? line : `give ${line}`;
    const p = parseSpecialistNote(asSaid);
    const items = kind === 'dont' ? p.dont : p.orders;
    // The drug / thing must have been SAID - the AI never adds one.
    const heard = normalizeOrderText(utterance);
    const grounded = items.filter((it) => {
      const word = it.text.replace(/^NO\s+/, '').split(/[\s(—%]/)[0].toLowerCase().replace(/s$/, '');
      return word.length < 3 || heard.includes(word) || (it.key in KEY_ALIASES && KEY_ALIASES[it.key].test(heard));
    });
    if (grounded.length) kept.push(...grounded);
    else rejected.push(line);
  }
  return { kept, rejected };
}

/** Known items whose spoken form differs from the display word ("TXA" for tranexamic acid...). */
const KEY_ALIASES: Record<string, RegExp> = Object.fromEntries([...DRUGS.map((d) => [d.key, d.re] as const), ...DONT.map((d) => [d.key, d.re] as const), ['head_elevation', /\bhead\b|सिर|\bsir\b/], ['spo2_target', /\bspo2\b|saturation/], ['leg_raise', /\blegs?\b|पैर|\bpair\b/], ['spinal_immobilisation', /\bspin|\bmove\b|immobili|log ?roll|रीढ़/]]);

/** The utterance reads like an order (verb, drug, dose or a do-not-give) - not a question. */
export function looksLikeOrder(raw: string): boolean {
  const t = normalizeOrderText(raw);
  return Boolean(DOSE.test(t) || AVOID.test(t) || DRUGS.some((d) => d.re.test(t)) || GIVE_VERB.test(t) || GIVE_AFTER.test(t) || /\bhead\b.*\b(?:up|elevat)/.test(t) || positionOrder(t));
}

// ---------------------------------------------------------------- clinical caution (never blocks)

const BETA_BLOCKERS = new Set(['metoprolol', 'labetalol', 'esmolol']);
const SEDATING = new Set(['midazolam', 'fentanyl', 'morphine', 'ketamine', 'propofol', 'diazepam', 'lorazepam']);

/**
 * A short caution shown next to an order on the Hub and EMT cards - the order is still sent:
 * a beta-blocker with SBP < 110 or after CPR, a sedating drug with GCS <= 8.
 */
export function orderCaution(key: string, ctx: { sbp?: number; dbp?: number; gcs?: number | null; afterCpr?: boolean; headInjury?: boolean }): string | null {
  if (key === 'leg_raise' && ctx.headInjury) return 'Head injury — leg raise can raise ICP; confirm';
  if (BETA_BLOCKERS.has(key) && ((ctx.sbp !== undefined && ctx.sbp < 110) || ctx.afterCpr)) {
    const bp = ctx.sbp !== undefined ? `BP ${ctx.sbp}${ctx.dbp !== undefined ? `/${ctx.dbp}` : ''}` : 'post-arrest';
    return `${bp}${ctx.sbp !== undefined && ctx.afterCpr ? ' after CPR' : ''} — beta-blocker can drop pressure; confirm`;
  }
  if (SEDATING.has(key) && ctx.gcs !== null && ctx.gcs !== undefined && ctx.gcs <= 8) return `GCS ${ctx.gcs} — sedation risks the airway; confirm`;
  return null;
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
  orders: Array<{ id: string; key: string; text: string; caution?: string | null }>;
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
    const fresh: SpecialistOrder = { id: o.id, noteId: note.noteId, by: note.by, specialistId: note.specialistId, at: note.at, text: o.text, key: o.key, status: 'new', ...(o.caution ? { caution: o.caution } : {}) };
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
