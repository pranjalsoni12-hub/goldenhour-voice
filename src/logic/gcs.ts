/** Glasgow Coma Scale - plain-code parsing and arithmetic (never an LLM). */
export type GcsComponent = 'E' | 'V' | 'M';

export const GCS_MAX: Record<GcsComponent, number> = { E: 4, V: 5, M: 6 };

export const GCS_DESCRIPTORS: Record<GcsComponent, Record<number, string>> = {
  E: { 1: 'No eye opening', 2: 'To pain', 3: 'To voice', 4: 'Spontaneous' },
  V: { 1: 'No verbal response', 2: 'Incomprehensible sounds', 3: 'Inappropriate words', 4: 'Confused', 5: 'Oriented' },
  M: { 1: 'No motor response', 2: 'Extension', 3: 'Abnormal flexion', 4: 'Withdraws from pain', 5: 'Localises pain', 6: 'Obeys commands' },
};

export function gcsTotal(e?: number, v?: number, m?: number): number | null {
  if (e === undefined || v === undefined || m === undefined) return null;
  return e + v + m;
}

/** The GCS to act on: the E+V+M total when all three are in, else a reported total ("GCS 7"), else null. */
export function gcsOf(v: { gcsE?: number; gcsV?: number; gcsM?: number; gcs?: number }): number | null {
  return gcsTotal(v.gcsE, v.gcsV, v.gcsM) ?? v.gcs ?? null;
}

export const describeGcs = (c: GcsComponent, score?: number) =>
  score === undefined ? '-' : (GCS_DESCRIPTORS[c][score] ?? '-');

type Rule = readonly [RegExp, number];

/** Hinglish eye words: aankh / aankhen / ankh / ankhen. */
const AANKH = '(?:aankh|aankhen|aankhein|ankh|ankhen)';

// Order matters: specific / negative phrases are listed before their generic positives.
/** Unresponsive / "होश में नहीं" (AVPU U): no eye opening, no words - motor still to be checked. */
export const UNRESPONSIVE = /\bunresponsive\b|\bnot responding\b|\bno response to (?:voice|pain)\b|होश में नहीं|बेहोश|\bbehosh\b|\bhosh (?:mein |me )?nahi\b/;

const EYE_RULES: Rule[] = [
  [UNRESPONSIVE, 1],
  // Hinglish / Hindi: "eye movement nahi hai", "aankh nahi khol raha", "आँख नहीं खोल रहा"
  [/\beyes?\s+(?:movement\s+|opening\s+|response\s+)?(?:is\s+|hai\s+)?(?:nahi|nahin|none|zero|0)\b|\bno eye movement\b/, 1],
  [new RegExp(`\\b${AANKH}\\s+(?:bilkul\\s+)?(?:nahi|nahin)\\s+(?:khol|khul|khulti|kholta)`), 1],
  [/(?:आँख|आंख|आँखें|आंखें)\s+(?:बिल्कुल\s+)?नहीं\s+(?:खोल|खुल)/, 1],
  [new RegExp(`\\b${AANKH}\\s+(?:bilkul\\s+)?nahi\\s+khul`), 1],
  [new RegExp(`\\bdard\\s+(?:par|pe|se)\\s+${AANKH}`), 2],
  [new RegExp(`\\b(?:aawaz|awaz|aavaz|awaaz)\\s+(?:par|pe|se)\\s+${AANKH}`), 3],
  [/\beyes?\s+(?:opening\s+|opens?\s+)?(?:to\s+)?(?:pain|pressure|painful)\b/, 2],
  [/\beyes?\s+(?:opening\s+|opens?\s+)?(?:to\s+)?(?:voice|speech|sound|command|verbal|calling)\b/, 3],
  [/\beyes?\s+(?:opening\s+|opens?\s+)?spontaneous(?:ly)?\b/, 4],
  [/\b(?:eyes?\s+(?:closed|none|not opening)|no eye opening)\b/, 1],
  [/\beyes?\s+open\b(?!\s+to)/, 4],
  [new RegExp(`\\b${AANKH}\\s+(?:khul|khuli|khule|khol)`), 4],
];

const VERBAL_RULES: Rule[] = [
  [UNRESPONSIVE, 1],
  // "verbal zero hai", "verbal response nahi", "verbal koi nahi"
  [/\bverbal(?:\s+(?:response|hai|is))*\s+(?:koi\s+)?(?:nahi|nahin|none|zero|0)\b/, 1],
  [/(?:कुछ बोल नहीं|बोल नहीं रहा|बोल नहीं रही|बोल नहीं पा|आवाज़ नहीं|आवाज नहीं)/, 1],
  [/\b(?:no verbal(?: response)?|verbal(?: response)? none|no speech|no sounds?|nonverbal|non verbal|not speaking|not talking)\b/, 1],
  [/\b(?:bol nahi (?:raha|rahi|pa)|kuch nahi bol|aa?wa?a?z nahi)\b/, 1],
  [/\b(?:incomprehensible|moaning|groaning|grunting|moans|groans|karah (?:raha|rahi|rahe))\b/, 2],
  [/\binappropriate\b/, 3],
  [/\b(?:confused|disoriented)\b/, 4],
  [/\boriented\b/, 5],
  [/\b(?:talking normally|speaking normally|theek (?:se )?bol (?:raha|rahi|rahe))\b/, 5],
];

const MOTOR_RULES: Rule[] = [
  // "motor koi function nahi hai", "motor response zero", "motor nahi"
  [/\bmotor(?:\s+(?:response|function|hai|is))*\s+(?:koi\s+)?(?:function\s+|response\s+|movement\s+)?(?:nahi|nahin|none|zero|0)\b/, 1],
  [/\b(?:no motor(?: response)?|motor none|flaccid|no movement)\b/, 1],
  [/\b(?:haa?th (?:bhi )?nahi chal|hil nahi (?:raha|rahi|rahe)|haa?th nahi hil)/, 1],
  [/\b(?:extension|extends|extensor|decerebrate)\b/, 2],
  [/\b(?:abnormal flexion|decorticate)\b/, 3],
  [/\b(?:withdraws?|withdrawal|withdrawing|normal flexion)\b/, 4],
  [/\b(?:locali[sz]es?|locali[sz]ing|locali[sz]ation)\b/, 5],
  [/\b(?:obeys?|obeying|follows commands)\b/, 6],
  [/\bhaa?th hila (?:raha|rahi|rahe)\b/, 6],
];

function firstMatch(text: string, rules: Rule[]): number | undefined {
  for (const [re, score] of rules) if (re.test(text)) return score;
  return undefined;
}

function explicit(text: string, re: RegExp): number | undefined {
  const m = re.exec(text);
  return m ? Number(m[1]) : undefined;
}

/** "GCS 7", "GCS is 9", "GCS total 12": a total said without its breakdown (3-15). */
const GCS_TOTAL = /\bgcs(?:\s+(?:is|of|score|total|hai|was))*\s+(\d{1,2})\b(?!\s*by)/;

/**
 * "sab mein do do marks de dijiye", "सब में 2-2 marks", "teeno mein 2", "all three 2": the same
 * score for eyes, verbal and motor ("do" = 2 is already a digit; "2-2" arrives as "2 2").
 */
const ALL_SAME = [
  /(?:\b(?:sab(?:hi)?|sabko|sab ko|all|each|har ek|harek)\b|सब|सभी|हर एक)\s+(?:(?:mein|me|main|ko|में|को|of them|components?)\s+)?([1-4])(?:\s+\1)?\s+(?:marks?|points?|score|नंबर|मार्क्स|मार्क|number)/,
  /(?:\b(?:teeno|teenon|all three|all 3)\b|तीनों)\s+(?:(?:mein|me|main|ko|में|को|components?)\s+)?([1-4])\b/,
];
export function allSameGcs(text: string): number | undefined {
  for (const re of ALL_SAME) {
    const m = re.exec(text);
    if (m) return Number(m[1]);
  }
  return undefined;
}

/**
 * A component scored in a sentence: "motor is not functioning, give it a 1", "motor is 2 marks out
 * of 6", "eyes … give it 1 marks" - the first in-range digit in the same clause after the word.
 */
const clauseScore = (word: string, max: number) =>
  new RegExp(`\\b(?:${word})\\b[^.,;।?!]{0,45}?(?:give (?:it |him |her )?(?:a |an )?|is |hai |= ?|score (?:is |of )?|mein |ko )?\\b([1-${max}])(?![0-9])\\s*(?:marks?|points?|out of [4-6]|\\/ ?[4-6]|नंबर|मार्क्स?)?`);
const MOTOR_CLAUSE = clauseScore('motor|मोटर', 6);
const EYE_CLAUSE = clauseScore('eyes?|eye opening|आँखें|आंखें', 4);
const VERBAL_CLAUSE = clauseScore('verbal|वर्बल', 5);

/** Parse GCS components (and a bare total) from normalised EMT text (digits already converted). */
export function parseGcs(text: string): { gcsE?: number; gcsV?: number; gcsM?: number; gcs?: number } {
  const out: { gcsE?: number; gcsV?: number; gcsM?: number; gcs?: number } = {};
  // An explicit "give them all 2" beats the descriptive rules; an explicit "E2" beats both.
  const same = allSameGcs(text);
  const e = explicit(text, /\b(?:e|eye|eyes)\s?([1-4])\b/) ?? same ?? explicit(text, EYE_CLAUSE) ?? firstMatch(text, EYE_RULES);
  const v = explicit(text, /\b(?:v|verbal)\s?([1-5])\b/) ?? same ?? explicit(text, VERBAL_CLAUSE) ?? firstMatch(text, VERBAL_RULES);
  const m = explicit(text, /\b(?:m|motor)\s?([1-6])\b/) ?? same ?? explicit(text, MOTOR_CLAUSE) ?? firstMatch(text, MOTOR_RULES);
  if (e !== undefined) out.gcsE = e;
  if (v !== undefined) out.gcsV = v;
  if (m !== undefined) out.gcsM = m;
  const total = GCS_TOTAL.exec(text);
  if (total && e === undefined && v === undefined && m === undefined) {
    const n = Number(total[1]);
    if (n >= 3 && n <= 15) out.gcs = n;
  }
  return out;
}
