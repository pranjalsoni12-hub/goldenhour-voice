import type { ChatMessage } from '../types';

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

/** Plain-text form of an entry for the real WhatsApp mirror (Twilio sandbox). */
export function whatsappText(e: CompanionEntry): string | null {
  const m = e.message;
  if (m.kind === 'gps' && m.lat !== undefined && m.lng !== undefined) {
    return `${e.prefix} 📍 लाइव लोकेशन: https://maps.google.com/?q=${m.lat.toFixed(5)},${m.lng.toFixed(5)}`;
  }
  if (m.kind === 'photo') return `${e.prefix} 📷 फ़ोटो एम्बुलेंस टीम को भेजी गई`;
  if (m.kind === 'guide' && m.guide) return `${e.prefix} ${m.text ?? ''}`.trim();
  if (m.text) return `${e.prefix} ${m.text}`;
  return null;
}
