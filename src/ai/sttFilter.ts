/**
 * Speech-to-text language allowlist and noise drop (0 ms, shared by /api/stt and the browser).
 *
 * Our callers speak Hindi, Bundeli, English or Hinglish. In a loud hall the recogniser's
 * auto-detect turns crowd noise into Telugu / Tamil / Urdu script and a 1-word murmur into "the".
 * Those come back { text: '', ignored: true } - the screen shows "(ignored background speech)".
 *
 * The language LABEL alone is not trusted for Devanagari: Bundeli and short Hindi are often
 * labelled Marathi ("हाओ काहे आपको हमारी आवाज़ आ रही" was lost that way). A Devanagari / Latin
 * transcript is dropped only when it actually reads as Marathi (आहे, तुम्ही, नाही… and no Hindi
 * word); other scripts are dropped by script, whatever the label.
 */
export const ALLOWED_STT_LANGS: readonly string[] = ['hi-IN', 'en-IN', 'unknown'];

export type SttDropReason = 'language' | 'low_confidence';

/** Answers and commands that are short by nature - never dropped as low-confidence noise. */
const KEEP_SHORT_RE =
  /(?:^|[\s,.!?।])(?:हाँ|हां|हा|जी|नहीं|नही|ना|हो गया|ठीक है|yes|yeah|yep|no|nope|ok|okay|confirm|discard|undo|cpr|सीपीआर|stop|ruko|रुको|haan|ha|han|ji|nahi|nahin|ho gaya|done)(?=$|[\s,.!?।])/i;

/** Indic scripts other than Devanagari, and Arabic / Urdu: never our callers. */
const OTHER_SCRIPT_RE = /[\u0980-\u0DFF\u0600-\u06FF\u0750-\u077F]/;
const LETTERS_RE = /[\p{L}]/gu;
const WORD = (w: string) => new RegExp(`(?:^|[\\s,.!?।])(?:${w})(?=$|[\\s,.!?।])`);
/** Marathi-only words (Hindi never uses them). */
const MARATHI_RE = WORD('आहे|आहेत|तुम्ही|नाही|काय|झाले|झालं|आणि|मला|तुमच्या|करताय|करतो|आहात');
/** Everyday Hindi / Bundeli words: their presence means it is not Marathi, whatever the label. */
const HINDI_RE = WORD('है|हैं|नहीं|नही|क्या|आप|हम|मेरे|मेरा|का|की|के|को|में|रहा|रही|गई|गया|हओ|हाओ|काहे|नइयाँ|मोड़ा');

const wordCount = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

export function sttDropReason(text: string, language: string | null | undefined, probability?: number | null): SttDropReason | null {
  const t = text.trim();
  if (!t) return null;
  const letters = t.match(LETTERS_RE) ?? [];
  const other = letters.filter((c) => OTHER_SCRIPT_RE.test(c)).length;
  if (letters.length && other / letters.length > 0.5) return 'language';
  if (language && !ALLOWED_STT_LANGS.includes(language) && MARATHI_RE.test(t) && !HINDI_RE.test(t)) return 'language';
  if (typeof probability === 'number' && probability < 0.5 && wordCount(t) <= 3 && !KEEP_SHORT_RE.test(` ${t.toLowerCase()} `)) return 'low_confidence';
  return null;
}
