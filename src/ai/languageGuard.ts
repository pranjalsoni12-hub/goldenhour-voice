/**
 * Pre-display / pre-TTS language guard for AI replies (synchronous, well under 1 ms).
 *
 * The voices are pinned (bystander: Hindi; EMT / ER / Hub: English), so a reply in the wrong
 * language or script is not just odd - it is read aloud wrongly. A rejected reply is treated as
 * a failed AI turn: the server tries its next provider, and the app speaks its own scripted line.
 *  - any screen: other Indic scripts, Arabic / Urdu script, or meta-AI talk ("as an AI");
 *  - EMT / ER / Hub: more than 2 Devanagari characters (clinical screens stay pure English);
 *  - bystander: Marathi markers (आहे, आहेत, तुम्ही, काय झाले, नाही) or mostly-English prose.
 */
export type GuardRole = 'bystander' | 'emt' | 'er' | 'hub';
export type LanguageViolation = 'script' | 'meta' | 'devanagari' | 'marathi' | 'english';

const OTHER_INDIC = /[ঀ-෿]/;
const ARABIC = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/;
const META = /\bas an ai\b|\blanguage model\b|\bi am an ai\b|\bi'm an ai\b|\bas a virtual assistant\b/i;
const DEVANAGARI_G = /[ऀ-ॿ]/g;
const MARATHI = /(?:^|[\s,.!?।"'])(?:आहे|आहेत|तुम्ही|काय झाले|नाही)(?=$|[\s,.!?।"'])/;
/** English words a Hindi dispatcher really says. */
const ALLOWED_EN = /\b(?:CPR|WhatsApp|108|BP|ETA|EMT|GPS|OK)\b/gi;
const BYSTANDER_MAX_ASCII = 0.55;

export function languageViolation(reply: string, role: GuardRole, opts: { english?: boolean } = {}): LanguageViolation | null {
  if (OTHER_INDIC.test(reply) || ARABIC.test(reply)) return 'script';
  if (META.test(reply)) return 'meta';
  // Clinical screens - and a bystander who asked for English - get English only.
  if (role !== 'bystander' || opts.english) return (reply.match(DEVANAGARI_G)?.length ?? 0) > 2 ? 'devanagari' : null;
  if (MARATHI.test(reply)) return 'marathi';
  const rest = reply.replace(ALLOWED_EN, ' ');
  const letters = rest.match(/[\p{L}\p{M}]/gu)?.length ?? 0;
  const ascii = rest.match(/[A-Za-z]/g)?.length ?? 0;
  return letters >= 6 && ascii / letters > BYSTANDER_MAX_ASCII ? 'english' : null;
}

export const violatesLanguage = (reply: string, role: GuardRole, opts: { english?: boolean } = {}): boolean => languageViolation(reply, role, opts) !== null;
