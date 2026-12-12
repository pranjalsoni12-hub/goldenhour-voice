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
 *   Devanagari, English words in Latin - what the keyword rules match), language_code hi-IN /
 *   en-IN for the bystander (pinned to the call language), unknown (auto-detect) for the others, keyterms = JSON array (<= 50 x 64 chars, v4 only)
 *   biasing each screen's vocabulary ("Electronic City", "airway tray", "Mannitol"...).
 *   Failover (only when Sarvam fails): saaras:v3, then Groq Whisper whisper-large-v3-turbo with
 *   the same audio (GROQ_API_KEY), inside a 4.2 s budget. REST max is 30 s; we cap 25 s.
 *   Non-Hindi/English languages and short low-confidence noise -> 200 { text: '', ignored: true }.
 * STT_ADAPTER=browser forces the browser recogniser even with a key. Keys stay server-side.
 */
import { json, readProcessEnv, type FetchLike } from './_lib/twilio.js';
import { sttDropReason } from '../src/ai/sttFilter.js';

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
/** Groq Whisper as the server-side cross-vendor fallback: whenever GROQ_API_KEY is set. */
export const groqSttFallback = (env: SttEnv) => Boolean(env.GROQ_API_KEY) && env.STT_ADAPTER !== 'browser';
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
  probability?: number | null;
  reason?: string;
}

/** Demo ▾ "Force Sarvam STT/TTS Down": the request skips Sarvam (proves the live failover). */
export const SIMULATE_SARVAM_DOWN = 'sarvam_down';
/** Whole request across tiers (only reached when Sarvam fails). The browser waits 4.6 s. */
export const STT_TOTAL_BUDGET_MS = 4200;
/** Below this there is no point starting the Groq Whisper fallback. */
const GROQ_MIN_MS = 600;
/**
 * Whisper prompt for the bystander (language "hi"): primes clean Devanagari Hindi - without it
 * Whisper can drift into Urdu script for spoken Hindi.
 */
export const GROQ_HI_PROMPT = 'यह 108 सड़क दुर्घटना इमरजेंसी कॉल है।';

/** Sarvam language_code: the bystander's call language (hi-IN / en-IN), auto-detect elsewhere. */
export function sarvamLanguageCode(role: SttRole, lang: 'hi' | 'en'): string {
  if (role !== 'bystander') return 'unknown';
  return lang === 'en' ? 'en-IN' : 'hi-IN';
}

async function sarvamOnce(fetchImpl: FetchLike, env: SttEnv, bytes: Uint8Array, model: string, keyterms: string[] | null, ms: number, languageCode = 'unknown'): Promise<SarvamAttempt> {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'audio/wav' }), 'speech.wav');
  form.append('model', model);
  form.append('mode', SARVAM_STT_MODE);
  form.append('language_code', languageCode);
  if (keyterms?.length) form.append('keyterms', JSON.stringify(keyterms));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetchImpl(SARVAM_STT_URL, { method: 'POST', headers: { 'api-subscription-key': env.SARVAM_API_KEY! }, body: form, signal: ctrl.signal });
    if (!r.ok) return { reason: `sarvam_stt_http_${r.status}` };
    const j = (await r.json()) as { transcript?: unknown; language_code?: unknown; language_probability?: unknown };
    if (typeof j.transcript !== 'string') return { reason: 'sarvam_stt_bad_body' };
    return {
      text: j.transcript.trim(),
      language: typeof j.language_code === 'string' ? j.language_code : null,
      probability: typeof j.language_probability === 'number' ? j.language_probability : null,
    };
  } catch {
    return { reason: ctrl.signal.aborted ? 'sarvam_stt_timeout' : 'sarvam_stt_network' };
  } finally {
    clearTimeout(timer);
  }
}

/** Groq Whisper with the same audio: Hindi (Devanagari-primed) for the bystander, English for the clinical screens. */
async function groqOnce(fetchImpl: FetchLike, env: SttEnv, bytes: Uint8Array, lang: 'hi' | 'en', ms: number): Promise<SarvamAttempt> {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'audio/wav' }), 'speech.wav');
  form.append('model', GROQ_STT_MODEL);
  form.append('language', lang);
  if (lang === 'hi') form.append('prompt', GROQ_HI_PROMPT);
  form.append('response_format', 'json');
  form.append('temperature', '0');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetchImpl(GROQ_STT_URL, { method: 'POST', headers: { authorization: `Bearer ${env.GROQ_API_KEY}` }, body: form, signal: ctrl.signal });
    if (!r.ok) return { reason: `groq_stt_http_${r.status}` };
    const j = (await r.json()) as { text?: unknown };
    if (typeof j.text !== 'string') return { reason: 'groq_stt_bad_body' };
    return { text: j.text.trim(), language: lang === 'hi' ? 'hi-IN' : 'en-IN', probability: null };
  } catch {
    return { reason: ctrl.signal.aborted ? 'groq_stt_timeout' : 'groq_stt_network' };
  } finally {
    clearTimeout(timer);
  }
}

/** A transcript, or { text: '', ignored: true } when it is another language / short low-confidence noise. */
function sttReply(a: SarvamAttempt, model: string, ms: number) {
  const text = a.text ?? '';
  const drop = sttDropReason(text, a.language, a.probability);
  if (drop) return { status: 200, body: { text: '', ignored: true, reason: drop, language: a.language ?? null, model, ms } };
  return { status: 200, body: { text, language: a.language ?? null, model, ms } };
}

/**
 * Four tiers (the 4th, the browser recogniser, lives in the client):
 *  1. Sarvam saaras:v4 (codemix, auto language, keyterms);
 *  2. Sarvam saaras:v3 - on a 5xx / network error, if >= 1 s is left;
 *  3. Groq Whisper (whisper-large-v3-turbo), same audio - on 401 / 403 / 429 / timeout straight
 *     away, else after v3; also when Sarvam has no key or Demo ▾ forces it down.
 * Every tier's transcript passes the language allowlist and the low-confidence noise drop.
 * The happy path is unchanged: one Sarvam v4 call.
 */
export async function handleStt(body: unknown, env: SttEnv, fetchImpl: FetchLike = fetch, now: () => number = Date.now) {
  const b = (body && typeof body === 'object' ? body : {}) as { audio?: unknown; role?: unknown; keyterms?: unknown; lang?: unknown; simulate?: unknown };
  if (env.STT_ADAPTER === 'browser') return { status: 503, body: { text: null, reason: 'browser' } };
  const sarvamDown = b.simulate === SIMULATE_SARVAM_DOWN;
  const useSarvam = sarvamSttConfigured(env) && !sarvamDown;
  const groq = groqSttFallback(env);
  if (!useSarvam && !groq) return { status: 503, body: { text: null, reason: sarvamDown ? 'sarvam_down_simulated,no_groq_key' : 'no_key' } };
  const max = useSarvam ? MAX_SARVAM_AUDIO_B64 : MAX_AUDIO_B64;
  if (typeof b.audio !== 'string' || !b.audio || b.audio.length > max) return { status: 400, body: { text: null, error: 'Expected { audio: base64 wav <= 25 s }' } };
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(b.audio);
  } catch {
    return { status: 400, body: { text: null, error: 'Invalid base64' } };
  }
  const role: SttRole = isSttRole(b.role) ? b.role : 'bystander';
  const lang: 'hi' | 'en' = b.lang === 'en-IN' ? 'en' : b.lang === 'hi-IN' ? 'hi' : role === 'bystander' ? 'hi' : 'en';
  // The bystander is pinned to the call language: auto-detect turned spoken Hindi into Urdu /
  // other scripts that were then dropped (four caller turns lost in one live test). codemix still
  // keeps English words in Latin. EMT / ER / Hub stay on auto-detect.
  const languageCode = sarvamLanguageCode(role, lang);
  const started = now();
  const left = () => started + STT_TOTAL_BUDGET_MS - now();
  const reasons: string[] = sarvamDown ? ['sarvam_down_simulated'] : [];

  if (useSarvam) {
    const model = sarvamSttModel(env);
    const first = await sarvamOnce(fetchImpl, env, bytes, model, model === 'saaras:v4' ? keytermsFor(role, b.keyterms) : null, Math.min(SARVAM_STT_TIMEOUT_MS, left()), languageCode);
    if (first.text !== undefined) return sttReply(first, model, now() - started);
    reasons.push(first.reason ?? 'sarvam_stt_failed');
    const auth = /http_(401|403|429)$/.test(first.reason ?? '');
    // With Groq available, a rate limit / auth error / timeout goes cross-vendor at once.
    const straightToGroq = groq && (auth || /timeout$/.test(first.reason ?? ''));
    if (!auth && !straightToGroq && model !== SARVAM_STT_FALLBACK_MODEL && left() >= SARVAM_STT_MIN_RETRY_MS) {
      const second = await sarvamOnce(fetchImpl, env, bytes, SARVAM_STT_FALLBACK_MODEL, null, Math.min(groq ? 1400 : SARVAM_STT_BUDGET_MS, left()), languageCode);
      if (second.text !== undefined) return sttReply(second, SARVAM_STT_FALLBACK_MODEL, now() - started);
      reasons.push(second.reason ?? 'sarvam_stt_failed');
    }
  }
  if (groq) {
    const ms = useSarvam || sarvamDown ? left() : TIMEOUT_MS;
    if (ms >= GROQ_MIN_MS) {
      const g = await groqOnce(fetchImpl, env, bytes, lang, ms);
      if (g.text !== undefined) return sttReply(g, GROQ_STT_MODEL, now() - started);
      reasons.push(g.reason ?? 'groq_stt_failed');
    } else reasons.push('groq_stt_no_time');
  }
  return { status: 503, body: { text: null, reason: reasons.join(',') } };
}

/** Back-compat name: the Sarvam-first chain. */
export const sarvamStt = handleStt;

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
