/**
 * Spoken replies stay crisp on every clinical screen: never read an 8-item checklist aloud.
 *  - a sentence carrying a list of 5+ comma-separated items keeps the first 3 and says how
 *    many more are on screen;
 *  - the "(demo)" screen label is never spoken.
 */
const DEMO_LABEL = /\s*\(demo\)/gi;
export const MAX_SPOKEN_LIST = 3;

export const stripDemoLabel = (text: string) => text.replace(DEMO_LABEL, '');

/** "bay, team, airway, resus, blood, TXA and CT are not ready" -> "bay, team, airway and 4 more — on screen." */
export function summarizeLongLists(text: string, keep = MAX_SPOKEN_LIST): string {
  if ((text.match(/,/g) ?? []).length < 4) return text;
  // Sentence ends only where punctuation is followed by a space ("4.3 km" stays whole).
  const sentences = text.split(/(?<=[.!?।])\s+/);
  return sentences
    .map((sentence) => {
      const end = /[.!?।]$/.test(sentence.trim()) ? sentence.trim().slice(-1) : '';
      const body = end ? sentence.trim().slice(0, -1) : sentence.trim();
      const parts = body.split(/\s*,\s*/);
      if (parts.length < 5) return sentence.trim();
      // The last part may be "X and Y are not ready": count both items.
      const tail = parts[parts.length - 1].split(/\s+(?:and|or|aur)\s+/i);
      const total = parts.length - 1 + Math.min(tail.length, 2);
      return `${parts.slice(0, keep).join(', ')} and ${total - keep} more — on screen${end || '.'}`;
    })
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const crispSpoken = (text: string) => summarizeLongLists(stripDemoLabel(text));
