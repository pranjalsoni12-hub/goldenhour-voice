/**
 * OPTIONAL Vercel serverless function: POST /api/tts
 *
 * Body:  { text: string, lang?: 'hi-IN' | 'en-IN' }   (text capped at 400 chars)
 * Reply: 200 { audio: <base64>, mimeType, provider } | 503 { audio: null } | 400 { audio: null, error }
 *
 * Provider order:
 *   1. Sarvam Bulbul V4 Flash      (SARVAM_API_KEY)  - natural Indian voices
 *   2. Gemini 3.8 Flash-Lite TTS   (GEMINI_API_KEY)  - GEMINI_TTS_MODEL overrides the model
 *
 * The browser falls back to its own speechSynthesis whenever this is disabled (Docker,
 * vite preview, no keys), slow, or failing. Keys are server-side only, never logged.
 */

export const SARVAM_URL = 'https://api.sarvam.ai/text-to-speech';
export const SARVAM_MODEL = 'bulbul:v4-flash';
export const SARVAM_SPEAKER = 'simran_en_customer';
export const GEMINI_TTS_DEFAULT_MODEL = 'gemini-3.8-flash-lite-tts';
export const GEMINI_TTS_STYLE = 'calm, warm, reassuring Indian emergency dispatcher speaking clearly';
export const MAX_TTS_CHARS = 400;
const UPSTREAM_TIMEOUT_MS = 5000;

export interface TtsEnv {
  SARVAM_API_KEY?: string;
  GEMINI_API_KEY?: string;
  GEMINI_TTS_MODEL?: string;
}

export interface TtsAudio {
  audio: string;
  mimeType: string;
  provider: 'sarvam' | 'gemini';
}

export interface TtsResult {
  status: number;
  body: TtsAudio | { audio: null; error?: string };
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

function readEnv(): TtsEnv {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  return { SARVAM_API_KEY: env.SARVAM_API_KEY, GEMINI_API_KEY: env.GEMINI_API_KEY, GEMINI_TTS_MODEL: env.GEMINI_TTS_MODEL };
}

export const ttsEnabled = (env: TtsEnv) => Boolean(env.SARVAM_API_KEY || env.GEMINI_API_KEY);

async function postJson<T>(fetchImpl: FetchLike, url: string, headers: Record<string, string>, body: unknown): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const r = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
    if (!r.ok) return null; // includes 429 rate limits
    return (await r.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- raw PCM -> WAV

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * Gemini documents WAV for unary TTS, but streaming / older models return headerless
 * 16-bit PCM ("audio/L16;codec=pcm;rate=24000"). Wrap that in a 44-byte WAV header
 * so an <audio> element can play it.
 */
export function pcmToWav(pcmBase64: string, mimeType: string): string {
  const rate = Number(/rate=(\d+)/i.exec(mimeType)?.[1]) || 24000;
  const pcm = base64ToBytes(pcmBase64);
  const wav = new Uint8Array(44 + pcm.length);
  const v = new DataView(wav.buffer);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + pcm.length, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true); // PCM chunk size
  v.setUint16(20, 1, true); // format = PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); // byte rate
  v.setUint16(32, 2, true); // block align
  v.setUint16(34, 16, true); // bits per sample
  str(36, 'data');
  v.setUint32(40, pcm.length, true);
  wav.set(pcm, 44);
  return bytesToBase64(wav);
}

const isRawPcm = (mime: string) => /^audio\/(l16|pcm)/i.test(mime);

// ---------------------------------------------------------------- providers

async function sarvam(fetchImpl: FetchLike, key: string, text: string, lang: 'hi-IN' | 'en-IN'): Promise<TtsAudio | null> {
  const j = await postJson<{ audios?: unknown }>(
    fetchImpl,
    SARVAM_URL,
    { 'Content-Type': 'application/json', 'api-subscription-key': key },
    {
      text,
      target_language_code: lang,
      model: SARVAM_MODEL,
      speaker: SARVAM_SPEAKER,
      pace: 1.0,
      enable_preprocessing: true,
    },
  );
  const audio = Array.isArray(j?.audios) ? j.audios[0] : null;
  return typeof audio === 'string' && audio ? { audio, mimeType: 'audio/wav', provider: 'sarvam' } : null;
}

async function gemini(fetchImpl: FetchLike, key: string, model: string, text: string): Promise<TtsAudio | null> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const j = await postJson<{ candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: unknown; mimeType?: unknown } }> } }> }>(
    fetchImpl,
    url,
    { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    {
      contents: [{ role: 'user', parts: [{ text, speechMetadata: { style: GEMINI_TTS_STYLE } }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: 'Kore' } } },
    },
  );
  const inline = j?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
  const data = typeof inline?.data === 'string' ? inline.data : '';
  if (!data) return null;
  const mime = typeof inline?.mimeType === 'string' && inline.mimeType ? inline.mimeType : 'audio/wav';
  if (isRawPcm(mime)) {
    try {
      return { audio: pcmToWav(data, mime), mimeType: 'audio/wav', provider: 'gemini' };
    } catch {
      return null;
    }
  }
  return { audio: data, mimeType: mime, provider: 'gemini' };
}

/** Pure core (unit-tested): Sarvam -> Gemini -> 503. */
export async function handleTts(body: unknown, env: TtsEnv, fetchImpl: FetchLike = fetch): Promise<TtsResult> {
  const b = (body && typeof body === 'object' ? body : {}) as { text?: unknown; lang?: unknown };
  const text = typeof b.text === 'string' ? b.text.trim().slice(0, MAX_TTS_CHARS).trim() : '';
  if (!text) return { status: 400, body: { audio: null, error: 'Expected { text, lang? }' } };
  const lang = b.lang === 'en-IN' ? 'en-IN' : 'hi-IN';

  if (env.SARVAM_API_KEY) {
    const out = await sarvam(fetchImpl, env.SARVAM_API_KEY, text, lang);
    if (out) return { status: 200, body: out };
  }
  if (env.GEMINI_API_KEY) {
    const out = await gemini(fetchImpl, env.GEMINI_API_KEY, env.GEMINI_TTS_MODEL || GEMINI_TTS_DEFAULT_MODEL, text);
    if (out) return { status: 200, body: out };
  }
  return { status: 503, body: { audio: null } };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

/** Availability probe used by src/voice/tts.ts (never reveals which key exists). */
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
