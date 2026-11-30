import type { NumericVitalKey, VitalKey, VitalsValues } from '../types';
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
};

/** Lowercase, strip punctuation, convert number words, unify vital aliases. */
export function normalizeEmtText(raw: string): string {
  let t = raw.toLowerCase();
  t = t.replace(/(\d)\s*\/\s*(\d)/g, '$1 by $2');
  t = t.replace(/%/g, ' percent ');
  t = t.replace(/[,.;:!?()"“”‘’']/g, ' ').replace(/[-–—]/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  t = wordsToDigits(t);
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
const AIRWAY_BAD_RE = /\bairway\s+(?:is\s+)?(?:blocked|obstructed|compromised|not clear)\b/;

/** Parse an EMT utterance into raw (unvalidated) vitals. */
export function parseVitals(raw: string): VitalsValues {
  const t = normalizeEmtText(raw);
  const out: VitalsValues = {};

  const spo2 = SPO2_RE.exec(t);
  if (spo2) out.spo2 = Number(spo2[1]);

  const bp = BP_RE.exec(t);
  if (bp) {
    out.sbp = Number(bp[1]);
    if (bp[2]) out.dbp = Number(bp[2]);
  }

  const rr = RR_RE.exec(t);
  if (rr) out.rr = Number(rr[1]);

  const hr = HR_RE.exec(t);
  if (hr) out.hr = Number(hr[1]);

  const notes: string[] = [];
  if (COLLAR_RE.test(t)) notes.push('C-collar on');
  if (AIRWAY_OK_RE.test(t)) notes.push('Airway patent');
  if (AIRWAY_BAD_RE.test(t)) notes.push('Airway obstructed');
  if (notes.length) out.airway = notes.join(' · ');

  return { ...out, ...parseGcs(t) };
}

export interface RejectedVital {
  key: NumericVitalKey;
  value: number;
}

/** Split parsed vitals into in-range (to read back) and out-of-range (rejected). */
export function validateVitals(parsed: VitalsValues): { valid: VitalsValues; rejected: RejectedVital[] } {
  const valid: VitalsValues = {};
  const rejected: RejectedVital[] = [];
  const inRange = (key: NumericVitalKey, v: number) => v >= VITAL_RANGES[key][0] && v <= VITAL_RANGES[key][1];

  for (const key of ['spo2', 'rr', 'hr'] as const) {
    const v = parsed[key];
    if (v === undefined) continue;
    if (inRange(key, v)) valid[key] = v;
    else rejected.push({ key, value: v });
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

  return { valid, rejected };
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
  }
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
  if (gcsMissing.length === 3) out.push('GCS');
  else if (gcsMissing.length) out.push(`GCS ${naturalList(gcsMissing, false)}`);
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
