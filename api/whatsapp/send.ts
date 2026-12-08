/**
 * OPTIONAL Vercel function: POST /api/whatsapp/send - mirrors the in-app companion feed
 * to a real WhatsApp chat through the Twilio WhatsApp Sandbox, sent by GoldenHour Voice
 * only (speaker-labelled transcript lines + first-aid guide clips).
 *
 * Body:  { text: string (<= 1000 chars), guide?: 'cpr' | 'recovery' | 'bleeding' }
 * Reply: 200 { ok: true, sid } | 429 | 503 { ok: false } | 400
 *
 * Recipient is the fixed DEMO_WHATSAPP_TO from the server env. A guide clip is attached
 * as MediaUrl only when GUIDE_MEDIA_BASE_URL points at publicly hosted MP4s
 * (<base>/cpr.mp4 ...). WhatsApp rejects MP4s without an audio track (error 63005), so
 * host clips with a silent AAC track - see README.
 */
import { json, readProcessEnv, twilioPost, type FetchLike } from '../_lib/twilio.js';

export interface WhatsAppEnv {
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_WHATSAPP_FROM?: string;
  DEMO_WHATSAPP_TO?: string;
  GUIDE_MEDIA_BASE_URL?: string;
}

export const GUIDES = ['cpr', 'recovery', 'bleeding'] as const;
export type GuideId = (typeof GUIDES)[number];
export const MAX_WA_TEXT = 1000;
/** Per-instance rate limit: plenty for one live call, useless for spam. */
export const WA_MAX_PER_MINUTE = 40;

export const whatsappEnabled = (env: WhatsAppEnv) =>
  Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_WHATSAPP_FROM && env.DEMO_WHATSAPP_TO);

function readEnv(): WhatsAppEnv {
  const e = readProcessEnv();
  return {
    TWILIO_ACCOUNT_SID: e.TWILIO_ACCOUNT_SID,
    TWILIO_AUTH_TOKEN: e.TWILIO_AUTH_TOKEN,
    TWILIO_WHATSAPP_FROM: e.TWILIO_WHATSAPP_FROM,
    DEMO_WHATSAPP_TO: e.DEMO_WHATSAPP_TO,
    GUIDE_MEDIA_BASE_URL: e.GUIDE_MEDIA_BASE_URL,
  };
}

const wa = (n: string) => (n.startsWith('whatsapp:') ? n : `whatsapp:${n}`);

/** Public clip URL for a guide, or null when no media host is configured. */
export function guideMediaUrl(base: string | undefined, guide: GuideId): string | null {
  if (!base || !/^https:\/\//.test(base)) return null;
  return `${base.replace(/\/+$/, '')}/${guide}.mp4`;
}

let sent: number[] = [];
/** Tests only. */
export const resetWhatsAppRate = () => {
  sent = [];
};

export async function handleWhatsApp(body: unknown, env: WhatsAppEnv, fetchImpl: FetchLike = fetch, now = Date.now()) {
  if (!whatsappEnabled(env)) return { status: 503, body: { ok: false } };
  const b = (body && typeof body === 'object' ? body : {}) as { text?: unknown; guide?: unknown };
  const text = typeof b.text === 'string' ? b.text.trim().slice(0, MAX_WA_TEXT) : '';
  if (!text) return { status: 400, body: { ok: false, error: 'Expected { text, guide? }' } };
  const guide = GUIDES.includes(b.guide as GuideId) ? (b.guide as GuideId) : null;
  sent = sent.filter((t) => now - t < 60_000);
  if (sent.length >= WA_MAX_PER_MINUTE) return { status: 429, body: { ok: false, error: 'rate limit' } };
  sent.push(now);

  const params: Record<string, string> = { From: wa(env.TWILIO_WHATSAPP_FROM!), To: wa(env.DEMO_WHATSAPP_TO!), Body: text };
  const media = guide ? guideMediaUrl(env.GUIDE_MEDIA_BASE_URL, guide) : null;
  if (media) params.MediaUrl = media;
  const r = await twilioPost(fetchImpl, env.TWILIO_ACCOUNT_SID!, env.TWILIO_AUTH_TOKEN!, 'Messages', params);
  return r.ok ? { status: 200, body: { ok: true, sid: r.sid, media: Boolean(media) } } : { status: 503, body: { ok: false } };
}

export function GET(): Response {
  const env = readEnv();
  return json(200, { enabled: whatsappEnabled(env), media: Boolean(guideMediaUrl(env.GUIDE_MEDIA_BASE_URL, 'cpr')) });
}

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(400, { ok: false, error: 'Invalid JSON' });
  }
  const r = await handleWhatsApp(body, readEnv());
  return json(r.status, r.body);
}
