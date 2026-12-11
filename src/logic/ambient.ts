/**
 * Background-speech filter (0 ms, deterministic) - runs before any reply or state change on all
 * four screens. In a noisy hall (airport PA, crowd, side talk) the mic still hears things that are
 * not for the agent; replying to them ("To admit here, say accept patient…" after "Okay.") is the
 * failure a live test showed. Three kinds are dropped silently, shown only as a muted
 * "(ignored background speech)" on the Heard line:
 *  - ambient: public-address / travel announcements;
 *  - script: a transcript in another Indic script (Sarvam auto-detect turned airport noise into
 *    Telugu "ఎంబులెన్స్."); our callers speak Hindi / Hinglish / English (Devanagari or Latin);
 *  - filler: a bare "okay", "so here we go", "um", "yeah" - only when nothing is awaiting an
 *    answer (with a reading or question pending, "okay" / "ठीक है" is that answer).
 */
export type IgnoreReason = 'ambient' | 'script' | 'filler';

/** PA / travel / venue announcements - never a caller, crew member or doctor talking to us. */
const AMBIENT_RE =
  /\b(?:good (?:morning|afternoon|evening),? (?:everyone|everybody|ladies|passengers|all)|ladies and gentlemen|attention,? (?:please|all)|may i have your attention|(?:final |last )?boarding(?: call)?|now boarding|final call|gate (?:no\.?|number) ?\d+|gate \d+|flight (?:no\.?|number )?[a-z]{0,2} ?\d{2,4}|passengers? (?:travell?ing|are requested|flying)|indigo|air india|vistara|akasa|spicejet|baggage (?:claim|belt|reclaim)|security check|check-?in counter|departure (?:gate|lounge)|kindly proceed|thank you for (?:flying|travelling|choosing)|platform (?:no\.?|number) ?\d+|train (?:no\.?|number))\b|यात्रीगण कृपया ध्यान दें|कृपया ध्यान दें/i;

/** Indic scripts other than Devanagari: Bengali, Gurmukhi, Gujarati, Odia, Tamil, Telugu, Kannada, Malayalam. */
const OTHER_INDIC_RE = /[\u0980-\u0DFF]/;
const LETTER_RE = /[\p{L}]/gu;

/** A whole utterance that is just filler / side talk - nothing to act on. */
const FILLER_RE =
  /^(?:(?:ok(?:ay)?|okey|alright|all right|so|so here we go|here we go|let'?s (?:see|go|start|begin)|um+|uh+|hmm+|hm+|mm+|ah+|oh+|yeah|yep|yup|right|cool|fine|nice|great|good|wow|testing|test(?:ing)? (?:1|one)(?:,? ?(?:2|two))*|accha|achha|acha|अच्छा|हम्म|ओके|ठीक है|theek hai|thik hai|chalo|चलो)[\s,.!…-]*)+$/i;

export function ignoreReason(raw: string, ctx: { pending: boolean } = { pending: false }): IgnoreReason | null {
  const text = raw.trim();
  if (!text) return null;
  const letters = text.match(LETTER_RE) ?? [];
  const other = letters.filter((c) => OTHER_INDIC_RE.test(c)).length;
  if (letters.length && other / letters.length > 0.5) return 'script';
  if (AMBIENT_RE.test(text)) return 'ambient';
  if (!ctx.pending && FILLER_RE.test(text.toLowerCase())) return 'filler';
  return null;
}

/** What the Heard line shows instead of a reply. */
export const IGNORED_LABEL = '(ignored background speech)';
