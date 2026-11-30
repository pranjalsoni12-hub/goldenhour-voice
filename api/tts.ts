/**
 * OPTIONAL Vercel serverless function: POST /api/tts
 *
 * Body:  { text: string, lang?: 'hi-IN' | 'en-IN' }   (text capped at 400 chars)
 * Reply: 200 { audio: <base64 WAV>, mimeType: 'audio/wav', provider: 'sarvam' }
 *        | 503 { audio: null } | 400 { audio: null, error }
 *
 * Provider: Sarvam Bulbul V4 Flash only (SARVAM_API_KEY), with a 2 s hard timeout.
 * Unary Gemini TTS was removed from live call turns: at 2.5-5 s per line on serverless
 * it made the bot lag and kept the mic muted. Without SARVAM_API_KEY, GET reports
 * { enabled: false } and the browser uses its own speechSynthesis instantly.
 * Keys are server-side only and are never logged or echoed.
 */

export const SARVAM_URL = 'https://api.sarvam.ai/text-to-speech';
export const SARVAM_MODEL = 'bulbul:v4-flash';
export const SARVAM_SPEAKER = 'simran_en_customer';
export const SARVAM_PACE = 1.1;
export const MAX_TTS_CHARS = 400;
export const SARVAM_TIMEOUT_MS = 2000;

export interface TtsEnv {
  SARVAM_API_KEY?: string;
}

export interface TtsAudio {
  audio: string;
  mimeType: 'audio/wav';
  provider: 'sarvam';
}

export interface TtsResult {
  status: number;
  body: TtsAudio | { audio: null; error?: string };
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

function readEnv(): TtsEnv {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  return { SARVAM_API_KEY: env.SARVAM_API_KEY };
}

/** Cloud voice is only worth it when it is fast: Sarvam only. */
export const ttsEnabled = (env: TtsEnv) => Boolean(env.SARVAM_API_KEY);

async function sarvam(fetchImpl: FetchLike, key: string, text: string, lang: 'hi-IN' | 'en-IN'): Promise<TtsAudio | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SARVAM_TIMEOUT_MS);
  try {
    const r = await fetchImpl(SARVAM_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'api-subscription-key': key },
      body: JSON.stringify({
        text,
        language_code: lang,
        model: SARVAM_MODEL,
        speaker: SARVAM_SPEAKER,
        pace: SARVAM_PACE,
        enable_preprocessing: true,
      }),
      signal: ctrl.signal,
    });
    if (!r.ok) return null; // includes 429 rate limits
    const j = (await r.json()) as { audios?: unknown };
    const audio = Array.isArray(j.audios) ? j.audios[0] : null;
    return typeof audio === 'string' && audio ? { audio, mimeType: 'audio/wav', provider: 'sarvam' } : null;
  } catch {
    return null; // network error or the 2 s abort
  } finally {
    clearTimeout(timer);
  }
}

/** Pure core (unit-tested): Sarvam -> 503. */
export async function handleTts(body: unknown, env: TtsEnv, fetchImpl: FetchLike = fetch): Promise<TtsResult> {
  const b = (body && typeof body === 'object' ? body : {}) as { text?: unknown; lang?: unknown };
  const text = typeof b.text === 'string' ? b.text.trim().slice(0, MAX_TTS_CHARS).trim() : '';
  if (!text) return { status: 400, body: { audio: null, error: 'Expected { text, lang? }' } };
  const lang = b.lang === 'en-IN' ? 'en-IN' : 'hi-IN';
  if (env.SARVAM_API_KEY) {
    const out = await sarvam(fetchImpl, env.SARVAM_API_KEY, text, lang);
    if (out) return { status: 200, body: out };
  }
  return { status: 503, body: { audio: null } };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

/** Availability probe used by src/voice/tts.ts. */
export function GET(): Response {
  return json(200, { enabled: ttsEnabled(readEnv()) });
}

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(400, { audio: null, error: 'Invalid JSON' });
  }
  const result = await handleTts(body, readEnv());
  return json(result.status, result.body);
}
