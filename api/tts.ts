/**
 * OPTIONAL Vercel serverless function: POST /api/tts
 *
 * Body:  { text: string, role?: 'bystander' | 'emt', lang? (ignored: pinned by role, see ttsLangFor) }   (text capped at 400 chars)
 * Reply: 200 { audio: <base64 WAV>, mimeType, provider, model, speaker } | 503 { audio: null, reason } | 400 { audio: null, error }
 *
 * Voice per screen (Sarvam Bulbul, SARVAM_API_KEY):
 *   - Default model bulbul:v4-flash (lower latency, cheaper) with persona voices from Sarvam's
 *     female column: "simran_hi_recovery" (bystander, warm Hindi, pace 0.96) and
 *     "ritu_en_medical" (EMT / ER / Doctor's Hub: Sarvam's medical-style Indian English persona -
 *     calm and serious for trauma, pace 0.95; "aparna_en_edtech" sounded too upbeat).
 *   - v4-flash rejects bare v3 names ("priya", "shubh"): a v3 name configured with a v4 model is
 *     replaced by the v4 default, never sent. Only the documented fields are sent (no
 *     pitch / loudness / temperature).
 *   - Per request: v4-flash (3.2 s), and if it fails fast or leaves enough of the 4.5 s budget,
 *     ONE retry on bulbul:v3 (priya / ishita), then 503 with a reason. A v4 400 (voice id
 *     rejected) skips v4 for 5 minutes only - never for good.
 *   - Every clip gets 180 ms of trailing silence so the last syllable ("है") is never clipped by
 *     the browser, and every line ends with a full stop / danda for a natural sentence close.
 * Overrides: SARVAM_MODEL, SARVAM_SPEAKER_BYSTANDER / _EMT, SARVAM_FALLBACK_MODEL, SARVAM_FALLBACK_SPEAKER(_BYSTANDER / _EMT).
 * Bundeli (bystander dialect mode): if ELEVENLABS_API_KEY and ELEVENLABS_BUNDELKHANDI_VOICE_ID
 * are set, Bundeli lines go to that ElevenLabs voice; otherwise the phonetic Devanagari goes
 * through Sarvam at the bystander pace.
 * Without SARVAM_API_KEY, GET reports { enabled: false } and the browser uses its own
 * speechSynthesis instantly. Keys are server-side only and are never logged or echoed.
 */

export const SARVAM_URL = 'https://api.sarvam.ai/text-to-speech';
export const SARVAM_V3_MODEL = 'bulbul:v3';
export const SARVAM_V4_MODEL = 'bulbul:v4-flash';
/** Default model: v4-flash (faster first audio, ~33% cheaper per character than v3). */
export const SARVAM_DEFAULT_MODEL = SARVAM_V4_MODEL;
/** Verified bulbul:v3 speakers (the per-request fallback): warm Hindi / clear Indian English. */
export const SARVAM_V3_SPEAKERS: Record<TtsRole, string> = { bystander: 'priya', emt: 'ishita' };
/** bulbul:v4-flash persona voices (Sarvam's recommended female voices). */
/** Clinical screens (EMT / ER / Doctor's Hub): calm, serious, neutral - checked live by pitch (F0). */
export const CLINICAL_V4_SPEAKER = 'ritu_en_medical';
export const SARVAM_V4_SPEAKERS: Record<TtsRole, string> = { bystander: 'simran_hi_recovery', emt: CLINICAL_V4_SPEAKER };
export const SARVAM_FALLBACK_MODEL = SARVAM_V3_MODEL;
/** Bystander 0.96: calm and warm without the warble of a slowed-down voice. */
export const PACE: Record<TtsRole, number> = { bystander: 0.96, emt: 0.95 };
export const SARVAM_SAMPLE_RATE = 22050;
export const MAX_TTS_CHARS = 400;
/** First (v4-flash) attempt: the whole 4.5 s - a slow clip that arrives beats a robotic fallback. */
export const SARVAM_TIMEOUT_MS = 4500;
/** Whole request, both attempts (the browser waits 4.8 s). */
export const SARVAM_TOTAL_BUDGET_MS = 4500;
/** A retry on v3 is only worth it with at least this much budget left. */
export const SARVAM_MIN_RETRY_MS = 1200;
/** After a v4 400 (voice id rejected), go straight to v3 for this long - then try v4 again. */
export const V4_REJECT_TTL_MS = 5 * 60_000;
/** Silence appended to every WAV so the final syllable is never cut off by the player. */
export const TAIL_PAD_MS = 180;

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
  /** Sarvam only: the model and voice that produced this clip. */
  model?: string;
  speaker?: string;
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

/** Until this time (after a v4 400) requests skip v4-flash and use the v3 fallback voice. */
let v4RejectedUntil = 0;
export const sarvamFallbackActive = (now = Date.now()) => now < v4RejectedUntil;
/** Tests only. */
export const resetSarvamFallback = () => {
  v4RejectedUntil = 0;
};

export interface SarvamVoice {
  model: string;
  speaker: string;
  pace: number;
}

/** v4-flash persona ids look like "<name>_<lang>_<style>"; v3 speakers are a single lowercase word. */
export const isV4Persona = (speaker: string | undefined) => Boolean(speaker && speaker.includes('_'));
const isV4Model = (model: string) => model.startsWith('bulbul:v4');

/** A speaker valid for `model`: v4 needs a persona id, v3 a plain name - mismatches use the model default. */
function speakerFor(model: string, wanted: string | undefined, role: TtsRole): string {
  if (isV4Model(model)) return wanted && isV4Persona(wanted) ? wanted : SARVAM_V4_SPEAKERS[role];
  return wanted && !isV4Persona(wanted) ? wanted : SARVAM_V3_SPEAKERS[role];
}

/**
 * Model + speaker + pace for a role. `fallback` = the per-request retry voice (bulbul:v3 by
 * default). Model and speaker are always a matching pair.
 */
export function sarvamVoice(env: TtsEnv, role: TtsRole, fallback = false): SarvamVoice {
  if (fallback) {
    const model = env.SARVAM_FALLBACK_MODEL || SARVAM_FALLBACK_MODEL;
    const roleSpeaker = role === 'emt' ? env.SARVAM_FALLBACK_SPEAKER_EMT : env.SARVAM_FALLBACK_SPEAKER_BYSTANDER;
    return { model, speaker: speakerFor(model, roleSpeaker || env.SARVAM_FALLBACK_SPEAKER, role), pace: PACE[role] };
  }
  const envSpeaker = role === 'emt' ? env.SARVAM_SPEAKER_EMT : env.SARVAM_SPEAKER_BYSTANDER;
  const model = env.SARVAM_MODEL || SARVAM_DEFAULT_MODEL;
  return { model, speaker: speakerFor(model, envSpeaker, role), pace: PACE[role] };
}

const DEVANAGARI = /[ऀ-ॿ]/;

/** A full stop / danda at the end so the voice closes the sentence naturally. */
export function withSentenceEnd(text: string): string {
  const t = text.trim();
  if (!t || /[.!?।॥…]["')\]]?$/.test(t)) return t;
  return `${t}${DEVANAGARI.test(t) ? '।' : '.'}`;
}

/** Exact JSON body sent to Sarvam (exported for the voice self-check script). Documented fields only. */
export function sarvamBody(text: string, lang: TtsLang, voice: SarvamVoice) {
  return {
    text: withSentenceEnd(text),
    language_code: lang,
    model: voice.model,
    speaker: voice.speaker,
    pace: voice.pace,
    speech_sample_rate: SARVAM_SAMPLE_RATE,
    enable_preprocessing: true,
  };
}

const b64ToBytes = (b64: string) => {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

const bytesToB64 = (bytes: Uint8Array) => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

/**
 * Append `ms` of silence to a base64 PCM WAV (RIFF and data sizes updated). Anything that is not
 * a plain PCM WAV with the data chunk last is returned unchanged.
 */
export function padWavTail(b64: string, ms = TAIL_PAD_MS): string {
  let bytes: Uint8Array;
  try {
    bytes = b64ToBytes(b64);
  } catch {
    return b64;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
  if (bytes.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return b64;
  let at = 12;
  let blockAlign = 0;
  let sampleRate = 0;
  while (at + 8 <= bytes.length) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    if (id === 'fmt ') {
      sampleRate = view.getUint32(at + 12, true);
      blockAlign = view.getUint16(at + 20, true);
    }
    if (id === 'data') {
      if (!sampleRate || !blockAlign) return b64;
      const dataEnd = Math.min(at + 8 + size, bytes.length);
      if (dataEnd !== bytes.length) return b64; // trailing chunks: leave the file alone
      const pad = Math.round((sampleRate * ms) / 1000) * blockAlign;
      const out = new Uint8Array(bytes.length + pad); // zero-filled = silence
      out.set(bytes);
      const ov = new DataView(out.buffer);
      ov.setUint32(4, out.length - 8, true);
      ov.setUint32(at + 4, dataEnd - (at + 8) + pad, true);
      return bytesToB64(out);
    }
    at += 8 + size + (size % 2);
  }
  return b64;
}

/** One Sarvam call: audio, or why there is none (never anything secret). */
type Attempt = { audio: TtsAudio } | { status: number } | { reason: 'timeout' | 'network' | 'empty' };

async function sarvamOnce(fetchImpl: FetchLike, key: string, text: string, lang: TtsLang, voice: SarvamVoice, ms: number): Promise<Attempt> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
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
    return typeof audio === 'string' && audio
      ? { audio: { audio: padWavTail(audio), mimeType: 'audio/wav', provider: 'sarvam', model: voice.model, speaker: voice.speaker } }
      : { reason: 'empty' };
  } catch {
    return { reason: ctrl.signal.aborted ? 'timeout' : 'network' }; // our abort, or a network error
  } finally {
    clearTimeout(timer);
  }
}

const reasonOf = (a: Attempt) => ('status' in a ? `sarvam_http_${a.status}` : 'reason' in a ? `sarvam_${a.reason}` : 'ok');

/**
 * Worth a retry on the fallback voice: a bad request / server error / empty / network failure, or
 * a timeout that still leaves enough budget. Never for auth (401 / 403) or rate limits (429) -
 * those apply to the whole account, so v3 would fail the same way.
 */
const retryable = (a: Attempt) => ('status' in a ? ![401, 403, 429].includes(a.status) : 'reason' in a);

/** Sarvam with the reason it gave no audio: "no_key", "sarvam_http_<status>", "sarvam_timeout"... */
export async function sarvamDetailed(fetchImpl: FetchLike, env: TtsEnv, text: string, lang: TtsLang, role: TtsRole, now: () => number = Date.now): Promise<{ audio: TtsAudio } | { reason: string }> {
  const key = env.SARVAM_API_KEY;
  if (!key) return { reason: 'no_key' };
  const started = now();
  const primary = sarvamVoice(env, role);
  const backup = sarvamVoice(env, role, true);
  const same = primary.model === backup.model && primary.speaker === backup.speaker;
  const skipPrimary = !same && isV4Model(primary.model) && sarvamFallbackActive(started);
  const first = skipPrimary ? backup : primary;
  const attempt = await sarvamOnce(fetchImpl, key, text, lang, first, Math.min(SARVAM_TIMEOUT_MS, SARVAM_TOTAL_BUDGET_MS));
  if ('audio' in attempt) return attempt;
  if (first === backup || same || !retryable(attempt)) return { reason: reasonOf(attempt) };
  if ('status' in attempt && attempt.status === 400 && isV4Model(primary.model)) v4RejectedUntil = now() + V4_REJECT_TTL_MS;
  const left = SARVAM_TOTAL_BUDGET_MS - (now() - started);
  if (left < SARVAM_MIN_RETRY_MS) return { reason: reasonOf(attempt) };
  const second = await sarvamOnce(fetchImpl, key, text, lang, backup, left);
  return 'audio' in second ? second : { reason: reasonOf(second) };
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
  /** Demo ▾ "Force Sarvam STT/TTS Down": 503 at once, the browser speaks with device speech. */
  simulateDown: boolean;
}


/**
 * Voice language pinned by role - never by what speech-to-text detected: the bystander voice is
 * hi-IN (English only in the call's explicit English mode); the clinical voice (EMT / ER / Hub, role "emt") is en-IN, except a line written in
 * Devanagari (the Hindi dispatch alert), which an en-IN voice cannot read.
 */
export const ttsLangFor = (role: TtsRole, text: string, bystanderEnglish = false): TtsLang =>
  DEVANAGARI.test(text) || (role === 'bystander' && !bystanderEnglish) ? 'hi-IN' : 'en-IN';

export function parseTtsBody(body: unknown): TtsRequest | null {
  const b = (body && typeof body === 'object' ? body : {}) as { text?: unknown; lang?: unknown; role?: unknown; dialect?: unknown; simulate?: unknown; bystanderLang?: unknown };
  const text = typeof b.text === 'string' ? b.text.trim().slice(0, MAX_TTS_CHARS).trim() : '';
  if (!text) return null;
  const role: TtsRole = b.role === 'emt' ? 'emt' : 'bystander';
  // EMT / ER screens never speak a dialect.
  const dialect: TtsDialect = b.dialect === 'bun' && role === 'bystander' ? 'bun' : 'hi';
  // The bystander voice is Hindi unless the caller asked for English on this call (bystanderLang).
  return { text, lang: ttsLangFor(role, text, b.bystanderLang === 'en'), role, dialect, simulateDown: b.simulate === 'sarvam_down' };
}

/** Pure core (unit-tested): [Bundeli + ElevenLabs configured -> ElevenLabs] else Sarvam (v4-flash, one v3 retry) -> 503. */
export async function handleTts(body: unknown, env: TtsEnv, fetchImpl: FetchLike = fetch): Promise<TtsResult> {
  const req = parseTtsBody(body);
  if (!req) return { status: 400, body: { audio: null, error: 'Expected { text, lang?, role?, dialect? }' } };
  if (req.simulateDown) return { status: 503, body: { audio: null, reason: 'sarvam_down_simulated' } };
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
