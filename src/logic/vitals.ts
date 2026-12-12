import type { AbcdeLetter, NumericVitalKey, Trend, TrendKey, VitalKey, VitalsValues } from '../types';
import { gcsTotal, parseGcs } from './gcs';
import { wordsToDigits } from './numbers';

/** Accepted ranges. Values outside are rejected ("Dobara boliye") and never saved. */
export const VITAL_RANGES: Record<NumericVitalKey, readonly [number, number]> = {
  spo2: [50, 100],
  sbp: [40, 250],
  rr: [0, 60],
  dbp: [20, 200],
  hr: [20, 250],
};

export const VITAL_LABEL: Record<VitalKey, string> = {
  airway: 'Airway',
  spo2: 'SpO2',
  sbp: 'SBP',
  dbp: 'DBP',
  rr: 'RR',
  hr: 'HR',
  gcsE: 'GCS-E',
  gcsV: 'GCS-V',
  gcsM: 'GCS-M',
  gcs: 'GCS',
};

/**
 * Chrome glues the "2" of SpO2 onto the reading: "SpO2 90" arrives as "Spo 290", "SPO 294",
 * "spo2100". Split it back - only when the remainder is a real saturation (50-100), so
 * "spo2 2" or a pressure is never touched.
 */
export function rejoinSpo2(t: string): string {
  return t.replace(/\bs ?p ?[o0] ?2 ?(\d{2,3})\b/g, (whole, digits: string) => {
    const n = Number(digits);
    return n >= 50 && n <= 100 ? `spo2 ${n}` : whole;
  });
}

/** Lowercase, strip punctuation, convert number words, unify vital aliases. */
export function normalizeEmtText(raw: string): string {
  let t = raw.toLowerCase();
  t = t.replace(/(\d)\s*\/\s*(\d)/g, '$1 by $2');
  t = t.replace(/%/g, ' percent ');
  t = t.replace(/[,.;:!?()"“”‘’']/g, ' ').replace(/[-–—।]/g, ' ');
  t = t.replace(/एयरवे|एयर वे/g, 'airway');
  t = t.replace(/\s+/g, ' ').trim();
  t = wordsToDigits(t);
  t = rejoinSpo2(t);
  t = t.replace(/\bs ?p ?o ?2\b|\bsp ?0 ?2\b/g, 'spo2');
  t = t.replace(/\b(?:oxygen saturation|o2 saturation|o2 sats?|saturation|sats)\b/g, 'spo2');
  t = t.replace(/\b(?:blood pressure|b p)\b/g, 'bp');
  t = t.replace(/\b(?:respiratory rate|respiration rate|resp rate|respirations?|breathing rate|resps|r r|are are)\b/g, 'rr');
  t = t.replace(/\b(?:heart rate|heart ?beat|pulse rate|pulse|h r|dil ki dhadkan|dhadkan)\b/g, 'hr');
  return t.replace(/\s+/g, ' ').trim();
}

const FILL = '(?:\\s+(?:is|of|at|hai|was|level|reading|around|about|approx))*';
const SPO2_RE = new RegExp(`\\bspo2${FILL}\\s+(\\d{1,3})\\b`);
const BP_RE = new RegExp(`\\bbp${FILL}\\s+(\\d{1,3})(?:\\s+(?:by|over|upon|on|bata|slash)\\s+(\\d{1,3}))?\\b`);
const RR_RE = new RegExp(`\\brr${FILL}\\s+(\\d{1,3})\\b`);
const HR_RE = new RegExp(`\\bhr${FILL}\\s+(\\d{1,3})\\b`);

const COLLAR_RE =
  /\b(?:c )?collar\s+(?:is\s+)?(?:on|applied|placed|fitted|in place|lagaya|laga)\b|\b(?:applied|placed|put)\s+(?:a\s+)?(?:c )?collar\b/;
const AIRWAY_OK_RE = /\bairway\s+(?:is\s+)?(?:clear|patent|open|maintained)\b/;
/**
 * Negation is checked FIRST (live test: "Airway clear नहीं है" was saved as "Airway patent"):
 * "airway clear nahi hai", "airway नहीं है", "airway is not clear / not working", "airway blocked",
 * "there is no airway working", "airway kaam nahi kar raha".
 */
export const AIRWAY_BAD_RE =
  /\bairway\s+(?:is\s+)?(?:blocked|obstructed|compromised|not clear|not (?:working|patent|open|maintained|ok|okay)|isn t (?:clear|working|patent|open)|nahi|nahin|band|block)\b|\bairway\s+(?:is\s+)?(?:clear|patent|open|maintained|theek|thik|ok|okay)\s+(?:hai\s+)?(?:nahi|nahin|not)\b|\bno airway\b|\bairway\s+(?:kaam\s+)?(?:nahi|nahin)\s+kar/;

const BP_PAIR_RE = /(\d{1,3})\s+(?:by|over|upon|on|bata|slash|बटा|बाय)\s+(\d{1,3})\b/;

/**
 * BP from the words after "bp": the first "X by Y" pair within the next dozen words wins - so
 * "BP is now 60 by 100" and "blood pressure is dropping rapidly, it is now 100, 60 by 100" (a
 * live test read neither) both find "60 by 100"; else the first number ("BP 90").
 */
function parseBp(t: string): { sbp: number; dbp?: number } | null {
  const at = t.search(/\bbp\b/);
  if (at < 0) return null;
  const tail = t.slice(at).split(' ').slice(0, 14).join(' ');
  const pair = BP_PAIR_RE.exec(tail);
  if (pair) return { sbp: Number(pair[1]), dbp: Number(pair[2]) };
  const one = BP_RE.exec(t) ?? /^bp(?:\s+[^\d\s]+){0,6}?\s+(\d{1,3})\b/.exec(tail);
  return one ? { sbp: Number(one[1]) } : null;
}

/** Parse an EMT utterance into raw (unvalidated) vitals. */
export function parseVitals(raw: string): VitalsValues {
  const t = normalizeEmtText(raw);
  const out: VitalsValues = {};

  const spo2 = SPO2_RE.exec(t);
  if (spo2) out.spo2 = Number(spo2[1]);

  const bp = parseBp(t);
  if (bp) {
    out.sbp = bp.sbp;
    if (bp.dbp !== undefined) out.dbp = bp.dbp;
  }

  const rr = RR_RE.exec(t);
  if (rr) out.rr = Number(rr[1]);

  const hr = HR_RE.exec(t);
  if (hr) out.hr = Number(hr[1]);

  const notes: string[] = [];
  if (COLLAR_RE.test(t)) notes.push('C-collar on');
  // "Airway clear नहीं है": the Hindi negation read in Latin script for the airway rules only.
  const airwayBad = AIRWAY_BAD_RE.test(t.replace(/नहीं|नही/g, 'nahi'));
  if (AIRWAY_OK_RE.test(t) && !airwayBad) notes.push('Airway patent');
  if (airwayBad) notes.push('Airway obstructed');
  if (notes.length) out.airway = notes.join(' · ');

  return { ...out, ...parseGcs(t) };
}

export interface RejectedVital {
  key: NumericVitalKey;
  value: number;
}

/** Split parsed vitals into in-range (to read back) and out-of-range (rejected). */
export function validateVitals(parsed: VitalsValues): { valid: VitalsValues; rejected: RejectedVital[]; invertedBp?: { sbp: number; dbp: number } } {
  const valid: VitalsValues = {};
  const rejected: RejectedVital[] = [];
  const inRange = (key: NumericVitalKey, v: number) => v >= VITAL_RANGES[key][0] && v <= VITAL_RANGES[key][1];

  for (const key of ['spo2', 'rr', 'hr'] as const) {
    const v = parsed[key];
    if (v === undefined) continue;
    if (inRange(key, v)) valid[key] = v;
    else rejected.push({ key, value: v });
  }

  // "BP 60 by 100" - the pair said the wrong way round: read back as 100 by 60 (the crew still
  // confirms), never "DBP 100 out of range" + "BP 60, confirm?" (two contradictory replies).
  let invertedBp: { sbp: number; dbp: number } | undefined;
  if (parsed.sbp !== undefined && parsed.dbp !== undefined && parsed.dbp > parsed.sbp && inRange('sbp', parsed.dbp) && inRange('dbp', parsed.sbp)) {
    invertedBp = { sbp: parsed.sbp, dbp: parsed.dbp }; // as said - the read-back names the correction
    parsed = { ...parsed, sbp: parsed.dbp, dbp: parsed.sbp };
  }
  if (parsed.sbp !== undefined) {
    if (inRange('sbp', parsed.sbp)) {
      valid.sbp = parsed.sbp;
      if (parsed.dbp !== undefined) {
        if (inRange('dbp', parsed.dbp) && parsed.dbp < parsed.sbp) valid.dbp = parsed.dbp;
        else rejected.push({ key: 'dbp', value: parsed.dbp });
      }
    } else {
      rejected.push({ key: 'sbp', value: parsed.sbp });
    }
  }

  if (parsed.airway) valid.airway = parsed.airway;
  if (parsed.gcsE !== undefined) valid.gcsE = parsed.gcsE;
  if (parsed.gcsV !== undefined) valid.gcsV = parsed.gcsV;
  if (parsed.gcsM !== undefined) valid.gcsM = parsed.gcsM;
  if (parsed.gcs !== undefined && parsed.gcs >= 3 && parsed.gcs <= 15) valid.gcs = parsed.gcs;

  return invertedBp ? { valid, rejected, invertedBp } : { valid, rejected };
}

/** "SpO2 90, BP 95 by 60, confirm?" */
export function readbackText(v: VitalsValues): string {
  const parts: string[] = [];
  if (v.airway) parts.push(v.airway.replace('C-collar on', 'Collar on'));
  if (v.spo2 !== undefined) parts.push(`SpO2 ${v.spo2}`);
  if (v.sbp !== undefined) parts.push(v.dbp !== undefined ? `BP ${v.sbp} by ${v.dbp}` : `BP ${v.sbp}`);
  if (v.rr !== undefined) parts.push(`RR ${v.rr}`);
  if (v.hr !== undefined) parts.push(`HR ${v.hr}`);
  const gcsParts = [
    v.gcsE !== undefined ? `E${v.gcsE}` : '',
    v.gcsV !== undefined ? `V${v.gcsV}` : '',
    v.gcsM !== undefined ? `M${v.gcsM}` : '',
  ].filter(Boolean);
  if (gcsParts.length) {
    const total = gcsTotal(v.gcsE, v.gcsV, v.gcsM);
    parts.push(total !== null ? `GCS ${gcsParts.join(' ')}, total ${total}` : `GCS ${gcsParts.join(' ')}`);
  } else if (v.gcs !== undefined) parts.push(`GCS ${v.gcs}`);
  return `${parts.join(', ')}, confirm?`;
}

/** Merge airway notes without duplicates: "C-collar on" + "Airway patent". */
export function mergeNotes(a: string | undefined, b: string | undefined): string | undefined {
  const all = [...(a ?? '').split(' · '), ...(b ?? '').split(' · ')].map((s) => s.trim()).filter(Boolean);
  const unique = Array.from(new Set(all));
  return unique.length ? unique.join(' · ') : undefined;
}

// ------------------------------------------------------------------ proactive EMT guidance

/** Natural English list: "A", "A and B", "A, B, and C". */
function naturalList(items: string[], oxford = true): string {
  if (items.length <= 1) return items.join('');
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}${oxford ? ',' : ''} and ${items[items.length - 1]}`;
}

/** Core WHO ABCDE items still missing from the CONFIRMED vitals, in ABCDE order. */
export function missingCore(v: VitalsValues): string[] {
  const out: string[] = [];
  if (!v.airway) out.push('Airway');
  if (v.rr === undefined) out.push('RR');
  if (v.spo2 === undefined) out.push('SpO2');
  if (v.sbp === undefined) out.push('BP');
  const gcsMissing = [
    v.gcsE === undefined ? 'Eyes' : '',
    v.gcsV === undefined ? 'Verbal' : '',
    v.gcsM === undefined ? 'Motor' : '',
  ].filter(Boolean);
  if (gcsMissing.length === 3) {
    if (v.gcs === undefined) out.push('GCS'); // a reported total ("GCS 7") is enough for triage
  } else if (gcsMissing.length) out.push(`GCS ${naturalList(gcsMissing, false)}`);
  return out;
}

/** After "confirm": "Saved. Still need: Airway, RR, and GCS Verbal and Motor." (max 3 items). */
export function savedPrompt(v: VitalsValues): string {
  const missing = missingCore(v);
  return missing.length ? `Saved. Still need: ${naturalList(missing.slice(0, 3))}.` : 'Saved. ABCDE vitals complete.';
}

const EXAMPLE: Record<string, string> = {
  Airway: 'Airway clear',
  RR: 'RR 28',
  SpO2: 'SpO2 94',
  BP: 'BP 110 by 70',
};

/** Static fallback when every core vital is already in. */
export const EMT_HINT = "Didn't catch a vital — try saying Airway clear, RR 28, Heartbeat 90, or GCS E1 V2 M4.";

/** Friendly "didn't catch that" prompt naming what is still needed, with phrases to try. */
export function emtHint(v: VitalsValues): string {
  const missing = missingCore(v).slice(0, 3);
  if (!missing.length) return EMT_HINT;
  const examples = missing.map((m) => EXAMPLE[m] ?? 'GCS E1 V2 M4');
  const tryList = examples.length > 1 ? `${examples.slice(0, -1).join(', ')}, or ${examples[examples.length - 1]}` : examples[0];
  return `Didn't catch a vital — still need ${naturalList(missing.map((m) => (m.startsWith('GCS') ? 'GCS' : m)), false)}. Try saying ${tryList}.`;
}

/**
 * What the assistant SAYS on a miss: short, no example list (the examples stay on screen in
 * emtHint). Spoken once - a second miss in a row only updates the on-screen hint.
 */
export function emtMissLine(v: VitalsValues): string {
  const missing = missingCore(v).slice(0, 3);
  if (!missing.length) return "Didn't catch a number. Say it once more?";
  return `Didn't catch a number — still need ${naturalList(missing.map((m) => (m.startsWith('GCS') ? 'GCS' : m)), false)}.`;
}

// ------------------------------------------------------------------ hands-free trend updates

export interface TrendUpdate {
  key: TrendKey;
  /** The CURRENT value (Y in "was X now Y" / "from X to Y"). */
  value: number;
  /** Diastolic, for BP ("90 by 60"). */
  dbp?: number;
  /** The earlier value (X), when spoken. */
  previous?: number;
  trend: Trend;
}

const TREND_DOWN = /\b(?:dropping|drops|dropped|falling|fell|fall(?:s|en)?|going down|gone down|coming down|decreasing|decreased|declining|desaturating|desatting|crashing|worsening|lower(?:ing)?)\b|gir (?:raha|rahi|gaya|gayi)|kam ho (?:raha|rahi|gaya|gayi)|गिर (?:रहा|रही|गया|गई)|कम हो (?:रहा|रही|गया|गई)/;
const TREND_UP = /\b(?:rising|rises|rose|going up|gone up|climbing|increasing|increased|improving|improved|picking up|coming up)\b|badh (?:raha|rahi|gaya|gayi)|बढ़ (?:रहा|रही|गया|गई)/;
const KEY_PATTERNS: ReadonlyArray<[TrendKey, RegExp]> = [
  ['spo2', /\bspo2\b/],
  ['sbp', /\bbp\b/],
  ['hr', /\bhr\b/],
  ['rr', /\brr\b/],
];
const N = '(\\d{1,3})(?:\\s+by\\s+(\\d{1,3}))?';
/** "was X now Y", "was X and now Y", "from X to Y", "from X down to Y", "X to Y" - captures X then Y. */
const WAS_NOW = new RegExp(`\\b(?:was|from)\\s+(?:at\\s+|about\\s+)?${N}\\s+(?:and\\s+)?(?:is\\s+)?(?:it\\s+is\\s+|it's\\s+)?(?:now|to|down to|up to|dropped to|fell to|rose to)\\s+(?:is\\s+|at\\s+)?${N}\\b`);
const NOW_ONLY = new RegExp(`\\bnow\\s+(?:is\\s+|at\\s+|it's\\s+)?${N}\\b`);
const FIRST_NUMBER = new RegExp(`${N}`);

/**
 * Spoken trend update -> structured value, e.g. "So the SpO2 is dropping rapidly, it was 90 now 80"
 * -> { key: 'spo2', value: 80, previous: 90, trend: 'dropping' }. Always the CURRENT value (Y),
 * never the earlier one (X). Returns null without a vital name, a number, or a direction
 * (a "was X now Y" pair implies the direction).
 */
export function parseTrend(raw: string): TrendUpdate | null {
  const t = normalizeEmtText(raw);
  const keyHit = KEY_PATTERNS.map(([key, re]) => {
    const m = re.exec(t);
    return { key, at: m ? m.index : -1, len: m ? m[0].length : 0 };
  })
    .filter((k) => k.at >= 0)
    .sort((a, b) => a.at - b.at)[0];
  if (!keyHit) return null;
  const after = t.slice(keyHit.at + keyHit.len); // never read the "2" in "spo2" as a value

  let value: number | undefined;
  let dbp: number | undefined;
  let previous: number | undefined;
  const pair = WAS_NOW.exec(after);
  if (pair) {
    previous = Number(pair[1]);
    value = Number(pair[3]); // Y = current
    if (pair[4]) dbp = Number(pair[4]);
  } else if (keyHit.key === 'sbp' && BP_PAIR_RE.test(after.split(' ').slice(0, 14).join(' '))) {
    // "BP is dropping rapidly, it is now 100, 60 by 100": the spoken PAIR is the reading.
    const bp = BP_PAIR_RE.exec(after.split(' ').slice(0, 14).join(' '))!;
    value = Number(bp[1]);
    dbp = Number(bp[2]);
  } else {
    const nowHit = NOW_ONLY.exec(after);
    // "dropping from 90" names only the EARLIER value: ambiguous, so never saved as current.
    if (!nowHit && /\b(?:was|from)\s+(?:at\s+|about\s+)?\d/.test(after)) return null;
    const now = nowHit ?? FIRST_NUMBER.exec(after);
    if (now) {
      value = Number(now[1]);
      if (now[2]) dbp = Number(now[2]);
    }
  }
  if (value === undefined) return null;

  const down = TREND_DOWN.test(t);
  const up = TREND_UP.test(t);
  let trend: Trend | null = down && !up ? 'dropping' : up && !down ? 'rising' : null;
  if (!trend && previous !== undefined && previous !== value) trend = value < previous ? 'dropping' : 'rising';
  if (!trend) return null;
  return { key: keyHit.key, value, ...(dbp !== undefined ? { dbp } : {}), ...(previous !== undefined ? { previous } : {}), trend };
}

/** The trend as plain vitals for range checks / saving. */
export function trendValues(u: TrendUpdate): VitalsValues {
  if (u.key === 'sbp') return u.dbp !== undefined ? { sbp: u.value, dbp: u.dbp } : { sbp: u.value };
  return { [u.key]: u.value } as VitalsValues;
}

/** Deteriorating changes the receiving ER doctor must hear about at once. */
export function isCriticalTrend(u: TrendUpdate): boolean {
  if (u.trend !== 'dropping' && !(u.key === 'hr' && u.trend === 'rising') && !(u.key === 'rr' && u.trend === 'rising')) return false;
  switch (u.key) {
    case 'spo2':
      return u.value < 94;
    case 'sbp':
      return u.value < 100;
    case 'hr':
      return u.trend === 'rising' ? u.value > 120 : u.value < 50;
    case 'rr':
      return u.trend === 'rising' ? u.value > 30 : u.value < 10;
  }
}

const TREND_LABEL: Record<TrendKey, string> = { spo2: 'SpO2', sbp: 'BP', hr: 'heart rate', rr: 'respiratory rate' };

/** "SpO2 80, dropping (was 90)" - for the ER update feed. */
export function trendSummary(u: TrendUpdate): string {
  const v = u.key === 'sbp' && u.dbp !== undefined ? `${u.value}/${u.dbp}` : `${u.value}${u.key === 'spo2' ? '%' : ''}`;
  return `${TREND_LABEL[u.key] === 'heart rate' ? 'HR' : TREND_LABEL[u.key] === 'respiratory rate' ? 'RR' : TREND_LABEL[u.key]} ${v}, ${u.trend}${u.previous !== undefined ? ` (was ${u.previous})` : ''}`;
}

/** Spoken confirmation: "SpO2 is now 80, marked dropping. Alerting the on-duty ER doctor now." */
export function trendReply(u: TrendUpdate, alerting: boolean): string {
  const v = u.key === 'sbp' && u.dbp !== undefined ? `${u.value} by ${u.dbp}` : `${u.value}`;
  const base = `${TREND_LABEL[u.key]} is now ${v}, marked ${u.trend}.`;
  return alerting ? `${base} Alerting the on-duty ER doctor now.` : `${base} Say undo to correct it.`;
}

// ------------------------------------------------------------------ ABCDE observations by voice

const ABCDE_RULES: ReadonlyArray<{ letter: AbcdeLetter; re: RegExp; note: (m: RegExpExecArray) => string }> = [
  { letter: 'B', re: /\bbreathing\s+(?:is\s+)?(laboured|labored|shallow|noisy|normal|adequate|equal|absent|irregular)\b/, note: (m) => `Breathing ${m[1].replace('labored', 'laboured')}` },
  { letter: 'B', re: /\b(?:equal\s+)?air entry\s+(?:is\s+)?(equal|reduced|absent)(?:\s+on\s+(?:the\s+)?(left|right))?/, note: (m) => `Air entry ${m[1]}${m[2] ? ` ${m[2]}` : ''}` },
  { letter: 'C', re: /\bbleeding\s+(?:is\s+)?(?:now\s+)?(controlled|under control|stopped|arrested|ongoing|continuing)\b/, note: (m) => `Bleeding ${m[1] === 'under control' || m[1] === 'arrested' ? 'controlled' : m[1]}` },
  { letter: 'C', re: /\b(?:tourniquet|pressure dressing)\s+(?:is\s+)?(?:applied|on|placed)\b/, note: (m) => (m[0].startsWith('tourniquet') ? 'Tourniquet applied' : 'Pressure dressing applied') },
  { letter: 'C', re: /\biv\s+(?:line\s+)?(?:is\s+)?(?:in|placed|secured|started)\b/, note: () => 'IV access secured' },
  { letter: 'D', re: /\bpupils?\s+(?:are\s+|is\s+)?(equal(?: and reactive)?|reactive|unequal|dilated|fixed|pinpoint|sluggish)\b/, note: (m) => `Pupils ${m[1]}` },
  { letter: 'E', re: /\bno other (?:visible\s+|obvious\s+)?injur(?:y|ies)\b/, note: () => 'No other injuries' },
  { letter: 'E', re: /\b(?:deformity|swelling|laceration|abrasions?|burns?)\s+(?:on\s+|of\s+|to\s+)?(?:the\s+)?(left|right)\s+(arm|leg|thigh|forearm|hand|foot|shoulder|chest|side)\b/, note: (m) => `${m[0].split(' ')[0].replace(/^\w/, (c) => c.toUpperCase())} ${m[1]} ${m[2]}` },
];

/** Spoken ABCDE observations -> short notes per letter (airway stays on the vitals path). */
export function parseAbcdeNotes(raw: string): Partial<Record<AbcdeLetter, string>> {
  const t = normalizeEmtText(raw);
  const out: Partial<Record<AbcdeLetter, string>> = {};
  for (const r of ABCDE_RULES) {
    const m = r.re.exec(t);
    if (!m) continue;
    out[r.letter] = out[r.letter] ? `${out[r.letter]} · ${r.note(m)}` : r.note(m);
  }
  return out;
}

/** "Noted: bleeding controlled, pupils equal." */
/** Spoken GCS save: "GCS E2 V1 M4, total 7 - saved. Say undo to correct." / "Verbal 1 saved - still need eyes and motor." */
export function gcsReply(saved: VitalsValues, all: VitalsValues): string {
  const parts = [saved.gcsE !== undefined ? `E${saved.gcsE}` : '', saved.gcsV !== undefined ? `V${saved.gcsV}` : '', saved.gcsM !== undefined ? `M${saved.gcsM}` : ''].filter(Boolean);
  const total = gcsTotal(all.gcsE, all.gcsV, all.gcsM);
  if (!parts.length && saved.gcs !== undefined) return `GCS ${saved.gcs} saved${saved.gcs <= 8 ? ' — that is 8 or below, protect the airway' : ''}. Give me eyes, verbal and motor when you can.`;
  if (total !== null) return `GCS ${parts.join(' ')}, total ${total} — saved${total <= 8 ? '; 8 or below, protect the airway' : ''}. Say undo to correct.`;
  const missing = [all.gcsE === undefined ? 'eyes' : '', all.gcsV === undefined ? 'verbal' : '', all.gcsM === undefined ? 'motor' : ''].filter(Boolean);
  return `GCS ${parts.join(' ')} saved — still need ${naturalList(missing, false)}.`;
}

export function notesReply(notes: Partial<Record<AbcdeLetter, string>>): string {
  const all = Object.values(notes).join(' · ').split(' · ').map((n) => n.charAt(0).toLowerCase() + n.slice(1));
  return `Noted: ${all.join(', ')}.`;
}
