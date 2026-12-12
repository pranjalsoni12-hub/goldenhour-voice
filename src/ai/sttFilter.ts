/**
 * Speech-to-text language allowlist and noise drop (0 ms, shared by /api/stt and the browser).
 *
 * Our callers speak Hindi, English or Hinglish. In a loud hall the recogniser's auto-detect
 * turns crowd noise into Marathi / Telugu / Tamil… and a 1-word murmur into "the". Those are
 * returned as { text: '', ignored: true } - the screen shows "(ignored background speech)" and
 * nothing replies. One safety exception: a Devanagari transcript labelled as another Devanagari
 * language (Marathi, Nepali…) that carries a critical Hindi cue (साँस, खून, बेहोश, नहीं…) is
 * kept - a short Hindi "साँस नहीं आ रही" mislabelled mr-IN must never be lost.
 */
export const ALLOWED_STT_LANGS: readonly string[] = ['hi-IN', 'en-IN', 'unknown'];

export type SttDropReason = 'language' | 'low_confidence';

/** Answers and commands that are short by nature - never dropped as low-confidence noise. */
const KEEP_SHORT_RE =
  /(?:^|[\s,.!?।])(?:हाँ|हां|हा|जी|नहीं|नही|ना|हो गया|ठीक है|yes|yeah|yep|no|nope|ok|okay|confirm|discard|undo|cpr|सीपीआर|stop|ruko|रुको|haan|ha|han|ji|nahi|nahin|ho gaya|done)(?=$|[\s,.!?।])/i;

/** Critical Hindi cues: a Devanagari transcript with one of these is kept whatever its language label. */
const CRITICAL_HI_RE = /साँस|सांस|खून|बेहोश|होश|एम्बुलेंस|एंबुलेंस|सीपीआर|नहीं|हाँ|हां|सिर|गर्दन|उल्टी|चोट|दर्द|मदद|बचाओ/;
const DEVANAGARI_RE = /[ऀ-ॿ]/;

const wordCount = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

export function sttDropReason(text: string, language: string | null | undefined, probability?: number | null): SttDropReason | null {
  const t = text.trim();
  if (!t) return null;
  if (language && !ALLOWED_STT_LANGS.includes(language)) {
    if (DEVANAGARI_RE.test(t) && CRITICAL_HI_RE.test(t)) return null;
    return 'language';
  }
  if (typeof probability === 'number' && probability < 0.5 && wordCount(t) <= 3 && !KEEP_SHORT_RE.test(` ${t.toLowerCase()} `)) return 'low_confidence';
  return null;
}
