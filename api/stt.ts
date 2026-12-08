/**
 * OPTIONAL Vercel function: /api/stt - picks the speech-to-text adapter for the browser.
 *
 * GET  -> { enabled: false }                                  (default: browser Web Speech)
 *       | { enabled: true, adapter: 'wispr_ws', url, token }   (WISPR_WS_URL + WISPR_API_KEY + WISPR_TOKEN_URL)
 *       | { enabled: true, adapter: 'groq' }                   (STT_ADAPTER=groq + GROQ_API_KEY)
 * POST { audio: <base64 16 kHz mono WAV>, lang? } -> { text }  (Groq Whisper only)
 *
 * Switching recognisers is one env change. The Wispr API key never reaches the browser:
 * GET mints a short-lived client token from WISPR_TOKEN_URL with the key, server-side.
 * Without any of these vars everything stays on the browser recogniser.
 */
import { json, readProcessEnv, type FetchLike } from './_lib/twilio.js';

export interface SttEnv {
  STT_ADAPTER?: string;
  GROQ_API_KEY?: string;
  WISPR_WS_URL?: string;
  WISPR_API_KEY?: string;
  WISPR_TOKEN_URL?: string;
}

export const GROQ_STT_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
export const GROQ_STT_MODEL = 'whisper-large-v3-turbo';
/** ~45 s of 16 kHz 16-bit mono WAV, base64-encoded. */
export const MAX_AUDIO_B64 = 2_000_000;
const TIMEOUT_MS = 6000;

function readEnv(): SttEnv {
  const e = readProcessEnv();
  return { STT_ADAPTER: e.STT_ADAPTER, GROQ_API_KEY: e.GROQ_API_KEY, WISPR_WS_URL: e.WISPR_WS_URL, WISPR_API_KEY: e.WISPR_API_KEY, WISPR_TOKEN_URL: e.WISPR_TOKEN_URL };
}

export const wisprConfigured = (env: SttEnv) => Boolean(env.WISPR_WS_URL && env.WISPR_API_KEY && env.WISPR_TOKEN_URL);
export const groqSttConfigured = (env: SttEnv) => env.STT_ADAPTER === 'groq' && Boolean(env.GROQ_API_KEY);

async function withTimeout<T>(fetchImpl: FetchLike, url: string, init: RequestInit, read: (r: Response) => Promise<T>): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetchImpl(url, { ...init, signal: ctrl.signal });
    return r.ok ? await read(r) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Server-side token mint: the browser only ever sees a short-lived client token. */
export async function mintWisprToken(env: SttEnv, fetchImpl: FetchLike): Promise<string | null> {
  if (!wisprConfigured(env)) return null;
  return withTimeout(
    fetchImpl,
    env.WISPR_TOKEN_URL!,
    { method: 'POST', headers: { authorization: `Bearer ${env.WISPR_API_KEY}`, 'content-type': 'application/json' }, body: '{}' },
    async (r) => {
      const j = (await r.json()) as { access_token?: unknown; token?: unknown };
      const t = typeof j.access_token === 'string' ? j.access_token : typeof j.token === 'string' ? j.token : null;
      return t || null;
    },
  );
}

export async function sttConfig(env: SttEnv, fetchImpl: FetchLike = fetch): Promise<Record<string, unknown>> {
  if (wisprConfigured(env) && /^wss:\/\//.test(env.WISPR_WS_URL!)) {
    const token = await mintWisprToken(env, fetchImpl);
    if (token) return { enabled: true, adapter: 'wispr_ws', url: env.WISPR_WS_URL, token };
  }
  if (groqSttConfigured(env)) return { enabled: true, adapter: 'groq' };
  return { enabled: false };
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function handleStt(body: unknown, env: SttEnv, fetchImpl: FetchLike = fetch) {
  if (!groqSttConfigured(env)) return { status: 503, body: { text: null } };
  const b = (body && typeof body === 'object' ? body : {}) as { audio?: unknown; lang?: unknown };
  if (typeof b.audio !== 'string' || !b.audio || b.audio.length > MAX_AUDIO_B64) return { status: 400, body: { text: null, error: 'Expected { audio: base64 wav }' } };
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(b.audio);
  } catch {
    return { status: 400, body: { text: null, error: 'Invalid base64' } };
  }
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'audio/wav' }), 'speech.wav');
  form.append('model', GROQ_STT_MODEL);
  form.append('language', b.lang === 'en-IN' ? 'en' : 'hi');
  form.append('response_format', 'json');
  form.append('temperature', '0');
  const text = await withTimeout(
    fetchImpl,
    GROQ_STT_URL,
    { method: 'POST', headers: { authorization: `Bearer ${env.GROQ_API_KEY}` }, body: form },
    async (r) => {
      const j = (await r.json()) as { text?: unknown };
      return typeof j.text === 'string' ? j.text.trim() : null;
    },
  );
  return text === null ? { status: 503, body: { text: null } } : { status: 200, body: { text } };
}

export async function GET(): Promise<Response> {
  return json(200, await sttConfig(readEnv()));
}

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(400, { text: null, error: 'Invalid JSON' });
  }
  const r = await handleStt(body, readEnv());
  return json(r.status, r.body);
}
