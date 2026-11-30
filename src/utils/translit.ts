/**
 * Lightweight Devanagari -> Latin transliteration.
 * Chrome's hi-IN recogniser returns Devanagari; jsPDF's built-in fonts are
 * Latin-only, so the MLC report transliterates before printing.
 */
const INDEPENDENT: Record<string, string> = {
  अ: 'a', आ: 'aa', इ: 'i', ई: 'ee', उ: 'u', ऊ: 'oo', ऋ: 'ri',
  ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऑ: 'o', ऍ: 'e',
};

const MATRA: Record<string, string> = {
  'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri',
  'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e',
};

const CONSONANT: Record<string, string> = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n',
  च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'n',
  ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n',
  त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm',
  य: 'y', र: 'r', ल: 'l', व: 'v', श: 'sh', ष: 'sh', स: 's', ह: 'h', ळ: 'l',
};

const NUKTA_FORM: Record<string, string> = { क: 'q', ख: 'kh', ग: 'gh', ज: 'z', ड: 'r', ढ: 'rh', फ: 'f', य: 'y' };
const SIGNS: Record<string, string> = { 'ं': 'n', 'ँ': 'n', 'ः': 'h' };
const VIRAMA = '्';
const NUKTA = '़';
const DIGITS = '०१२३४५६७८९';

function isDevanagariWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  if (code < 0x0900 || code > 0x097f) return false;
  return !(code === 0x0964 || code === 0x0965 || (code >= 0x0966 && code <= 0x096f));
}

export function transliterate(input: string): string {
  const s = input.normalize('NFD');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const cons = CONSONANT[ch];
    if (cons !== undefined) {
      let base = cons;
      let j = i + 1;
      if (s[j] === NUKTA) {
        base = NUKTA_FORM[ch] ?? cons;
        j += 1;
      }
      const next = s[j];
      if (next === VIRAMA) {
        out += base;
        i = j;
        continue;
      }
      if (next !== undefined && MATRA[next] !== undefined) {
        out += base + MATRA[next];
        i = j;
        continue;
      }
      // Drop the inherent "a" at the end of a word (kaam, not kaama).
      out += isDevanagariWordChar(next) ? `${base}a` : base;
      i = j - 1;
      continue;
    }
    if (INDEPENDENT[ch] !== undefined) {
      out += INDEPENDENT[ch];
      continue;
    }
    if (SIGNS[ch] !== undefined) {
      out += SIGNS[ch];
      continue;
    }
    if (ch === NUKTA || ch === VIRAMA) continue;
    const digit = DIGITS.indexOf(ch);
    if (digit >= 0) {
      out += String(digit);
      continue;
    }
    if (ch === '।' || ch === '॥') {
      out += '.';
      continue;
    }
    out += ch;
  }
  return out;
}

const ASCII_MAP: Record<string, string> = {
  '·': '-', '•': '-', '–': '-', '—': '-', '→': '->', '≤': '<=', '≥': '>=',
  '“': '"', '”': '"', '‘': "'", '’': "'", '…': '...', '₂': '2', '°': ' deg',
};

/** Make any string safe for jsPDF's Latin-1 core fonts. */
export function pdfSafe(text: string): string {
  return transliterate(text)
    .replace(/[·•–—→≤≥“”‘’…₂°]/g, (c) => ASCII_MAP[c] ?? '')
    .replace(/[^\x20-\x7E\n]/g, '');
}
