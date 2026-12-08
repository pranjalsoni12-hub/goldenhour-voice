/**
 * OPTIONAL Vercel serverless function: POST /api/tts
 *
 * Body:  { text: string, lang?: 'hi-IN' | 'en-IN', role?: 'bystander' | 'emt' }   (text capped at 400 chars)
 * Reply: 200 { audio: <base64>, mimeType, provider } | 503 { audio: null, reason } | 400 { audio: null, error }
 *
 * Voice per screen:
 *   - bystander: warm, calm female Hindi - hi-IN, pace 0.96, Devanagari text.
 *   - emt:       crisp, neutral Indian English (en-IN) or standard Hindi - pace 1.0, no dialect.
 * Provider: Sarvam Bulbul (SARVAM_API_KEY), 2 s hard timeout per attempt.
 *   - Default: bulbul:v3 with the verified speakers "priya" (bystander) and "ishita" (EMT / ER).
 *   - v4-flash persona voices: set SARVAM_SPEAKER_BYSTANDER / SARVAM_SPEAKER_EMT to a persona id
 *     (e.g. roopa_hi_companion, aparna_en_edtech) or SARVAM_MODEL=bulbul:v4-flash.
 *   - Every request asks for 24 kHz audio, temperature 0.35 (steadier, fewer artefacts) and
 *     text preprocessing (numbers, mixed script).
 * If a request is rejected with HTTP 400 (e.g. a speaker id the model doesn't know), this
 * instance switches to SARVAM_FALLBACK_MODEL (default bulbul:v3, priya / ishita) for good -
 * sticky, so later turns don't pay a 400 round-trip each time.
 * Bundeli (bystander dialect mode): if ELEVENLABS_API_KEY and ELEVENLABS_BUNDELKHANDI_VOICE_ID
 * are set, Bundeli lines go to that ElevenLabs voice (regional prosody); otherwise the
 * phonetic Devanagari goes through Sarvam at the bystander pace.
 * Without SARVAM_API_KEY, GET reports { enabled: false } and the browser uses its own
 * speechSynthesis instantly. Keys are server-side only and are never logged or echoed.
 */

export const SARVAM_URL = 'https://api.sarvam.ai/text-to-speech';
export const SARVAM_V3_MODEL = 'bulbul:v3';
export const SARVAM_V4_MODEL = 'bulbul:v4-flash';
/** Verified bulbul:v3 speakers: warm Hindi for the bystander, clear Indian English for EMT / ER. */
export const SARVAM_V3_SPEAKERS: Record<TtsRole, string> = { bystander: 'priya', emt: 'ishita' };
/** bulbul:v4-flash persona voices used when v4 is chosen without a speaker env var. */
export const SARVAM_V4_SPEAKERS: Record<TtsRole, string> = { bystander: 'roopa_hi_companion', emt: 'aparna_en_edtech' };
export const SARVAM_FALLBACK_MODEL = SARVAM_V3_MODEL;
/** Bystander 0.96: calm and warm without the warble of a slowed-down voice. */
export const PACE: Record<TtsRole, number> = { bystander: 0.96, emt: 1.0 };
export const SARVAM_SAMPLE_RATE = 24000;
export const SARVAM_TEMPERATURE = 0.35;
export const MAX_TTS_CHARS = 400;
export const SARVAM_TIMEOUT_MS = 2000;

export type TtsRole = 'bystander' | 'emt';
export type TtsLang = 'hi-IN' | 'en-IN';

export const ELEVENLABS_URL = 'https://api.elevenlabs.io/v1/text-to-speech';
export const ELEVENLABS_MODEL = 'eleven_flash_v2_5';
export const ELEVENLABS_TIMEOUT_MS = 2200;

export type TtsDialect = 'hi' | 'bun';

export interface TtsEnv {
  ELEVENLABS_API_KEY?: string;
  ELEVENLABS_BUNDELKHANDI_VOICE_ID?: string;
  SARVAM_API_KEY?: string;
  SARVAM_MODEL?: string;
  SARVAM_SPEAKER_BYSTANDER?: string;
  SARVAM_SPEAKER_EMT?: string;
  SARVAM_FALLBACK_MODEL?: string;
  SARVAM_FALLBACK_SPEAKER?: string;
  SARVAM_FALLBACK_SPEAKER_BYSTANDER?: string;
  SARVAM_FALLBACK_SPEAKER_EMT?: string;
}

export interface TtsAudio {
  audio: string;
  mimeType: 'audio/wav' | 'audio/mpeg';
  provider: 'sarvam' | 'elevenlabs';
}

export interface TtsResult {
  status: number;
  body: TtsAudio | { audio: null; error?: string; reason?: string };
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

function readEnv(): TtsEnv {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  return {
    ELEVENLABS_API_KEY: env.ELEVENLABS_API_KEY,
    ELEVENLABS_BUNDELKHANDI_VOICE_ID: env.ELEVENLABS_BUNDELKHANDI_VOICE_ID,
    SARVAM_API_KEY: env.SARVAM_API_KEY,
    SARVAM_MODEL: env.SARVAM_MODEL,
    SARVAM_SPEAKER_BYSTANDER: env.SARVAM_SPEAKER_BYSTANDER,
    SARVAM_SPEAKER_EMT: env.SARVAM_SPEAKER_EMT,
    SARVAM_FALLBACK_MODEL: env.SARVAM_FALLBACK_MODEL,
    SARVAM_FALLBACK_SPEAKER: env.SARVAM_FALLBACK_SPEAKER,
    SARVAM_FALLBACK_SPEAKER_BYSTANDER: env.SARVAM_FALLBACK_SPEAKER_BYSTANDER,
    SARVAM_FALLBACK_SPEAKER_EMT: env.SARVAM_FALLBACK_SPEAKER_EMT,
  };
}

export const elevenLabsBundeli = (env: TtsEnv) => Boolean(env.ELEVENLABS_API_KEY && env.ELEVENLABS_BUNDELKHANDI_VOICE_ID);

/** Cloud voice is only worth it when it is fast: Sarvam (and, for Bundeli, an optional ElevenLabs voice). */
export const ttsEnabled = (env: TtsEnv) => Boolean(env.SARVAM_API_KEY) || elevenLabsBundeli(env);

/** Base64 without Node's Buffer (works on Vercel's runtime and in tests). */
function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export async function elevenLabs(fetchImpl: FetchLike, env: TtsEnv, text: string): Promise<TtsAudio | null> {
  if (!elevenLabsBundeli(env)) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ELEVENLABS_TIMEOUT_MS);
  try {
    const r = await fetchImpl(`${ELEVENLABS_URL}/${encodeURIComponent(env.ELEVENLABS_BUNDELKHANDI_VOICE_ID!)}?output_format=mp3_44100_128`, {
      method: 'POST',
      headers: { 'xi-api-key': env.ELEVENLABS_API_KEY!, 'content-type': 'application/json', accept: 'audio/mpeg' },
      body: JSON.stringify({ text, model_id: ELEVENLABS_MODEL, voice_settings: { stability: 0.55, similarity_boost: 0.8, speed: PACE.bystander } }),
      signal: ctrl.signal,
    });
    if (!r.ok) return null;
    const buf = await r.arrayBuffer();
    return buf.byteLength ? { audio: toBase64(buf), mimeType: 'audio/mpeg', provider: 'elevenlabs' } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Set after the first HTTP 400: every later request goes straight to the fallback model. */
let stickyFallback = false;
export const sarvamFallbackActive = () => stickyFallback;
/** Tests only. */
export const resetSarvamFallback = () => {
  stickyFallback = false;
};

export interface SarvamVoice {
  model: string;
  speaker: string;
  pace: number;
}

/** v4-flash persona ids look like "<name>_<lang>_<style>"; v3 speakers are a single lowercase word. */
export const isV4Persona = (speaker: string | undefined) => Boolean(speaker && speaker.includes('_'));

/**
 * Model + speaker + pace for a role (honours the sticky v3 fallback). Model and speaker are
 * always picked as a matching pair - v3 names and v4 persona ids are not interchangeable.
 */
export function sarvamVoice(env: TtsEnv, role: TtsRole, fallback = stickyFallback): SarvamVoice {
  if (fallback) {
    const roleSpeaker = role === 'emt' ? env.SARVAM_FALLBACK_SPEAKER_EMT : env.SARVAM_FALLBACK_SPEAKER_BYSTANDER;
    return {
      model: env.SARVAM_FALLBACK_MODEL || SARVAM_FALLBACK_MODEL,
      speaker: roleSpeaker || env.SARVAM_FALLBACK_SPEAKER || SARVAM_V3_SPEAKERS[role],
      pace: PACE[role],
    };
  }
  const envSpeaker = role === 'emt' ? env.SARVAM_SPEAKER_EMT : env.SARVAM_SPEAKER_BYSTANDER;
  const model = env.SARVAM_MODEL || (isV4Persona(envSpeaker) ? SARVAM_V4_MODEL : SARVAM_V3_MODEL);
  const speaker = envSpeaker || (model === SARVAM_V4_MODEL ? SARVAM_V4_SPEAKERS[role] : SARVAM_V3_SPEAKERS[role]);
  return { model, speaker, pace: PACE[role] };
}

/** Exact JSON body sent to Sarvam (exported for the voice self-check script). */
export function sarvamBody(text: string, lang: TtsLang, voice: SarvamVoice) {
  return {
    text,
    language_code: lang,
    model: voice.model,
    speaker: voice.speaker,
    pace: voice.pace,
    speech_sample_rate: SARVAM_SAMPLE_RATE,
    temperature: SARVAM_TEMPERATURE,
    enable_preprocessing: true,
  };
}

/** One Sarvam call: audio, or why there is none (never anything secret). */
type Attempt = { audio: TtsAudio } | { status: number } | { reason: 'timeout' | 'network' | 'empty' };

async function sarvamOnce(fetchImpl: FetchLike, key: string, text: string, lang: TtsLang, voice: SarvamVoice): Promise<Attempt> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SARVAM_TIMEOUT_MS);
  try {
    const r = await fetchImpl(SARVAM_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'api-subscription-key': key },
      body: JSON.stringify(sarvamBody(text, lang, voice)),
      signal: ctrl.signal,
    });
    if (!r.ok) return { status: r.status }; // includes 429 rate limits
    const j = (await r.json()) as { audios?: unknown };
    const audio = Array.isArray(j.audios) ? j.audios[0] : null;
    return typeof audio === 'string' && audio ? { audio: { audio, mimeType: 'audio/wav', provider: 'sarvam' } } : { reason: 'empty' };
  } catch {
    return { reason: ctrl.signal.aborted ? 'timeout' : 'network' }; // the 2 s abort, or a network error
  } finally {
    clearTimeout(timer);
  }
}

/** Sarvam with the reason it gave no audio: "no_key", "sarvam_http_<status>", "sarvam_timeout"... */
export async function sarvamDetailed(fetchImpl: FetchLike, env: TtsEnv, text: string, lang: TtsLang, role: TtsRole): Promise<{ audio: TtsAudio } | { reason: string }> {
  const key = env.SARVAM_API_KEY;
  if (!key) return { reason: 'no_key' };
  let attempt = await sarvamOnce(fetchImpl, key, text, lang, sarvamVoice(env, role));
  if ('audio' in attempt) return attempt;
  if (!stickyFallback && 'status' in attempt && attempt.status === 400) {
    stickyFallback = true;
    attempt = await sarvamOnce(fetchImpl, key, text, lang, sarvamVoice(env, role, true));
    if ('audio' in attempt) return attempt;
  }
  return { reason: 'status' in attempt ? `sarvam_http_${attempt.status}` : `sarvam_${attempt.reason}` };
}

export async function sarvam(fetchImpl: FetchLike, env: TtsEnv, text: string, lang: TtsLang, role: TtsRole): Promise<TtsAudio | null> {
  const r = await sarvamDetailed(fetchImpl, env, text, lang, role);
  return 'audio' in r ? r.audio : null;
}

export interface TtsRequest {
  text: string;
  lang: TtsLang;
  role: TtsRole;
  dialect: TtsDialect;
}

export function parseTtsBody(body: unknown): TtsRequest | null {
  const b = (body && typeof body === 'object' ? body : {}) as { text?: unknown; lang?: unknown; role?: unknown; dialect?: unknown };
  const text = typeof b.text === 'string' ? b.text.trim().slice(0, MAX_TTS_CHARS).trim() : '';
  if (!text) return null;
  const role: TtsRole = b.role === 'emt' ? 'emt' : 'bystander';
  // EMT / ER screens never speak a dialect.
  const dialect: TtsDialect = b.dialect === 'bun' && role === 'bystander' ? 'bun' : 'hi';
  return { text, lang: b.lang === 'en-IN' ? 'en-IN' : 'hi-IN', role, dialect };
}

/** Pure core (unit-tested): [Bundeli + ElevenLabs configured -> ElevenLabs] else Sarvam (sticky v3 fallback on 400) -> 503. */
export async function handleTts(body: unknown, env: TtsEnv, fetchImpl: FetchLike = fetch): Promise<TtsResult> {
  const req = parseTtsBody(body);
  if (!req) return { status: 400, body: { audio: null, error: 'Expected { text, lang?, role?, dialect? }' } };
  if (req.dialect === 'bun' && elevenLabsBundeli(env)) {
    const el = await elevenLabs(fetchImpl, env, req.text);
    return el ? { status: 200, body: el } : { status: 503, body: { audio: null, reason: 'elevenlabs_failed' } };
  }
  const out = await sarvamDetailed(fetchImpl, env, req.text, req.lang, req.role);
  // The reason (e.g. "sarvam_http_401") shows in DevTools why the browser voice took over.
  return 'audio' in out ? { status: 200, body: out.audio } : { status: 503, body: { audio: null, reason: out.reason } };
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
