/**
 * OPTIONAL Vercel function: /api/referral - sends the Hospital Referral Email.
 *
 * GET  -> { enabled: boolean }   (true only when an email provider is configured)
 * POST { subject, text, recipient } -> 200 { sent: true, mode: 'sent', id }
 *                                   | 200 { sent: false, mode: 'receipt' }   (no provider: the app logs a receipt)
 *                                   | 502 { sent: false, mode: 'receipt', reason }  | 400 | 429
 *
 * Provider: Resend (RESEND_API_KEY + REFERRAL_EMAIL_FROM + REFERRAL_EMAIL_TO). The hospitals are
 * fictional, so mail only ever goes to the fixed REFERRAL_EMAIL_TO inbox from the server env;
 * the request can't choose a recipient. Keys stay server-side and are never echoed.
 */
import { json, readProcessEnv, type FetchLike } from './_lib/twilio.js';

export interface ReferralEnv {
  RESEND_API_KEY?: string;
  REFERRAL_EMAIL_FROM?: string;
  REFERRAL_EMAIL_TO?: string;
}

export const RESEND_URL = 'https://api.resend.com/emails';
export const MAX_SUBJECT = 200;
export const MAX_TEXT = 6000;
export const REFERRAL_MAX_PER_MINUTE = 10;
const TIMEOUT_MS = 6000;

export const referralEmailEnabled = (env: ReferralEnv) => Boolean(env.RESEND_API_KEY && env.REFERRAL_EMAIL_FROM && env.REFERRAL_EMAIL_TO);

function readEnv(): ReferralEnv {
  const e = readProcessEnv();
  return { RESEND_API_KEY: e.RESEND_API_KEY, REFERRAL_EMAIL_FROM: e.REFERRAL_EMAIL_FROM, REFERRAL_EMAIL_TO: e.REFERRAL_EMAIL_TO };
}

let windowStart = 0;
let windowCount = 0;
/** Tests. */
export function resetReferralRateLimit(): void {
  windowStart = 0;
  windowCount = 0;
}

export async function handleReferral(body: unknown, env: ReferralEnv, fetchImpl: FetchLike = fetch, now = Date.now()) {
  const b = (body && typeof body === 'object' ? body : {}) as { subject?: unknown; text?: unknown; recipient?: unknown };
  if (typeof b.subject !== 'string' || typeof b.text !== 'string' || !b.subject.trim() || !b.text.trim() || b.subject.length > MAX_SUBJECT || b.text.length > MAX_TEXT) {
    return { status: 400, body: { sent: false, error: 'Expected { subject, text }' } };
  }
  if (!referralEmailEnabled(env)) return { status: 200, body: { sent: false, mode: 'receipt' } };
  if (now - windowStart > 60_000) {
    windowStart = now;
    windowCount = 0;
  }
  if (++windowCount > REFERRAL_MAX_PER_MINUTE) return { status: 429, body: { sent: false, mode: 'receipt', reason: 'rate_limited' } };
  const label = typeof b.recipient === 'string' ? b.recipient.slice(0, 120) : 'Receiving ER desk';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetchImpl(RESEND_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.REFERRAL_EMAIL_FROM, to: [env.REFERRAL_EMAIL_TO], subject: b.subject, text: `[For: ${label}]\n\n${b.text}` }),
      signal: ctrl.signal,
    });
    if (!r.ok) return { status: 502, body: { sent: false, mode: 'receipt', reason: `resend_http_${r.status}` } };
    const j = (await r.json().catch(() => ({}))) as { id?: unknown };
    return { status: 200, body: { sent: true, mode: 'sent', id: typeof j.id === 'string' ? j.id : null } };
  } catch {
    return { status: 502, body: { sent: false, mode: 'receipt', reason: ctrl.signal.aborted ? 'resend_timeout' : 'resend_network' } };
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(): Promise<Response> {
  return json(200, { enabled: referralEmailEnabled(readEnv()) });
}

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(400, { sent: false, error: 'Invalid JSON' });
  }
  const r = await handleReferral(body, readEnv());
  return json(r.status, r.body);
}
