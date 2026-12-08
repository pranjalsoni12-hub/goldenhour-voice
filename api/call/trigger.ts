/**
 * OPTIONAL Vercel function: POST /api/call/trigger - places a live dispatch-alert phone
 * call through Twilio Voice to the fixed DEMO_TO_NUMBER.
 *
 * Body:  { caseId?: string, lat?: number, lng?: number, flags: string[], cpr: boolean }
 * Reply: 200 { ok: true, sid } | 429 (cooldown) | 503 { ok: false } (not configured / failed) | 400
 *
 * The callee number comes only from the server env (never from the request), message
 * text is built here from validated fields (no free text reaches TwiML), and one call
 * per 60 s is allowed per instance - a public endpoint can't be used to dial anyone.
 * Without the four env vars GET reports { enabled: false } and the app shows its
 * in-app "incoming call" simulation instead.
 */
import { alertSpeech, isFlag, type AlertInput } from '../../src/logic/dispatchAlert.js';
import { json, readProcessEnv, twilioPost, xmlEscape, type FetchLike } from '../_lib/twilio.js';

export { alertSpeech };

export interface CallEnv {
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_FROM_NUMBER?: string;
  DEMO_TO_NUMBER?: string;
}

export const CALL_COOLDOWN_MS = 60_000;
export const ALERT_VOICE = 'Polly.Aditi';

export const callEnabled = (env: CallEnv) =>
  Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM_NUMBER && env.DEMO_TO_NUMBER);

function readEnv(): CallEnv {
  const e = readProcessEnv();
  return {
    TWILIO_ACCOUNT_SID: e.TWILIO_ACCOUNT_SID,
    TWILIO_AUTH_TOKEN: e.TWILIO_AUTH_TOKEN,
    TWILIO_FROM_NUMBER: e.TWILIO_FROM_NUMBER,
    DEMO_TO_NUMBER: e.DEMO_TO_NUMBER,
  };
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

export function parseAlert(body: unknown): AlertInput | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const flags = Array.isArray(b.flags) ? b.flags.filter(isFlag).slice(0, 8) : [];
  const caseId = typeof b.caseId === 'string' && /^[A-Za-z0-9-]{1,40}$/.test(b.caseId) ? b.caseId : undefined;
  const lat = finite(b.lat) && Math.abs(b.lat) <= 90 ? b.lat : undefined;
  const lng = finite(b.lng) && Math.abs(b.lng) <= 180 ? b.lng : undefined;
  return { caseId, lat, lng, flags, cpr: b.cpr === true };
}

export function buildAlertTwiml(a: AlertInput): string {
  const say = `<Say language="hi-IN" voice="${ALERT_VOICE}">${xmlEscape(alertSpeech(a))}</Say>`;
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${say}<Pause length="1"/>${say}</Response>`;
}

let lastCallAt: number | null = null;
/** Tests only. */
export const resetCallCooldown = () => {
  lastCallAt = null;
};

export async function handleCall(body: unknown, env: CallEnv, fetchImpl: FetchLike = fetch, now = Date.now()) {
  if (!callEnabled(env)) return { status: 503, body: { ok: false } };
  const alert = parseAlert(body);
  if (!alert) return { status: 400, body: { ok: false, error: 'Expected { flags, cpr, caseId?, lat?, lng? }' } };
  if (lastCallAt !== null && now - lastCallAt < CALL_COOLDOWN_MS) return { status: 429, body: { ok: false, error: 'cooldown' } };
  lastCallAt = now;
  const r = await twilioPost(fetchImpl, env.TWILIO_ACCOUNT_SID!, env.TWILIO_AUTH_TOKEN!, 'Calls', {
    To: env.DEMO_TO_NUMBER!,
    From: env.TWILIO_FROM_NUMBER!,
    Twiml: buildAlertTwiml(alert),
  });
  if (!r.ok) lastCallAt = null; // a failed call doesn't burn the cooldown
  return r.ok ? { status: 200, body: { ok: true, sid: r.sid } } : { status: 503, body: { ok: false } };
}

export function GET(): Response {
  return json(200, { enabled: callEnabled(readEnv()) });
}

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(400, { ok: false, error: 'Invalid JSON' });
  }
  const r = await handleCall(body, readEnv());
  return json(r.status, r.body);
}
