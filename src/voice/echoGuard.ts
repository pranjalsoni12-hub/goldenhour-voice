import { echoOverlap, newActionSignal } from '../audio/bargeIn';
import { normalize } from '../logic/keywords';
import { extractLandmark } from '../logic/landmarks';
import { isSpeaking, lastPlaybackEndedAt, recentSpokenLines } from './tts';

/**
 * Self-echo protection for every speech-to-text path (browser recogniser and the server
 * adapters). Two layers:
 *  1. the mic is paused while a line plays and for POST_PLAYBACK_COOLDOWN_MS after it
 *     (speaker reverb), so the assistant cannot hear itself in the first place;
 *  2. anything that still arrives within ECHO_WINDOW_MS of playback and mostly repeats a
 *     line just spoken is dropped - Chrome can finalise a result well after the audio ended.
 * A live test showed why: the ER assistant heard its own "say divert to reroute" and diverted.
 */
export const POST_PLAYBACK_COOLDOWN_MS = 250;
export const ECHO_WINDOW_MS = 3000;
/** Share of the heard words that also occur in a recent line. */
export const ECHO_MIN_OVERLAP = 0.5;
/** Shorter results ("हाँ", "stop", "confirm") are never treated as echo - they are real answers. */
export const ECHO_MIN_WORDS = 3;

/**
 * Words that make a result an ANSWER when the spoken line did not contain them: "हाँ, बह रहा
 * है" after "क्या खून बह रहा है?" repeats the question's words but is the caller replying.
 */
const ANSWER_WORDS = new Set([
  'हाँ', 'हां', 'हा', 'जी', 'नहीं', 'नही', 'ना', 'नइयाँ', 'हओ', 'haan', 'han', 'ha', 'ji', 'nahi', 'nahin', 'na',
  'yes', 'yeah', 'no', 'confirm', 'confirmed', 'undo', 'accept', 'divert', 'keep', 'stop', 'cancel', 'wait',
]);

function answersWithNewWord(heard: string, line: string): boolean {
  const said = new Set(normalize(line).split(' ').filter(Boolean));
  return normalize(heard)
    .split(' ')
    .some((w) => w && ANSWER_WORDS.has(w) && !said.has(w));
}

/**
 * Does `heard` repeat `line` (>= minOverlap of the heard words, 3+ words), with no new action
 * and no yes / no / command word of its own? Shared by the live mic and the session evaluator.
 */
export function echoesLine(heard: string, line: string, minOverlap = ECHO_MIN_OVERLAP): boolean {
  if (normalize(heard).split(' ').filter(Boolean).length < ECHO_MIN_WORDS) return false;
  return (
    echoOverlap(heard, line) >= minOverlap &&
    !newActionSignal(heard, line) &&
    !answersWithNewWord(heard, line) &&
    !answersFirst(heard, line) &&
    !commandAnswer(heard, line) &&
    !answersWithPlace(heard, line) &&
    !asksOwnQuestion(heard, line)
  );
}

/**
 * Question words and words that address the agent: "लेकिन कहाँ आ रही है?" right after "…एम्बुलेंस 4
 * मिनट में आ रही है" shares "आ रही है" but asks WHERE - the caller, never the speaker (a live test
 * lost it, and "आपको मेरी आवाज़ आ रही है?" too).
 */
const OWN_QUESTION_WORDS = new Set([
  'कहाँ', 'कहां', 'क्यों', 'कब', 'कैसे', 'कौन', 'कितनी', 'कितना', 'किधर', 'आवाज़', 'आवाज', 'सुनाई', 'आपको', 'मुझे', 'मेरी', 'मेरा', 'लेकिन', 'पर',
  'kahan', 'kyun', 'kyon', 'kab', 'kaise', 'kaun', 'kitni', 'awaaz', 'aawaz', 'where', 'why', 'when', 'how', 'who', 'what', 'hear', 'but',
]);

function asksOwnQuestion(heard: string, line: string): boolean {
  const said = new Set(normalize(line).split(' ').filter(Boolean));
  return normalize(heard)
    .split(' ')
    .some((w) => w && OWN_QUESTION_WORDS.has(w) && !said.has(w));
}

/**
 * "हाँ, पहुँच गई है" right after "क्या एम्बुलेंस आपके पास पहुँच गई है? हाँ बोलिए।" reuses every word
 * of the question - but opens with the answer. Speaker echo reproduces the line from where the
 * mic caught it, so it opens with a word of the line's own order (never "हाँ" moved to the front).
 */
function answersFirst(heard: string, line: string): boolean {
  const h = normalize(heard).split(' ').filter(Boolean);
  const l = normalize(line).split(' ').filter(Boolean);
  return h.length > 0 && ANSWER_WORDS.has(h[0]) && l[0] !== h[0];
}

const tokenKey = (t: string) => normalize(t).replace(/\s+/g, '');

/**
 * A transcript that starts with the line we just spoke ("क्या आपके पास WhatsApp है? हाँ या नहीं
 * बोलिए। नहीं, मेरे पास WhatsApp नहीं है") - the speaker bled into the mic before the caller
 * answered. The echoed run is cut so the caller's own words are read: it must match the line IN
 * ORDER (one mis-spelt word allowed, e.g. WhatsApp vs व्हाट्सएप) with 3+ exact words, and run to
 * the line's end. Anything else is returned unchanged.
 */
export function stripEchoPrefix(heard: string, lines: readonly string[] = recentSpokenLines()): string {
  const raw = heard.trim().split(/\s+/);
  const idx: number[] = [];
  const h: string[] = [];
  raw.forEach((tok, i) => {
    const k = tokenKey(tok);
    if (k) {
      h.push(k);
      idx.push(i);
    }
  });
  let best = 0;
  for (const line of lines) {
    const l = line.split(/\s+/).map(tokenKey).filter(Boolean);
    for (let q = 0; q < l.length; q++) {
      if (l[q] !== h[0]) continue;
      let p = q;
      let i = 0;
      let exact = 0;
      let subs = 0;
      while (i < h.length && p < l.length) {
        if (h[i] === l[p]) exact++;
        else if (++subs > 1) break;
        i++;
        p++;
      }
      if (p === l.length && exact >= 3 && i < h.length && i > best) best = i;
    }
  }
  return best ? raw.slice(idx[best]).join(' ') : heard;
}

/**
 * "सिल्क बोर्ड के पास" right after "आप किस जगह या लैंडमार्क के पास हैं?" shares "के पास" but
 * names a place the line never said: the caller answering, never an echo.
 */
function answersWithPlace(heard: string, line: string): boolean {
  const place = extractLandmark(heard);
  return place !== null && extractLandmark(line)?.text !== place.text;
}

/** Command verbs a person opens an answer with ("refer to Electronic City", "accept the patient"). */
const COMMAND_OPENERS = new Set(['refer', 'accept', 'send', 'confirm', 'divert', 'keep', 'undo', 'discard', 'start', 'give', 'mark', 'save']);

/**
 * "Refer to Electronic City" right after "…I recommend referring to Electronic City… Refer, or
 * accept here?" uses the line's words but is the doctor ANSWERING it: a heard text that opens
 * with a command verb is an echo only if the line has that same opening pair of words.
 */
function commandAnswer(heard: string, line: string): boolean {
  const h = normalize(heard).split(' ').filter(Boolean);
  if (!COMMAND_OPENERS.has(h[0])) return false;
  const l = normalize(line).split(' ').filter(Boolean);
  for (let i = 0; i + 1 < l.length; i++) if (l[i] === h[0] && l[i + 1] === h[1]) return false;
  return true;
}

export function isLikelyEcho(heard: string, now = Date.now(), lines: readonly string[] = recentSpokenLines(now), playbackEnd = lastPlaybackEndedAt(), speaking = isSpeaking()): boolean {
  if (normalize(heard).split(' ').filter(Boolean).length < ECHO_MIN_WORDS) return false;
  const nearPlayback = speaking || (playbackEnd > 0 && now - playbackEnd <= ECHO_WINDOW_MS);
  if (!nearPlayback) return false;
  // A new action ("एम्बुलेंस आ गई" after "एम्बुलेंस आ रही है") or a yes / no / command word the
  // line did not carry is a person answering, never an echo.
  return lines.some((line) => echoesLine(heard, line));
}

/** Inside the post-playback cooldown (or still speaking): the mic must not act on anything. */
export function inPlaybackCooldown(now = Date.now(), playbackEnd = lastPlaybackEndedAt(), speaking = isSpeaking()): boolean {
  return speaking || (playbackEnd > 0 && now - playbackEnd < POST_PLAYBACK_COOLDOWN_MS);
}

/**
 * Every word heard was in a line just spoken ("confirm" right after "SpO2 90, confirm?"): for a
 * short segment caught over our own playback, that is the speaker - a real "हाँ" / "yes" adds a
 * word the line did not have.
 */
export function repeatsSpokenWords(heard: string, now = Date.now(), lines: readonly string[] = recentSpokenLines(now)): boolean {
  const words = normalize(heard).split(' ').filter(Boolean);
  if (!words.length) return false;
  const said = new Set(lines.flatMap((l) => normalize(l).split(' ').filter(Boolean)));
  return words.every((w) => said.has(w));
}
