/**
 * Minimal Twilio REST helper (no SDK): form-encoded POST with Basic auth and a hard
 * timeout. Shared by api/call/trigger.ts and api/whatsapp/send.ts. Credentials are read
 * server-side only and are never echoed or logged.
 */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export const TWILIO_API = 'https://api.twilio.com/2010-04-01';
const TIMEOUT_MS = 5000;

export function readProcessEnv(): Record<string, string | undefined> {
  return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
}

export async function twilioPost(
  fetchImpl: FetchLike,
  sid: string,
  token: string,
  resource: 'Calls' | 'Messages',
  params: Record<string, string>,
): Promise<{ ok: boolean; sid?: string; status: number }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetchImpl(`${TWILIO_API}/Accounts/${encodeURIComponent(sid)}/${resource}.json`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${btoa(`${sid}:${token}`)}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(params).toString(),
      signal: ctrl.signal,
    });
    if (!r.ok) return { ok: false, status: r.status };
    const j = (await r.json().catch(() => ({}))) as { sid?: unknown };
    return { ok: true, status: r.status, sid: typeof j.sid === 'string' ? j.sid : undefined };
  } catch {
    return { ok: false, status: 504 };
  } finally {
    clearTimeout(timer);
  }
}

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

export const xmlEscape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
