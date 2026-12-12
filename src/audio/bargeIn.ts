import { detectFlags, isAmbulanceArrived, isBreathingYes, normalize } from '../logic/keywords';

/**
 * Echo arithmetic shared by the echo guard (src/voice/echoGuard.ts): how much of what the mic
 * heard repeats a line the assistant spoke, and whether it carries an action of its own.
 */
const STOP_WORDS = [
  'रुको', 'रुकिए', 'रुकिये', 'रुक जाओ', 'रुक जाइए', 'बस', 'ruko', 'rukiye', 'ruk jao', 'bas', 'stop', 'wait',
  'नहीं', 'नही', 'nahi', 'nahin', 'नईं', 'नइयाँ',
  'साँस', 'सांस', 'saans', 'sans', 'खून', 'ख़ून', 'khoon', 'khun', 'लोहू', 'lohu',
  'आ गई', 'आ गए', 'आ गया', 'aa gayi', 'aa gaye', 'आ गओ',
];

/**
 * Crew / doctor actions the assistant itself never reports in the first person: "I have put on
 * everything on the checklist" right after "…the rest on the checklist" is a report, not an echo
 * (a live grade flagged it, and the mic guard would have dropped it).
 */
const ACTION_PHRASES: ReadonlyArray<[string, RegExp]> = [
  ['applied', /\b(?:i have|we have|i ve|we ve|already) (?:put|applied|placed|started|given|done|attached|sent|marked)\b|\bput (?:on|upon)\b|\bapplied\b|\blaga (?:diya|di|diye)\b|लगा दिया|लगा दी/],
  ['command', /\b(?:accept|refer|send|confirm|acknowledged?|undo|discard|started)\b/],
];

/** Share of the HEARD words that also occur in the line being spoken (0..1). */
export function echoOverlap(heard: string, spoken: string): number {
  const heardWords = normalize(heard).split(' ').filter(Boolean);
  if (!heardWords.length) return 0;
  const spokenWords = new Set(normalize(spoken).split(' ').filter(Boolean));
  const matched = heardWords.filter((w) => spokenWords.has(w)).length;
  // Denominator = heard words: a short echoed fragment ("खून बह रहा") scores 1.0 and is dropped.
  return matched / heardWords.length;
}

/** Every action signal in a text: stop words, clinical flags, arrival, "breathing again". */
function actionSignals(text: string): Set<string> {
  const n = normalize(text);
  const out = new Set<string>();
  if (!n) return out;
  const padded = ` ${n} `;
  for (const w of STOP_WORDS) if (padded.includes(` ${w} `)) out.add(`w:${w}`);
  for (const f of detectFlags(n)) out.add(`f:${f}`);
  if (isAmbulanceArrived(n)) out.add('arrived');
  if (isBreathingYes(n)) out.add('breathing');
  for (const [label, re] of ACTION_PHRASES) if (re.test(n)) out.add(`a:${label}`);
  // A number the line did not carry ("SpO2 94" over "SpO2 90, confirm?") is a reading.
  for (const d of n.match(/\d+/g) ?? []) out.add(`n:${d}`);
  return out;
}

export function hasActionIntent(text: string): boolean {
  return actionSignals(text).size > 0;
}

/**
 * True when `heard` carries an action the line being spoken does NOT carry ("एम्बुलेंस आ गई"
 * while the bot says "एम्बुलेंस आ रही है") - that can never be an echo, however many words overlap.
 */
export function newActionSignal(heard: string, spoken: string): boolean {
  const heardSignals = actionSignals(heard);
  if (!heardSignals.size) return false;
  const spokenSignals = actionSignals(spoken);
  return [...heardSignals].some((sig) => !spokenSignals.has(sig));
}
