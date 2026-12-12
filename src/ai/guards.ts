import { wordsToDigits } from '../logic/numbers';
import { contextNumbers } from './aiContext';
import type { AiVitalsPatch } from './chatClient';
import { violatesPersona, violatesSafety } from './safety';

/**
 * Client-side checks on every AI reply before it is spoken (the server already ran the safety
 * and persona backstops; these add the live-call rules). A failed check means the engine speaks
 * its scripted line instead.
 */
export interface GuardInput {
  /** What the person just said (numbers they said may be echoed back). */
  utterance: string;
  /** The scripted line the app would have said (its numbers are allowed too). */
  plannedInstruction?: string;
  /** buildAiContext() snapshot sent with the request. */
  ctx: Record<string, unknown>;
  /** Bystander asked for English: Latin replies are right (male forms are still checked). */
  english?: boolean;
}

export type GuardResult = { ok: true } | { ok: false; reason: string };
const ok: GuardResult = { ok: true };
const fail = (reason: string): GuardResult => ({ ok: false, reason });

export const MAX_SPOKEN_SENTENCE = 140;
const DEVANAGARI_DIGITS = '०१२३४५६७८९';
/** Always fine to say: the emergency numbers. */
const SERVICE_NUMBERS = new Set([108, 112]);

/** Numbers in a text: digits (Latin or Devanagari) and number words ("nabbe", "ninety five"). */
export function numbersIn(text: string): number[] {
  const latin = text.replace(/[०-९]/g, (d) => String(DEVANAGARI_DIGITS.indexOf(d)));
  const words = wordsToDigits(latin.toLowerCase().replace(/[,.!?।]/g, ' '));
  return [...`${latin} ${words}`.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
}

const sentencesOf = (reply: string) => reply.split(/(?<=[.!?।])\s+/).map((x) => x.trim()).filter(Boolean);

/** A sentence about the ambulance's distance / arrival: its numbers must be the live ones. */
const AMBULANCE_SENTENCE = /एम्बुलेंस|एंबुलेंस|अम्बुलेंस|\b108\b|किलोमीटर|किमी|दूर|पहुँच|पहुंच|आ जाएगी|आ जैहै|ambulance|\beta\b|\bkm\b|kilomet/i;
/** Basic-phone call: nothing that needs WhatsApp or a screen. */
/** Anything that needs a smartphone (WhatsApp, the live link, pictures) - never said on a basic phone; WhatsApp never at all. */
const NEEDS_WHATSAPP = /व्हाट्स|वॉट्स|वाट्स|whats\s?app|लिंक|गाइड भेज|तस्वीर|कार्ड|फ़ोटो भेज|फोटो भेज|वीडियो/i;
const WHATSAPP_WORD = /व्हाट्स|वॉट्स|वाट्स|whats\s?app/i;
/** Compression coaching (CPR must only start from the local trigger / the breathing answer). */
const CPR_COACHING = /सीपीआर|छाती|\bcpr\b|compression|chest|ज़ोर से और तेज़|जोर से और तेज़/i;

export const coachesCpr = (reply: string) => CPR_COACHING.test(reply);

type Leg = { km: number; minutes: number };
/** Every context snapshot inside ctx (a clinical check may pass {before, after} around an action). */
function snapshots(ctx: Record<string, unknown>): Array<Record<string, unknown>> {
  if ('before' in ctx || 'after' in ctx) return [ctx.before, ctx.after].filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
  return [ctx];
}

/** Live ambulance km / minutes (±1 minute: the unit keeps moving while the model answers). */
function liveEtaNumbers(ctx: Record<string, unknown>): Set<number> {
  const out = new Set<number>();
  for (const snap of snapshots(ctx)) {
    const amb = snap.ambulance as { toScene?: Leg; toHospital?: Leg } | null | undefined;
    for (const leg of [amb?.toScene, amb?.toHospital]) {
      if (!leg) continue;
      out.add(leg.km);
      out.add(Math.round(leg.km));
      for (const d of [-1, 0, 1]) out.add(leg.minutes + d);
    }
  }
  return out;
}

/** First word of each hospital name ("Electronic", "Hosur", "Silk"...): a sentence naming one may use its numbers. */
function hospitalWords(ctx: Record<string, unknown>): string[] {
  const words = new Set<string>();
  for (const snap of snapshots(ctx)) {
    for (const h of (snap.hospitals as Array<{ name?: string }> | undefined) ?? []) {
      const w = h.name?.split(/\s+/)[0];
      if (w) words.add(w.toLowerCase());
    }
  }
  return [...words];
}

/** A clinical sentence about OUR ambulance's ETA / distance (not a named hospital's). */
const OWN_ETA_SENTENCE = /\beta\b|minutes? (?:out|away)|\bwe(?:'re| are)\b|\barriv|\breach|\bkm\b|kilomet|accident site/i;

/** Bystander reply: safe, Devanagari / feminine, short sentences, no WhatsApp on a basic phone, live ETA numbers. */
export function bystanderReplyOk(reply: string, g: GuardInput): GuardResult {
  if (violatesSafety(reply)) return fail('unsafe first-aid advice');
  // Honest state: no "ambulance on its way / N minutes" before the location is locked.
  if (g.ctx.locationLocked === false && claimsDispatch(reply)) return fail('claims a dispatch with no location locked');
  // Never the same words twice in a row (a looped warning is not an answer).
  const last = Array.isArray(g.ctx.last2AssistantReplies) ? (g.ctx.last2AssistantReplies as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  if (last.some((x) => sameWords(x, reply))) return fail('repeats one of the last two replies');
  if (violatesPersona(reply, g.english ? 'emt' : 'bystander')) return fail('Roman letters or a male form');
  const sentences = sentencesOf(reply);
  if (sentences.some((x) => x.length > MAX_SPOKEN_SENTENCE)) return fail(`a sentence over ${MAX_SPOKEN_SENTENCE} characters`);
  if (g.ctx.smartphone === false && NEEDS_WHATSAPP.test(reply)) return fail('mentions the link / pictures on a basic-phone call');
  if (WHATSAPP_WORD.test(reply)) return fail('mentions WhatsApp (the companion is the SMS live link)');
  const echo = new Set([...numbersIn(g.utterance), ...numbersIn(g.plannedInstruction ?? '')]);
  const live = liveEtaNumbers(g.ctx);
  for (const x of sentences) {
    if (!AMBULANCE_SENTENCE.test(x)) continue; // first-aid counts ("30 बार", "5–10 मिनट") are fine
    for (const n of numbersIn(x)) {
      if (!SERVICE_NUMBERS.has(n) && !live.has(n) && !echo.has(n)) return fail(`ambulance number ${n} is not the live one`);
    }
  }
  return ok;
}

const AMBULANCE_WORD = /एम्बुलेंस|एंबुलेंस|ambulance|108|गाड़ी|टीम/i;
const DISPATCH_WORD = /निकल\s*चुकी|रवाना|भेज\s*(?:दी|दिया|रही|रहे)|आ\s*रही|पहुँच|पहुंच|मिनट|on\s*(?:its|the)\s*way|dispatched|has\s*left|coming|minutes?\s*away|will\s*reach/i;
const NOT_YET = /नहीं|तभी|जैसे\s*ही|बताइए|भेजिए|भेज\s*पाऊँगी|not\s*yet|as\s*soon\s*as|once\s*you|tell\s*me|need\s*your/i;

/** A sentence that says the unit is dispatched / coming / N minutes away (and is not "only once you tell me"). */
export function claimsDispatch(reply: string): boolean {
  return sentencesOf(reply).some((x) => AMBULANCE_WORD.test(x) && DISPATCH_WORD.test(x) && !NOT_YET.test(x));
}

const words = (t: string) => t.toLowerCase().replace(/[।॥,.!?;:"'“”‘’—–-]/g, ' ').split(/\s+/).filter(Boolean).join(' ');
const sameWords = (a: string, b: string) => words(a) === words(b);

/** EMT / ER reply: safe, no male Hindi forms, and every number grounded in the live context. */
export function clinicalReplyOk(reply: string, g: GuardInput): GuardResult {
  if (violatesSafety(reply)) return fail('unsafe advice');
  if (violatesPersona(reply, 'emt')) return fail('a male Hindi form');
  const echo = new Set([...numbersIn(g.utterance), ...numbersIn(g.plannedInstruction ?? '')]);
  // Our own ETA / distance must be the live 108 numbers (another hospital's minutes don't count).
  const live = liveEtaNumbers(g.ctx);
  const names = hospitalWords(g.ctx);
  for (const x of sentencesOf(reply)) {
    if (!OWN_ETA_SENTENCE.test(x) || names.some((w) => x.toLowerCase().includes(w))) continue;
    for (const n of numbersIn(x)) {
      if (!SERVICE_NUMBERS.has(n) && !live.has(n) && !echo.has(n)) return fail(`ETA number ${n} is not the live one`);
    }
  }
  const known = contextNumbers(g.ctx);
  for (const n of echo) known.add(n);
  for (const n of numbersIn(reply)) {
    if (SERVICE_NUMBERS.has(n) || known.has(n)) continue;
    // Minutes / km move while the model answers; vitals (>= 30) must match exactly.
    if (n < 30 && (known.has(n - 1) || known.has(n + 1))) continue;
    return fail(`number ${n} is not in the live context`);
  }
  return ok;
}

/** EMT vitals from the model: only values the crew actually said. */
export function groundedVitals(patch: AiVitalsPatch | undefined, utterance: string): AiVitalsPatch {
  const said = new Set(numbersIn(utterance));
  const out: AiVitalsPatch = {};
  for (const [k, v] of Object.entries(patch ?? {}) as Array<[keyof AiVitalsPatch, number]>) if (said.has(v)) out[k] = v;
  return out;
}
