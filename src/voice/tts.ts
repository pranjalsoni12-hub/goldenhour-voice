import type { ScriptLine } from '../types';
import { audioSandboxed, recordSandboxSpeech } from './audioSandbox';

/**
 * Speech output that tracks whether the app is currently talking. Speech recognition
 * subscribes to this to avoid hearing its own voice (echo).
 *
 * Two engines:
 *  - OPTIONAL cloud voice via /api/tts (Sarvam Bulbul V4 Flash, 2 s server timeout),
 *    used only after a one-time GET /api/tts probe returns JSON {enabled:true}.
 *  - Browser speechSynthesis (prefers "Google हिन्दी"), used everywhere else - Docker,
 *    vite preview, tests - and as a silent per-utterance fallback whenever the cloud
 *    call is slow, rate-limited, fails, or the browser blocks playback.
 *
 * "Speaking" (= mic muted by the echo guard) is tied strictly to ACTUAL playback:
 * from the utterance's onstart / the audio's "playing" event until it ends - never
 * during a slow network fetch.
 *
 * Strictly one audio stream at a time: every utterance - cloud clip, browser line, CPR
 * count - runs through ONE queue, and before anything starts playing any leftover stream
 * is paused and rewound. Overlapping streams are what makes a voice sound "shrivelled".
 * cancelSpeech() stops everything immediately.
 */
export type TtsLang = 'hi-IN' | 'en-IN';
/** Whose screen is speaking: the bystander coach (warm, unhurried) or the EMT / ER read-backs (crisp, neutral). */
export type TtsRole = 'bystander' | 'emt';
type Listener = (speaking: boolean) => void;
/** Which voice is (or was last) heard - shown in the header and Demo menu. */
export type SpeechEngine = 'Sarvam' | 'ElevenLabs' | 'Browser TTS';

export interface SpeakOptions {
  /** false = always use the browser voice (e.g. the CPR count, which must keep its rhythm). */
  cloud?: boolean;
  /** Default 'bystander'. Picks the cloud speaker + pace on the server. */
  role?: TtsRole;
  /** Bystander dialect; 'bun' may route to an optional regional cloud voice. */
  dialect?: 'hi' | 'bun';
}

const synth: SpeechSynthesis | null =
  typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null;

let voices: SpeechSynthesisVoice[] = [];
let active = 0;
/** When the last line stopped playing (0 = never) - the echo guard's clock. */
let lastPlaybackEnd = 0;
/** Lines recently handed to a voice (both scripts), newest last - what an echo would repeat. */
let recentLines: Array<{ text: string; at: number }> = [];
const RECENT_KEEP_MS = 30_000;

function rememberSpoken(text: string) {
  const now = Date.now();
  recentLines = recentLines.filter((l) => now - l.at < RECENT_KEEP_MS).slice(-15);
  recentLines.push({ text, at: now });
}

/** Lines handed to a voice in the last 30 s (for the echo guard). */
export const recentSpokenLines = (now = Date.now()): string[] => recentLines.filter((l) => now - l.at < RECENT_KEEP_MS).map((l) => l.text);
/** Time the last line finished playing (0 = nothing played yet). */
export const lastPlaybackEndedAt = (): number => lastPlaybackEnd;
/** Tests only: forget the recent lines and the playback clock. */
export function resetSpokenMemory(): void {
  recentLines = [];
  lastPlaybackEnd = 0;
}
let generation = 0;
const listeners = new Set<Listener>();

function refreshVoices() {
  if (synth) voices = synth.getVoices();
}
if (synth) {
  refreshVoices();
  synth.addEventListener('voiceschanged', refreshVoices);
}

function setActive(next: number) {
  const was = active > 0;
  active = Math.max(0, next);
  const now = active > 0;
  if (was && !now) lastPlaybackEnd = Date.now();
  if (was !== now) listeners.forEach((l) => l(now));
}

// ------------------------------------------------------------------ active-engine indicator

let lastEngine: SpeechEngine | null = null;
let playingNow: SpeechEngine | null = null;
const engineListeners = new Set<() => void>();

function setPlaying(engine: SpeechEngine | null) {
  playingNow = engine;
  const changed = engine !== null && engine !== lastEngine;
  if (engine) lastEngine = engine;
  if (changed) engineListeners.forEach((l) => l());
}

/** Engine producing sound right now (null when silent). */
export const playingEngine = (): SpeechEngine | null => playingNow;

/** Engine last heard, or the one the next line will use. */
export function speechEngine(): SpeechEngine {
  return lastEngine ?? (cloudStatus === 'on' ? 'Sarvam' : 'Browser TTS');
}

export function onEngineChange(listener: () => void): () => void {
  engineListeners.add(listener);
  return () => {
    engineListeners.delete(listener);
  };
}

export const ttsSupported = () => synth !== null;
export const isSpeaking = () => active > 0;

export function onSpeakingChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const PREFERRED_HINDI_VOICE = 'Google हिन्दी';
/** EMT / ER read-backs: crisp and neutral, normal speed. */
export const EN_RATE = 1.0;
/** Bystander coaching: warm, calm and unhurried. */
export const DEFAULT_RATE = 1.0;

type VoiceLike = Pick<SpeechSynthesisVoice, 'name' | 'lang'>;
const langOf = (v: VoiceLike) => v.lang.toLowerCase().replace('_', '-');
const googleFirst = <T extends VoiceLike>(list: T[]) => [...list].sort((a, b) => Number(b.name.startsWith('Google')) - Number(a.name.startsWith('Google')));

/**
 * Indian voices first. Hindi: "Google हिन्दी", then any hi-IN voice. English (EMT / ER):
 * en-IN, then a hi-IN voice (Indian accent reads English fine), then en-GB, then other
 * English, and only then en-US - an American voice is never picked while an Indian one exists.
 */
export function pickVoice<T extends VoiceLike>(list: readonly T[], lang: TtsLang): T | undefined {
  const all = [...list];
  const hi = googleFirst(all.filter((v) => langOf(v) === 'hi-in'));
  if (lang === 'hi-IN') return all.find((v) => v.name === PREFERRED_HINDI_VOICE) ?? hi[0] ?? all.find((v) => langOf(v).startsWith('hi'));
  const enIn = googleFirst(all.filter((v) => langOf(v) === 'en-in'));
  if (enIn.length) return enIn[0];
  if (hi.length) return all.find((v) => v.name === PREFERRED_HINDI_VOICE) ?? hi[0];
  const en = all.filter((v) => langOf(v).startsWith('en'));
  return googleFirst(en.filter((v) => langOf(v) === 'en-gb'))[0] ?? googleFirst(en.filter((v) => langOf(v) !== 'en-us'))[0] ?? googleFirst(en)[0];
}

function findVoice(lang: TtsLang): SpeechSynthesisVoice | undefined {
  return pickVoice(voices, lang);
}

// ------------------------------------------------------------------ browser speechSynthesis

function speakBrowser(text: string, lang: TtsLang, rate: number): Promise<void> {
  if (!synth || !text.trim()) return Promise.resolve();
  return new Promise((resolve) => {
    const gen = generation;
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = rate;
    const voice = findVoice(lang);
    utter.lang = voice?.lang ?? lang;
    if (voice) utter.voice = voice;

    let finished = false;
    let started = false;
    // Chrome occasionally never fires onend - a generous guard keeps state sane.
    const guard = setTimeout(() => finish(), (text.length * 120) / rate + 3000);
    function finish() {
      if (finished) return;
      finished = true;
      clearTimeout(guard);
      if (started && gen === generation) {
        setPlaying(null);
        setActive(active - 1);
      }
      resolve();
    }
    // Mic mutes only once audio actually starts (queued utterances keep it live).
    utter.onstart = () => {
      if (finished || started || gen !== generation) return;
      started = true;
      setPlaying('Browser TTS');
      setActive(active + 1);
    };
    utter.onend = finish;
    utter.onerror = finish;
    try {
      stopLeftoverClip();
      if (synth.paused) synth.resume();
      synth.speak(utter);
    } catch {
      finish();
    }
  });
}

/** Romanised/Devanagari choice for the browser voice: Devanagari needs a hi-IN voice. */
function speakLineBrowser(line: ScriptLine, rate: number): Promise<void> {
  const useHindi = voices.length === 0 || Boolean(findVoice('hi-IN'));
  return useHindi ? speakBrowser(line.dev || line.roman, 'hi-IN', rate) : speakBrowser(line.roman, 'en-IN', rate);
}

// ------------------------------------------------------------------ optional cloud voice

export const TTS_ENDPOINT = '/api/tts';
const PROBE_TIMEOUT_MS = 1500;
/** Server aborts Sarvam at 2 s; the client gives up shortly after and speaks locally. */
export const CLOUD_TTS_TIMEOUT_MS = 2500;
/** After a failure, skip the cloud for a while so later lines don't each wait for it. */
export const CLOUD_COOLDOWN_MS = 60_000;
const CACHE_MAX = 40;

type CloudStatus = 'unknown' | 'on' | 'off';
let cloudStatus: CloudStatus = 'off';
let probing: Promise<void> | null = null;
let cooldownUntil = 0;
let queue: Promise<void> = Promise.resolve();
let inflight: AbortController | null = null;
let current: { audio: HTMLAudioElement; finish: (ok: boolean) => void } | null = null;
type Clip = { audio: string; mimeType: string; provider: SpeechEngine };
const cache = new Map<string, Clip>();

/** Pause + rewind a cloud clip that is somehow still playing (one stream at a time). */
function stopLeftoverClip() {
  if (!current) return;
  try {
    current.audio.pause();
    current.audio.currentTime = 0;
  } catch {
    // ignore
  }
  current.finish(true);
}

/** Run a speech job after everything queued before it; dropped if cancelSpeech() ran meanwhile. */
function enqueue(job: () => Promise<void>): Promise<void> {
  const gen = generation;
  const run = async () => {
    if (gen !== generation) return;
    await job();
  };
  const next = queue.then(run, run).catch(() => undefined);
  queue = next;
  return next;
}

export const cloudTtsStatus = (): CloudStatus => cloudStatus;
const cloudReady = () => cloudStatus === 'on' && Date.now() >= cooldownUntil && typeof Audio !== 'undefined';

/** Probe GET /api/tts once (browser only). Anything but JSON {enabled:true} keeps the cloud off. */
export function initCloudTts(): Promise<void> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return Promise.resolve();
  if (!probing) {
    cloudStatus = 'unknown';
    probing = (async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
      try {
        const r = await fetch(TTS_ENDPOINT, { headers: { accept: 'application/json' }, signal: ctrl.signal });
        const ok = r.ok && (r.headers.get('content-type') ?? '').includes('application/json');
        const body = ok ? ((await r.json()) as { enabled?: unknown }) : null;
        cloudStatus = body?.enabled === true ? 'on' : 'off';
      } catch {
        cloudStatus = 'off';
      } finally {
        clearTimeout(timer);
        engineListeners.forEach((l) => l()); // the indicator now knows which voice comes next
      }
    })();
  }
  return probing;
}

async function fetchClip(text: string, lang: TtsLang, role: TtsRole, dialect: 'hi' | 'bun'): Promise<Clip | null> {
  const key = `${role}|${dialect}|${lang}|${text}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const ctrl = new AbortController();
  inflight = ctrl;
  const timer = setTimeout(() => ctrl.abort(), CLOUD_TTS_TIMEOUT_MS);
  try {
    const r = await fetch(TTS_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, lang, role, dialect }),
      signal: ctrl.signal,
    });
    if (!r.ok || !(r.headers.get('content-type') ?? '').includes('application/json')) return null;
    const body = (await r.json()) as { audio?: unknown; mimeType?: unknown; provider?: unknown };
    if (typeof body.audio !== 'string' || !body.audio) return null;
    const clip: Clip = {
      audio: body.audio,
      mimeType: typeof body.mimeType === 'string' ? body.mimeType : 'audio/wav',
      provider: body.provider === 'elevenlabs' ? 'ElevenLabs' : 'Sarvam',
    };
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(key, clip);
    return clip;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (inflight === ctrl) inflight = null;
  }
}

function playClip(clip: Clip, textLength: number): Promise<boolean> {
  return new Promise((resolve) => {
    let url = '';
    let settled = false;
    let playing = false;
    let guard: ReturnType<typeof setTimeout> | undefined;
    const gen = generation;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (guard !== undefined) clearTimeout(guard);
      if (playing && gen === generation) {
        setPlaying(null);
        setActive(active - 1);
      }
      if (current?.finish === finish) current = null;
      if (url) URL.revokeObjectURL(url);
      resolve(ok);
    };
    try {
      const bin = atob(clip.audio);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      url = URL.createObjectURL(new Blob([bytes], { type: clip.mimeType }));
      stopLeftoverClip();
      if (synth?.speaking) synth.cancel(); // never on top of a browser line
      const audio = new Audio(url);
      current = { audio, finish };
      // Mic mutes only while sound is actually coming out.
      audio.onplaying = () => {
        if (settled || playing || gen !== generation) return;
        playing = true;
        setPlaying(clip.provider);
        setActive(active + 1);
      };
      audio.onended = () => finish(true);
      // Once sound has come out, a later error must NOT replay the whole line on the browser
      // voice - that is how a line got spoken twice back-to-back. Only a clip that never
      // started falls back.
      audio.onerror = () => finish(playing);
      guard = setTimeout(() => finish(true), textLength * 150 + 10_000);
      // Autoplay blocks reject here -> caller falls back to speechSynthesis.
      audio.play().catch(() => finish(playing));
    } catch {
      finish(false);
    }
  });
}

function speakCloud(text: string, lang: TtsLang, opts: SpeakOptions, fallback: () => Promise<void>): Promise<void> {
  const gen = generation;
  const role = opts.role ?? 'bystander';
  const dialect = role === 'emt' ? 'hi' : (opts.dialect ?? 'hi'); // EMT / ER: never a dialect
  return enqueue(async () => {
    const clip = await fetchClip(text, lang, role, dialect);
    if (gen !== generation) return;
    const played = clip ? await playClip(clip, text.length) : false;
    if (gen !== generation || played) return;
    cooldownUntil = Date.now() + CLOUD_COOLDOWN_MS;
    await fallback(); // seamless: same words, browser voice
  });
}

// ------------------------------------------------------------------ speech-only text clean-up

const ACRONYMS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bspo2\b/gi, 'S P O 2'],
  [/\bsbp\b/gi, 'S B P'], // before BP, so "SBP" never becomes "S B P" + "B P"
  [/\bbp\b/gi, 'B P'],
  [/\brr\b/gi, 'R R'],
  [/\bgcs\b/gi, 'G C S'],
  [/\bcpr\b/gi, 'C P R'],
];

/**
 * Devanagari spellings of "WhatsApp". A Hindi voice reads "व्हाट्सऐप" as "bhaatsapp", so the
 * spoken text swaps it - the on-screen line keeps the Devanagari.
 */
const WHATSAPP_DEV = /(?:व्हाट्सऐप|व्हाट्सएप|व्हाट्सअप|व्हाट्सैप|व्हाट्सप्प|व्हॉट्सऐप|व्हॉट्सएप|वाट्सऐप|वाट्सएप|वाट्सअप)/g;
/** Sarvam reads code-mixed English naturally; a browser Hindi voice says "वॉट्सऐप" correctly. */
export const WHATSAPP_SPOKEN: Record<SpeechTarget, string> = { cloud: 'WhatsApp', browser: 'वॉट्सऐप' };

const DEVANAGARI = /[\u0900-\u097F]/;

/** Which voice the text is prepared for: the cloud voice or the browser's speechSynthesis. */
export type SpeechTarget = 'cloud' | 'browser';

/**
 * Make text pronounceable - for SPEECH only, never shown in the UI:
 *  - "100-120" / "100–120" -> "100 से 120" / "100 se 120" (hi-IN) / "100 to 120" (en-IN), never "minus"
 *  - SpO2 / SBP / BP / RR / GCS / CPR spelled out letter by letter
 *  - "व्हाट्सऐप" -> "WhatsApp" (cloud) / "वॉट्सऐप" (browser Hindi), never "bhaatsapp"
 */
export function normalizeForSpeech(text: string, lang: TtsLang, target: SpeechTarget = 'browser'): string {
  // Devanagari text gets "से" (a Hindi voice misreads a Roman "se"); romanised Hindi keeps "se".
  const joiner = lang === 'hi-IN' ? (DEVANAGARI.test(text) ? 'से' : 'se') : 'to';
  let out = text.replace(/(\d+)\s*[-–—]\s*(\d+)/g, `$1 ${joiner} $2`);
  for (const [re, spoken] of ACRONYMS) out = out.replace(re, spoken);
  out = out.replace(WHATSAPP_DEV, lang === 'en-IN' ? 'WhatsApp' : WHATSAPP_SPOKEN[target]);
  return out;
}

const defaultRate = (lang: TtsLang) => (lang === 'en-IN' ? EN_RATE : DEFAULT_RATE);

// ------------------------------------------------------------------ public API

/** Text of the line most recently sent to a voice (both scripts) - for barge-in echo checks. */
let spokenText = '';
export const currentSpokenText = (): string => spokenText;

export function speak(text: string, lang: TtsLang, rate = defaultRate(lang), opts: SpeakOptions = {}): Promise<void> {
  if (!text.trim()) return Promise.resolve();
  spokenText = text;
  rememberSpoken(text);
  if (audioSandboxed()) {
    recordSandboxSpeech({
      text,
      lang,
      role: opts.role ?? 'bystander',
      dialect: opts.role === 'emt' ? 'hi' : (opts.dialect ?? 'hi'),
      cloud: normalizeForSpeech(text, lang, 'cloud'),
      browser: normalizeForSpeech(text, lang, 'browser'),
    });
    return Promise.resolve();
  }
  const forBrowser = normalizeForSpeech(text, lang, 'browser');
  if (opts.cloud !== false && cloudReady()) {
    return speakCloud(normalizeForSpeech(text, lang, 'cloud'), lang, opts, () => speakBrowser(forBrowser, lang, rate));
  }
  return enqueue(() => speakBrowser(forBrowser, lang, rate));
}

/**
 * Speak a script line. The cloud voice always gets the Devanagari text (natural Hindi
 * pronunciation), falling back to the romanised text only if Devanagari is missing.
 * The browser voice uses Devanagari with a hi-IN voice, else the romanised text with en-IN.
 */
export function speakLine(line: ScriptLine, opts: { rate?: number } & SpeakOptions = {}): Promise<void> {
  const rate = opts.rate ?? DEFAULT_RATE;
  spokenText = `${line.dev} ${line.roman}`;
  rememberSpoken(spokenText);
  if (audioSandboxed()) {
    const text = line.dev || line.roman;
    recordSandboxSpeech({
      text,
      lang: 'hi-IN',
      role: opts.role ?? 'bystander',
      dialect: opts.dialect ?? 'hi',
      cloud: normalizeForSpeech(text, 'hi-IN', 'cloud'),
      browser: normalizeForSpeech(text, 'hi-IN', 'browser'),
    });
    return Promise.resolve();
  }
  const spoken: ScriptLine = {
    roman: normalizeForSpeech(line.roman, 'hi-IN'),
    dev: line.dev ? normalizeForSpeech(line.dev, 'hi-IN', 'browser') : line.dev,
    en: line.en,
  };
  if (opts.cloud !== false && cloudReady()) {
    const cloudText = normalizeForSpeech(line.dev || line.roman, 'hi-IN', 'cloud');
    return speakCloud(cloudText, 'hi-IN', opts, () => speakLineBrowser(spoken, rate));
  }
  return enqueue(() => speakLineBrowser(spoken, rate));
}

export function cancelSpeech(): void {
  if (audioSandboxed()) return; // an evaluation run never touches the live voice
  generation += 1;
  inflight?.abort();
  inflight = null;
  if (current) {
    try {
      current.audio.pause();
      current.audio.currentTime = 0;
    } catch {
      // ignore
    }
    current.finish(true);
  }
  queue = Promise.resolve();
  synth?.cancel();
  playingNow = null;
  setActive(0);
}

/** Resolves once nothing is being spoken (or after maxMs). */
export function whenIdle(maxMs = 15000): Promise<void> {
  if (!isSpeaking()) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, maxMs);
    const unsub = onSpeakingChange((speaking) => {
      if (!speaking) done();
    });
    function done() {
      clearTimeout(timer);
      unsub();
      resolve();
    }
  });
}
