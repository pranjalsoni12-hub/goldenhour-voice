import { displayText, lineByKey } from '../logic/firstAid';
import { GUIDE_CARDS } from '../logic/guides';
import type { ChatMessage, Dialect, GuideId, SharedState } from '../types';

/**
 * WhatsApp companion feed, sole-sender model. The bystander is on a live phone call, so
 * WhatsApp can't send anything on their behalf: EVERY entry is an incoming message from
 * "GoldenHour Voice". What the bystander said is relayed as a transcript line prefixed
 * "मददगार:" (or "Bystander:"); what the bot said is prefixed "GoldenHour Voice:".
 * Ambulance (EMT) photos are clinical and never appear here.
 */
export type LabelLang = 'hi' | 'en';
export type CompanionSpeaker = 'bot' | 'bystander';

export const SENDER_NAME = 'GoldenHour Voice';
export const BOT_PREFIX = 'GoldenHour Voice:';
export const BYSTANDER_PREFIX: Record<LabelLang, string> = { hi: 'मददगार:', en: 'Bystander:' };

export interface CompanionEntry {
  /** Always true - the invariant this module exists for. */
  incoming: true;
  sender: typeof SENDER_NAME;
  speaker: CompanionSpeaker;
  prefix: string;
  message: ChatMessage;
}

export function speakerOf(m: ChatMessage): CompanionSpeaker {
  // The GPS pin is shared by the app itself; a photo is the bystander's (relayed).
  if (m.kind === 'gps') return 'bot';
  return m.from === 'bystander' ? 'bystander' : 'bot';
}

export function companionView(messages: readonly ChatMessage[], labelLang: LabelLang = 'hi'): CompanionEntry[] {
  return messages
    .filter((m) => m.from !== 'emt')
    .map((m) => {
      const speaker = speakerOf(m);
      return {
        incoming: true as const,
        sender: SENDER_NAME,
        speaker,
        prefix: speaker === 'bot' ? BOT_PREFIX : BYSTANDER_PREFIX[labelLang],
        message: m,
      };
    });
}

/** Media a real WhatsApp chat can carry: the GPS pin, the caller's photo, the 108 tracking card, a guide card. */
export const isMediaKind = (m: ChatMessage) => m.kind === 'gps' || m.kind === 'photo' || m.kind === 'ambulance' || m.kind === 'guide';

type GuideState = Pick<SharedState, 'phase' | 'handoffAt' | 'bystanderStepStatus'>;

/**
 * A guide card is shown only while what it teaches is happening: the CPR guide while CPR runs,
 * the bleeding guide until that step is done (or could not be done), the recovery guide until the
 * crew takes over. Breathing back (CPR ends) or the handoff clears every card at once.
 */
export function guideLive(guide: GuideId, s: GuideState): boolean {
  if (s.handoffAt !== null) return false;
  if (guide === 'cpr') return s.phase === 'cpr';
  if (s.phase === 'cpr') return false;
  if (guide === 'bleeding') return !(s.bystanderStepStatus ?? []).some((g) => g.stepId === 'bleeding');
  return true;
}

/**
 * The WhatsApp Media card on Tab 1: ONLY real WhatsApp media - never a spoken line of the 108
 * call (those are the call's live captions). Guide cards only while live (guideLive).
 */
export function mediaView(s: Pick<SharedState, 'messages'> & GuideState): CompanionEntry[] {
  return companionView(s.messages).filter((e) => {
    const m = e.message;
    if (!isMediaKind(m)) return false;
    if (m.kind === 'photo') return Boolean(m.imageUrl);
    // An approximate fallback point is not a shared location: the badge says "approx." instead.
    if (m.kind === 'gps') return m.gpsSource !== 'fallback';
    if (m.kind === 'guide') return Boolean(m.guide) && guideLive(m.guide!, s);
    return true;
  });
}

/** Text of an entry as the bystander sees it (Bundeli in बुंदेली mode for script lines and guides). */
export function entryText(e: CompanionEntry, dialect: Dialect = 'hi'): string | undefined {
  const m = e.message;
  if (m.kind === 'guide' && m.guide) return dialect === 'bun' ? GUIDE_CARDS[m.guide].bun : m.text;
  return displayText(m, dialect);
}

/** Plain-text form of an entry for the real WhatsApp mirror (Twilio sandbox). */
export function whatsappText(e: CompanionEntry, dialect: Dialect = 'hi'): string | null {
  const m = e.message;
  const text = entryText(e, dialect);
  if (m.kind === 'gps' && m.lat !== undefined && m.lng !== undefined) {
    return `${e.prefix} 📍 लाइव लोकेशन: https://maps.google.com/?q=${m.lat.toFixed(5)},${m.lng.toFixed(5)}`;
  }
  if (m.kind === 'photo') return `${e.prefix} 📷 फ़ोटो एम्बुलेंस टीम को भेजी गई`;
  if (m.kind === 'ambulance') {
    const origin = typeof window !== 'undefined' && window.location ? window.location.origin : '';
    return `${e.prefix} ${m.text ?? '🚑 108 एम्बुलेंस रवाना'} · लाइव ट्रैक करें: ${origin}/?view=track`;
  }
  if (m.kind === 'guide' && m.guide) return `${e.prefix} ${text ?? ''}`.trim();
  if (text) return `${e.prefix} ${text}`;
  return null;
}

/** One line of what was said on a voice-only call (no cards, photos or the ambulance card). */
export interface VoiceCaption {
  id: string;
  speaker: CompanionSpeaker;
  text: string;
  subtitle?: string;
  ts: number;
}

/**
 * Live captions for a voice-only bystander (basic phone, no WhatsApp): the spoken lines of the
 * call in order, bot and bystander only. Guide cards, photos, the GPS pin and the 108 tracking
 * card are WhatsApp items and are left out.
 */
export function voiceCaptions(messages: readonly ChatMessage[], dialect: Dialect = 'hi', lang: 'hi' | 'en' = 'hi'): VoiceCaption[] {
  const out: VoiceCaption[] = [];
  for (const m of messages) {
    if (m.kind !== 'text' || (m.from !== 'bot' && m.from !== 'bystander')) continue;
    // English mode: the agent's lines are captioned in the English that is being spoken. In Hindi
    // a script line is captioned in Devanagari - exactly what was said - never the romanised copy
    // (a live test showed "Kaan-naak se khoon…" next to Devanagari AI lines).
    const line = m.from === 'bot' && m.lineKey ? lineByKey(m.lineKey) : undefined;
    const generated = m.from === 'bot' && !line ? (dialect === 'bun' && m.bun ? m.bun : m.dev) : undefined;
    const spoken = line ? (dialect === 'bun' && line.bun ? line.bun : line.dev) : generated;
    const text = (lang === 'en' && m.from === 'bot' && m.subtitle) || spoken || displayText(m, dialect) || m.text;
    if (text) out.push({ id: m.id, speaker: m.from, text, subtitle: m.subtitle, ts: m.ts });
  }
  return out;
}
