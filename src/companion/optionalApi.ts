/**
 * Tiny client for the optional server functions (/api/call/trigger, /api/whatsapp/send,
 * /api/stt). Each is probed once with GET; anything but JSON {enabled:true} means off,
 * and the app keeps its zero-key behaviour. Never throws, never logs.
 */
const PROBE_TIMEOUT_MS = 1500;

const isJson = (r: Response) => (r.headers.get('content-type') ?? '').includes('application/json');

export async function fetchJson(url: string, init: RequestInit, ms: number): Promise<Record<string, unknown> | null> {
  if (typeof fetch === 'undefined') return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { ...init, signal: ctrl.signal });
    if (!r.ok || !isJson(r)) return null;
    return (await r.json()) as Record<string, unknown>;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** GET probe; returns the JSON body when `enabled === true`, else null. */
export async function probeOptional(url: string): Promise<Record<string, unknown> | null> {
  if (typeof window === 'undefined') return null;
  const body = await fetchJson(url, { method: 'GET', headers: { accept: 'application/json' } }, PROBE_TIMEOUT_MS);
  return body?.enabled === true ? body : null;
}

export async function postOptional(url: string, payload: unknown, ms = 6000): Promise<Record<string, unknown> | null> {
  return fetchJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }, ms);
}
