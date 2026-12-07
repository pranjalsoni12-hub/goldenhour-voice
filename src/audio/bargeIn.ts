import { detectFlags, isAmbulanceArrived, isBreathingYes, normalize } from '../logic/keywords';

/**
 * Word-gated barge-in. While the bot is talking, a result from the recogniser may only
 * interrupt it when (a) it carries an actionable intent and (b) it is not an echo of the
 * line being spoken. Raw noise, horns and trucks never interrupt an instruction.
 */
const STOP_WORDS = [
  'रुको', 'रुकिए', 'रुकिये', 'रुक जाओ', 'रुक जाइए', 'बस', 'ruko', 'rukiye', 'ruk jao', 'bas', 'stop', 'wait',
  'नहीं', 'नही', 'nahi', 'nahin', 'नईं', 'नइयाँ',
  'साँस', 'सांस', 'saans', 'sans', 'खून', 'ख़ून', 'khoon', 'khun', 'लोहू', 'lohu',
  'आ गई', 'आ गए', 'आ गया', 'aa gayi', 'aa gaye', 'आ गओ',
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

export const ECHO_OVERLAP_LIMIT = 0.6;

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
  return out;
}

export function hasActionIntent(text: string): boolean {
  return actionSignals(text).size > 0;
}

/**
 * @param heard   final recogniser text captured while the bot was speaking
 * @param spoken  the line currently being spoken (both scripts concatenated)
 * @param vadSpeech  true/false when the neural VAD is running, null when unavailable
 */
export function shouldBargeIn(heard: string, spoken: string, vadSpeech: boolean | null = null): boolean {
  if (vadSpeech === false) return false; // the VAD heard no human voice - a horn or engine, not a person
  const heardSignals = actionSignals(heard);
  if (!heardSignals.size) return false;
  // An action the bot is NOT saying right now can't be an echo ("एम्बुलेंस आ गई" while the
  // bot says "एम्बुलेंस आ रही है"), even if most of the words overlap.
  const spokenSignals = actionSignals(spoken);
  if ([...heardSignals].some((sig) => !spokenSignals.has(sig))) return true;
  return echoOverlap(heard, spoken) < ECHO_OVERLAP_LIMIT;
}
