import { extractLandmark } from './landmarks';
import { detectFlags, normalize } from './keywords';

/**
 * Caller's name for the records (asked first on the call, never blocking care). Deterministic,
 * 0 ms: "मेरा नाम राहुल है", "मैं अमित बोल रहा हूँ", "my name is Priya", "I'm Priya", or a bare
 * "Rahul" while the name question is open. Declining ("नाम नहीं बताना" - the caller's right
 * under Section 134A) records Anonymous (Good Samaritan).
 */
export type CallerNameResult = { kind: 'name'; name: string } | { kind: 'anonymous' } | null;

const DECLINE_RE =
  /नाम\s*(?:नहीं|नही|ना)\s*(?:बताना|बताऊँगा|बताऊंगा|बताऊँगी|बताऊंगी|बता\s*सकता|बता\s*सकती|दूँगा|दूंगा|देना)|(?:नहीं|नही)\s*बताना\s*(?:है\s*)?नाम|naam\s*(?:nahi|nahin|na)\s*(?:batana|bataunga|batungi|dunga)|(?:don['’]?t|do\s*not|won['’]?t|rather\s*not)\s*(?:want\s*to\s*)?(?:give|tell|share|say)\s*(?:you\s*)?my\s*name|anonymous|गुमनाम|बेनाम/i;

/** Words that follow "मैं / I'm" but are not names ("मैं डर गया हूँ", "I'm near Silk Board"). */
const NOT_A_NAME = new Set([
  // Hindi
  'यहाँ', 'यहां', 'वहाँ', 'वहां', 'पास', 'बहुत', 'डर', 'डरा', 'डरी', 'घबरा', 'ठीक', 'अकेला', 'अकेली', 'साथ', 'मरीज़', 'मरीज', 'खुद', 'भी', 'तो', 'अभी', 'हूँ', 'हूं', 'क्या', 'कैसे', 'कहाँ', 'नहीं', 'हाँ', 'हां', 'जी', 'ये', 'वो', 'उसका', 'इसका', 'एक', 'उनका', 'सड़क', 'रोड', 'गाड़ी',
  // English / Roman
  'near', 'here', 'there', 'scared', 'afraid', 'fine', 'ok', 'okay', 'alone', 'with', 'the', 'a', 'an', 'at', 'on', 'in', 'not', 'so', 'very', 'really', 'just', 'trying', 'calling', 'standing', 'sitting', 'driving', 'bystander', 'yes', 'no', 'sorry', 'going', 'doing', 'currently', 'from', 'his', 'her', 'patient', 'helping', 'nervous', 'worried',
  'yahan', 'wahan', 'paas', 'bahut', 'dar', 'theek', 'thik', 'akela', 'saath', 'bhi', 'abhi', 'hoon', 'hun', 'kya', 'kaise', 'kahan', 'nahi', 'haan', 'ji',
]);

const cap = (w: string) => (/^[a-z]/.test(w) ? w[0].toUpperCase() + w.slice(1) : w);
const clean = (w: string) => w.replace(/[।॥,.!?;:"'“”‘’()]/g, '').trim();

function plausible(word: string): boolean {
  const w = clean(word);
  if (w.length < 2 || w.length > 20) return false;
  if (/\d/.test(w)) return false;
  if (NOT_A_NAME.has(w.toLowerCase())) return false;
  return /^[\p{L}\p{M}]+$/u.test(w);
}

/** One or two name words starting at `words[i]` ("राहुल शर्मा"), or null. */
function nameAt(words: string[], i: number, place: string | null = null): string | null {
  const first = words[i];
  if (!first || !plausible(first)) return null;
  // "Rahul, Silk Board ke paas": a comma / full stop ends the name, and a place is never a surname.
  const stop = /[,.।!?;:]$/.test(first);
  const candidate = words[i + 1];
  const second = !stop && candidate && !(place && place.toLowerCase().startsWith(clean(candidate).toLowerCase())) ? candidate : undefined;
  const endWords = new Set(['है', 'हैं', 'हूँ', 'हूं', 'बोल', 'here', 'speaking', 'hai', 'hoon', 'bol', 'and', 'और', 'aur', 'ji', 'जी']);
  const two = second && plausible(second) && !endWords.has(clean(second).toLowerCase()) && /^[A-Zऀ-ॿ]/.test(clean(second)) && /^[A-Zऀ-ॿ]/.test(clean(first));
  return [clean(first), two ? clean(second) : null].filter(Boolean).map((w) => cap(w as string)).join(' ');
}

export function extractCallerName(text: string, nameQuestionOpen = false): CallerNameResult {
  const t = text.trim();
  if (!t) return null;
  const place = extractLandmark(t)?.text ?? null;
  if (DECLINE_RE.test(t)) return { kind: 'anonymous' };
  const words = t.split(/\s+/);
  const lower = words.map((w) => clean(w).toLowerCase());
  // "मेरा नाम X है" / "naam X hai" / "my name is X" / "name is X"
  for (let i = 0; i < lower.length; i++) {
    const w = lower[i];
    if (w === 'नाम' || w === 'naam' || w === 'name') {
      let j = i + 1;
      if (lower[j] === 'is' || lower[j] === 'है' || lower[j] === 'hai' || lower[j] === 'तो' || lower[j] === 'to') j += 1;
      const n = nameAt(words, j, place);
      if (n) return { kind: 'name', name: n };
    }
  }
  // "मैं अमित बोल रहा हूँ" / "main Amit bol raha hoon" / "this is Amit" / "Amit here" / "Amit speaking"
  for (let i = 0; i < lower.length; i++) {
    if ((lower[i] === 'मैं' || lower[i] === 'main' || lower[i] === 'mai') && /^(?:बोल|bol)/.test(lower[i + 2] ?? '')) {
      const n = nameAt(words, i + 1, place);
      if (n) return { kind: 'name', name: n };
    }
    if (lower[i] === 'this' && lower[i + 1] === 'is') {
      const n = nameAt(words, i + 2, place);
      if (n && !place) return { kind: 'name', name: n };
    }
    if ((lower[i] === "i'm" || lower[i] === 'im' || (lower[i] === 'i' && lower[i + 1] === 'am')) && /^[A-Z]/.test(clean(words[lower[i] === 'i' ? i + 2 : i + 1] ?? ''))) {
      const n = nameAt(words, lower[i] === 'i' ? i + 2 : i + 1, place);
      if (n) return { kind: 'name', name: n };
    }
  }
  // A bare name answering "आपका नाम क्या है?" ("Rahul", "राहुल जी", "प्रांजल")
  if (nameQuestionOpen) {
    const content = words.map(clean).filter((w) => w && !['जी', 'ji', 'हाँ', 'हां', 'haan', 'yes', 'है', 'hai'].includes(w.toLowerCase()));
    if (content.length >= 1 && content.length <= 2 && !detectFlags(t).length && !extractLandmark(t) && normalize(t).split(' ').length <= 3) {
      const n = nameAt(content, 0);
      if (n && content.every((w) => plausible(w))) return { kind: 'name', name: n };
    }
  }
  return null;
}
