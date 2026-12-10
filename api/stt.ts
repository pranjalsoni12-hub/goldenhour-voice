/**
 * OPTIONAL Vercel function: /api/stt - picks the speech-to-text adapter for the browser.
 *
 * GET  -> { enabled: false }                                   (default: browser Web Speech)
 *       | { enabled: true, adapter: 'sarvam', model }          (SARVAM_API_KEY - the default cloud STT)
 *       | { enabled: true, adapter: 'wispr_ws', url, token }    (STT_ADAPTER=wispr + WISPR_WS_URL + WISPR_API_KEY + WISPR_TOKEN_URL)
 *       | { enabled: true, adapter: 'groq' }                    (STT_ADAPTER=groq + GROQ_API_KEY)
 * POST { audio: <base64 16 kHz mono WAV>, role?, keyterms?, lang? }
 *       -> 200 { text, language, model, ms } | 503 { text: null, reason } | 400 { text: null, error }
 *
 * Sarvam (docs.sarvam.ai, Dec 2026): POST /speech-to-text, multipart, header api-subscription-key.
 *   model saaras:v4 (saaras:v3 is legacy, saarika:v2.5 deprecated), mode=codemix (Hindi in
 *   Devanagari, English words in Latin - what the keyword rules match), language_code=unknown
 *   (auto-detect Hindi / English / Hinglish), keyterms = JSON array (<= 50 x 64 chars, v4 only)
 *   biasing each screen's vocabulary ("Electronic City", "airway tray", "Mannitol"...).
 *   One retry on saaras:v3 (no keyterms) inside a 4.5 s budget. REST max is 30 s; we cap 25 s.
 * STT_ADAPTER=browser forces the browser recogniser even with a key. Keys stay server-side.
 */
import { json, readProcessEnv, type FetchLike } from './_lib/twilio.js';

export interface SttEnv {
  STT_ADAPTER?: string;
  SARVAM_API_KEY?: string;
  SARVAM_STT_MODEL?: string;
  GROQ_API_KEY?: string;
  WISPR_WS_URL?: string;
  WISPR_API_KEY?: string;
  WISPR_TOKEN_URL?: string;
}

export const SARVAM_STT_URL = 'https://api.sarvam.ai/speech-to-text';
export const SARVAM_STT_MODEL = 'saaras:v4';
export const SARVAM_STT_FALLBACK_MODEL = 'saaras:v3';
export const SARVAM_STT_MODE = 'codemix';
/** First attempt (saaras:v4) and the whole request (both attempts). The browser waits 5 s. */
export const SARVAM_STT_TIMEOUT_MS = 2600;
export const SARVAM_STT_BUDGET_MS = 3600;
const SARVAM_STT_MIN_RETRY_MS = 1000;
/** Sarvam keyterms limits (v4 only). */
export const MAX_KEYTERMS = 50;
export const MAX_KEYTERM_CHARS = 64;
/** Client-supplied extras on top of the role list. */
export const MAX_CLIENT_KEYTERMS = 20;
/** ~25 s of 16 kHz 16-bit mono WAV (Sarvam's sync REST limit is 30 s). */
export const MAX_SARVAM_AUDIO_B64 = Math.ceil(((25 * 16_000 * 2 + 44) * 4) / 3) + 4;

export type SttRole = 'bystander' | 'emt' | 'er' | 'hub';
const SHARED_TERMS = ['GoldenHour', '108', 'एम्बुलेंस', 'Electronic City', 'Hosur Road', 'Silk Board', 'Bommasandra'];
/** Each screen's vocabulary - what the browser recogniser kept getting wrong. */
export const ROLE_KEYTERMS: Record<SttRole, readonly string[]> = {
  bystander: [
    'साँस', 'सांस नहीं आ रही', 'साँस नहीं चल रही', 'खून', 'बेहोश', 'होश में', 'व्हाट्सएप', 'WhatsApp', 'हाँ', 'नहीं',
    'सिर फटा', 'कान से खून', 'गर्दन', 'सीपीआर', 'CPR', 'आ गई एम्बुलेंस', 'एम्बुलेंस आ गई', 'क्या करूँ',
  ],
  emt: [
    'SpO2', 'BP', 'GCS', 'airway', 'airway clear', 'airway compromised', 'breathing', 'pulse', 'respiratory rate', 'confirm', 'discard', 'undo',
    'cervical collar', 'collar applied', 'oxygen', 'BVM', 'suction', 'trauma dressing', 'tourniquet', 'IV fluids', 'AED', 'spine board',
    'Mannitol', 'acknowledged', 'started', 'E2 V1 M4', 'हाँ', 'ठीक है', 'साँस नहीं आ रही',
  ],
  er: [
    'accept', 'refer', 'refer patient', 'divert', 'Electronic City Trauma Centre', 'Hosur Road General Hospital', 'Silk Board Neuro and Spine Institute',
    'airway tray', 'airway tray ready', 'resus bay', 'bay ready', 'trauma team', 'blood bank', 'O negative', 'TXA', 'CT head', 'C-spine',
    'door to CT', 'triage done', 'OT ready', "Doctor's Hub", 'send report to Doctor\'s Hub', 'escalate to specialists', 'neurosurgery', 'GCS', 'SpO2',
  ],
  hub: [
    'Mannitol', 'Mannitol 20%', 'drops per minute', 'hypertonic saline', 'tranexamic acid', 'TXA', 'normal saline', 'Ringer lactate', 'D5W',
    'hypotonic fluids', 'nasal intubation', 'NSAIDs', 'sedatives', 'head elevation', '30 degrees', 'SpO2', 'oxygen', 'GCS', 'ICP',
    'contraindicated', 'avoid', 'do not give', 'Dr. Nair', 'neurosurgery', 'trauma surgery', 'ICU',
  ],
};

export const isSttRole = (r: unknown): r is SttRole => r === 'bystander' || r === 'emt' || r === 'er' || r === 'hub';

/** Role terms first, then up to MAX_CLIENT_KEYTERMS client extras; deduped, trimmed, capped (50 x 64). */
export function keytermsFor(role: SttRole, extra: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (t: unknown) => {
    if (typeof t !== 'string') return;
    const v = t.replace(/\s+/g, ' ').trim().slice(0, MAX_KEYTERM_CHARS);
    if (!v || seen.has(v.toLowerCase()) || out.length >= MAX_KEYTERMS) return;
    seen.add(v.toLowerCase());
    out.push(v);
  };
  for (const t of SHARED_TERMS) add(t);
  for (const t of ROLE_KEYTERMS[role]) add(t);
  if (Array.isArray(extra)) for (const t of extra.slice(0, MAX_CLIENT_KEYTERMS)) add(t);
  return out;
}

export const GROQ_STT_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
export const GROQ_STT_MODEL = 'whisper-large-v3-turbo';
/** ~45 s of 16 kHz 16-bit mono WAV, base64-encoded. */
export const MAX_AUDIO_B64 = 2_000_000;
const TIMEOUT_MS = 6000;

function readEnv(): SttEnv {
  const e = readProcessEnv();
  return { STT_ADAPTER: e.STT_ADAPTER, SARVAM_API_KEY: e.SARVAM_API_KEY, SARVAM_STT_MODEL: e.SARVAM_STT_MODEL, GROQ_API_KEY: e.GROQ_API_KEY, WISPR_WS_URL: e.WISPR_WS_URL, WISPR_API_KEY: e.WISPR_API_KEY, WISPR_TOKEN_URL: e.WISPR_TOKEN_URL };
}

export const wisprConfigured = (env: SttEnv) => Boolean(env.WISPR_WS_URL && env.WISPR_API_KEY && env.WISPR_TOKEN_URL);
export const groqSttConfigured = (env: SttEnv) => env.STT_ADAPTER === 'groq' && Boolean(env.GROQ_API_KEY);
/** Sarvam is the default cloud recogniser whenever its key is set (unless another adapter is forced). */
export const sarvamSttConfigured = (env: SttEnv) =>
  Boolean(env.SARVAM_API_KEY) && (!env.STT_ADAPTER || env.STT_ADAPTER === 'sarvam');
export const sarvamSttModel = (env: SttEnv) => (env.SARVAM_STT_MODEL && /^saaras:v\d/.test(env.SARVAM_STT_MODEL) ? env.SARVAM_STT_MODEL : SARVAM_STT_MODEL);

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
  if (env.STT_ADAPTER === 'browser') return { enabled: false };
  if (sarvamSttConfigured(env)) return { enabled: true, adapter: 'sarvam', model: sarvamSttModel(env) };
  if (wisprConfigured(env) && /^wss:\/\//.test(env.WISPR_WS_URL!) && (!env.STT_ADAPTER || env.STT_ADAPTER === 'wispr')) {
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

interface SarvamAttempt {
  text?: string;
  language?: string | null;
  reason?: string;
}

async function sarvamOnce(fetchImpl: FetchLike, env: SttEnv, bytes: Uint8Array, model: string, keyterms: string[] | null, ms: number): Promise<SarvamAttempt> {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'audio/wav' }), 'speech.wav');
  form.append('model', model);
  form.append('mode', SARVAM_STT_MODE);
  form.append('language_code', 'unknown');
  if (keyterms?.length) form.append('keyterms', JSON.stringify(keyterms));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetchImpl(SARVAM_STT_URL, { method: 'POST', headers: { 'api-subscription-key': env.SARVAM_API_KEY! }, body: form, signal: ctrl.signal });
    if (!r.ok) return { reason: `sarvam_stt_http_${r.status}` };
    const j = (await r.json()) as { transcript?: unknown; language_code?: unknown };
    if (typeof j.transcript !== 'string') return { reason: 'sarvam_stt_bad_body' };
    return { text: j.transcript.trim(), language: typeof j.language_code === 'string' ? j.language_code : null };
  } catch {
    return { reason: ctrl.signal.aborted ? 'sarvam_stt_timeout' : 'sarvam_stt_network' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sarvam saaras:v4 (codemix, auto language, keyterms); on any failure ONE retry on saaras:v3
 * (no keyterms - v4 only) if the 4.5 s budget allows. 401 / 403 / 429 are not retried.
 */
export async function sarvamStt(body: unknown, env: SttEnv, fetchImpl: FetchLike = fetch, now: () => number = Date.now) {
  const b = (body && typeof body === 'object' ? body : {}) as { audio?: unknown; role?: unknown; keyterms?: unknown };
  if (typeof b.audio !== 'string' || !b.audio || b.audio.length > MAX_SARVAM_AUDIO_B64) return { status: 400, body: { text: null, error: 'Expected { audio: base64 wav <= 25 s }' } };
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(b.audio);
  } catch {
    return { status: 400, body: { text: null, error: 'Invalid base64' } };
  }
  const role: SttRole = isSttRole(b.role) ? b.role : 'bystander';
  const started = now();
  const model = sarvamSttModel(env);
  const first = await sarvamOnce(fetchImpl, env, bytes, model, model === 'saaras:v4' ? keytermsFor(role, b.keyterms) : null, SARVAM_STT_TIMEOUT_MS);
  if (first.text !== undefined) return { status: 200, body: { text: first.text, language: first.language ?? null, model, ms: now() - started } };
  const left = SARVAM_STT_BUDGET_MS - (now() - started);
  const retryable = !/http_(401|403|429)$/.test(first.reason ?? '') && model !== SARVAM_STT_FALLBACK_MODEL;
  if (retryable && left >= SARVAM_STT_MIN_RETRY_MS) {
    const second = await sarvamOnce(fetchImpl, env, bytes, SARVAM_STT_FALLBACK_MODEL, null, left);
    if (second.text !== undefined) return { status: 200, body: { text: second.text, language: second.language ?? null, model: SARVAM_STT_FALLBACK_MODEL, ms: now() - started } };
    return { status: 503, body: { text: null, reason: `${first.reason},${second.reason}` } };
  }
  return { status: 503, body: { text: null, reason: first.reason } };
}

export async function handleStt(body: unknown, env: SttEnv, fetchImpl: FetchLike = fetch) {
  if (env.STT_ADAPTER !== 'browser' && sarvamSttConfigured(env)) return sarvamStt(body, env, fetchImpl);
  if (!groqSttConfigured(env)) return { status: 503, body: { text: null, reason: 'no_key' } };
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
