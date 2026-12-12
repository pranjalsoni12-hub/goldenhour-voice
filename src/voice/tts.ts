import { demoFallbacks } from '../demo/fallbackSwitches';
import { recordLatency } from '../evals/latencyLog';
import type { ScriptLine } from '../types';
import { audioSandboxed, recordSandboxSpeech } from './audioSandbox';
import { isAudioMuted, onMuteChange } from './mute';

/**
 * Speech output that tracks whether the app is currently talking. Speech recognition
 * subscribes to this to avoid hearing its own voice (echo).
 *
 * Two engines:
 *  - OPTIONAL cloud voice via /api/tts (Sarvam bulbul:v4-flash, one v3 retry on the server),
 *    used only after a one-time GET /api/tts probe returns JSON {enabled:true}. Lines go out
 *    sentence by sentence and every chunk is requested at once (fetch-ahead).
 *  - Browser speechSynthesis (prefers "Google हिन्दी"), used everywhere else - Docker,
 *    vite preview, tests - and as a per-chunk fallback whenever the cloud call is slow,
 *    rate-limited, fails, or the browser blocks playback. One failure never switches the
 *    cloud off: only 3 in a row pause it, for 20 s, and then it is tried again.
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
/**
 * The probe also wakes a cold /api/tts function: 1.5 s was too short on a cold start, the probe
 * latched "off" and line 1 of a live call came out of the robotic browser voice.
 */
export const PROBE_TIMEOUT_MS = 3500;
/** Longest a line waits for a probe that is still on its way before choosing a voice. */
export const PROBE_WAIT_MS = 3500;
/** The server gives Sarvam up to 4.5 s (v4-flash, then one v3 retry); the client waits a bit longer. */
export const CLOUD_TTS_TIMEOUT_MS = 4800;
/** Only this many cloud failures IN A ROW pause the cloud voice (one failure never does). */
export const CLOUD_FAILS_BEFORE_BACKOFF = 3;
/** ...and only briefly (max 10 s): one blip never locks Sarvam out for the rest of the call. */
export const CLOUD_BACKOFF_MS = 10_000;
/** A transient 429 / 5xx is retried once after this pause before the browser voice is used. */
export const CLOUD_RETRY_DELAY_MS = 250;
/** Rate limits and server errors are worth one more try; timeouts / no key / simulated outages are not. */
export const transientTtsFailure = (reason: string): boolean => /(?:^|_)(?:429|5\d\d)$/.test(reason);
/** Lines are sent to the cloud voice sentence by sentence (chunk 2 is generated while chunk 1 plays). */
export const CHUNK_MAX_CHARS = 160;
/** The first chunk is generated alone and fast (~1 s): the line starts playing while the rest is fetched. */
export const FIRST_CHUNK_MAX_CHARS = 80;
/**
 * Fixed short confirmations, pre-generated on each screen: never merged with the next sentence,
 * so "Saved. SpO2 89 ..." starts playing from the cache while the rest is generated.
 */
export const LEAD_CLIPS: readonly string[] = [
  'Saved.',
  'Confirmed.',
  'Discarded.',
  'Noted.',
  'All gear marked ready.',
  'Orders acknowledged.',
  'Report sent to Doctor\'s Hub.',
  'Referred to Electronic City Trauma Centre.',
  'Airway compromised — ER is alerted.',
];
const LEAD_SET = new Set(LEAD_CLIPS);
const CACHE_MAX = 60;

type CloudStatus = 'unknown' | 'on' | 'off';
let cloudStatus: CloudStatus = 'off';
let probing: Promise<void> | null = null;
let failStreak = 0;
let backoffUntil = 0;
let queue: Promise<void> = Promise.resolve();
const inflight = new Set<AbortController>();
let current: { audio: HTMLAudioElement; finish: (ok: boolean) => void } | null = null;
/** How to say the line that is playing right now again (for a barge-in false alarm). */
let nowLine: (() => Promise<void>) | null = null;
/** The line a barge-in cut short, and when. */
let cutLine: { replay: () => Promise<void>; at: number } | null = null;
/** A cut line is replayed only if the "interruption" turns out to be nothing within this time. */
export const CUT_REPLAY_WINDOW_MS = 8000;
const DUCK_VOLUME = 0.25;
let ducked = false;
type Clip = { audio: string; mimeType: string; provider: SpeechEngine };
type ClipResult = { clip: Clip } | { reason: string };
const cache = new Map<string, Clip>();
/** Requests already on their way, shared by a pre-warm and the line that needs the clip. */
const pending = new Map<string, Promise<ClipResult>>();

/** Honest voice tally (cloud-eligible lines only; the CPR count is always the browser voice). */
export interface VoiceStats {
  cloud: number;
  browser: number;
  /** Why the last line went to the browser voice ("sarvam_timeout", "backoff", "autoplay"...). */
  lastReason: string | null;
}
let stats: VoiceStats = { cloud: 0, browser: 0, lastReason: null };
export const voiceStats = (): VoiceStats => ({ ...stats });
/** Stable snapshot for React (a new object only when the tally changes). */
export const voiceStatsSnapshot = (): VoiceStats => stats;
const statsListeners = new Set<() => void>();
export function onVoiceStatsChange(listener: () => void): () => void {
  statsListeners.add(listener);
  return () => {
    statsListeners.delete(listener);
  };
}
/** Last cloud voice model that answered ("bulbul:v4-flash" / "bulbul:v3"); Diagnostics shows the active tier. */
let lastCloudModel: string | null = null;
let lastTier: 'cloud' | 'browser' | null = null;
export const ttsTier = (): string => (lastTier === 'browser' ? 'device speech' : lastTier === 'cloud' ? (lastCloudModel ?? 'Sarvam') : '—');

function tally(engine: 'cloud' | 'browser', reason?: string) {
  lastTier = engine;
  stats = { ...stats, [engine]: stats[engine] + 1, lastReason: engine === 'browser' ? (reason ?? stats.lastReason) : stats.lastReason };
  statsListeners.forEach((l) => l());
}

/** Tests only: forget the cloud failure streak, the tally and the clip cache. */
export function resetCloudVoice(): void {
  failStreak = 0;
  backoffUntil = 0;
  stats = { cloud: 0, browser: 0, lastReason: null };
  cache.clear();
  pending.clear();
}

function noteCloudResult(ok: boolean) {
  if (ok) {
    failStreak = 0;
    backoffUntil = 0;
    return;
  }
  failStreak += 1;
  if (failStreak >= CLOUD_FAILS_BEFORE_BACKOFF) {
    backoffUntil = Date.now() + CLOUD_BACKOFF_MS;
    failStreak = CLOUD_FAILS_BEFORE_BACKOFF - 1; // after the pause, one more failure pauses again
  }
}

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
/** Cloud voice usable for the next line: probed on, not in a short back-off, and audio exists. */
// Demo ▾ "Force Sarvam STT/TTS Down": device speech at once (no failing round trip per line).
const cloudReady = () => cloudStatus === 'on' && Date.now() >= backoffUntil && typeof Audio !== 'undefined' && !demoFallbacks().sarvamDown;
/** Tests / diagnostics: the cloud voice is in its short pause after repeated failures. */
export const cloudBackingOff = (): boolean => Date.now() < backoffUntil;

/** Probe GET /api/tts once (browser only). Anything but JSON {enabled:true} keeps the cloud off. */
export function initCloudTts(): Promise<void> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return Promise.resolve();
  if (!probing) {
    cloudStatus = 'unknown';
    probing = (async () => {
      // A timed-out probe (cold function) is tried once more instead of latching the cloud off.
      for (let attempt = 0; attempt < 2; attempt++) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
        try {
          const r = await fetch(TTS_ENDPOINT, { headers: { accept: 'application/json' }, signal: ctrl.signal });
          const ok = r.ok && (r.headers.get('content-type') ?? '').includes('application/json');
          const body = ok ? ((await r.json()) as { enabled?: unknown }) : null;
          cloudStatus = body?.enabled === true ? 'on' : 'off';
          break;
        } catch {
          cloudStatus = ctrl.signal.aborted && attempt === 0 ? 'unknown' : 'off';
          if (cloudStatus === 'off') break;
        } finally {
          clearTimeout(timer);
        }
      }
      if (cloudStatus === 'unknown') cloudStatus = 'off';
      engineListeners.forEach((l) => l()); // the indicator now knows which voice comes next
    })();
  }
  return probing;
}

/**
 * Resolves once the cloud voice is decided (at most PROBE_WAIT_MS): a line spoken while the probe
 * is still on its way waits for it instead of falling to the browser voice.
 */
function cloudDecided(): Promise<void> {
  if (cloudStatus !== 'unknown' || !probing) return Promise.resolve();
  return Promise.race([probing, new Promise<void>((r) => setTimeout(r, PROBE_WAIT_MS))]);
}
const awaitingProbe = (opts: SpeakOptions) => opts.cloud !== false && cloudStatus === 'unknown' && probing !== null && !demoFallbacks().sarvamDown;

/**
 * Call start, inside the Start tap: wake the probe, unlock HTML audio for this tab (a clip played
 * later from a timer is then never autoplay-blocked) and pre-generate the opening line.
 */
export function prepareCloudVoice(firstLines: Array<{ text: string; lang?: TtsLang }> = [], opts: SpeakOptions = {}): void {
  if (typeof window === 'undefined' || audioSandboxed()) return;
  void initCloudTts();
  try {
    if (typeof Audio !== 'undefined') {
      const a = new Audio(SILENT_WAV);
      a.volume = 0;
      void a.play().catch(() => undefined);
    }
  } catch {
    // ignore: the next real clip unlocks it
  }
  if (firstLines.length) void prewarmSpeech(firstLines, opts);
}
/** 1-sample silent WAV (44 bytes header + 2 bytes) for the audio unlock. */
const SILENT_WAV = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQIAAAAAAA==';

/**
 * Split a line into sentence-sized chunks (<= CHUNK_MAX_CHARS) for the cloud voice: short
 * requests come back fast, and the next chunk is generated while the first one plays. A
 * sentence longer than the cap is split at a comma, then at a space.
 */
export function splitForSpeech(text: string, max = CHUNK_MAX_CHARS): string[] {
  const sentences = text
    .trim()
    .split(/(?<=[।॥.!?…])\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
  const pieces: string[] = [];
  for (const sentence of sentences) {
    let rest = sentence;
    while (rest.length > max) {
      const window = rest.slice(0, max);
      const cut = Math.max(window.lastIndexOf(', '), window.lastIndexOf('، '));
      const at = cut > max * 0.4 ? cut + 1 : window.lastIndexOf(' ') > 0 ? window.lastIndexOf(' ') : max;
      pieces.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) pieces.push(rest);
  }
  // The first chunk is kept short: it is generated alone and starts the line quickly.
  if (pieces.length && pieces[0].length > FIRST_CHUNK_MAX_CHARS) {
    const first = pieces[0];
    const window = first.slice(0, FIRST_CHUNK_MAX_CHARS);
    const cut = Math.max(window.lastIndexOf(', '), window.lastIndexOf('، '));
    const at = cut > FIRST_CHUNK_MAX_CHARS * 0.4 ? cut + 1 : window.lastIndexOf(' ') > 0 ? window.lastIndexOf(' ') : FIRST_CHUNK_MAX_CHARS;
    pieces.splice(0, 1, first.slice(0, at).trim(), first.slice(at).trim());
  }
  // Merge very short neighbours ("जी।" + next) so the voice keeps its flow - but never a fixed
  // lead clip ("Saved."), and never past the short first-chunk cap.
  const out: string[] = [];
  for (const p of pieces) {
    const last = out[out.length - 1];
    const cap = out.length === 1 ? FIRST_CHUNK_MAX_CHARS : max;
    if (last !== undefined && !LEAD_SET.has(last) && !LEAD_SET.has(p) && (last.length < 20 || p.length < 20) && last.length + 1 + p.length <= cap) out[out.length - 1] = `${last} ${p}`;
    else out.push(p);
  }
  return out.length ? out : [text.trim()];
}

const clipKey = (text: string, lang: TtsLang, role: TtsRole, dialect: 'hi' | 'bun') => `${role}|${dialect}|${lang}|${text}`;

/** One clip from /api/tts (cached, de-duplicated while in flight); never throws. */
function fetchClip(text: string, lang: TtsLang, role: TtsRole, dialect: 'hi' | 'bun'): Promise<ClipResult> {
  const key = clipKey(text, lang, role, dialect);
  const hit = cache.get(key);
  if (hit) return Promise.resolve({ clip: hit });
  const already = pending.get(key);
  if (already) return already;
  const job = (async (): Promise<ClipResult> => {
    const first = await clipOnce(text, lang, role, dialect, key);
    if ('clip' in first || !transientTtsFailure(first.reason)) return first;
    await new Promise((r) => setTimeout(r, CLOUD_RETRY_DELAY_MS));
    return clipOnce(text, lang, role, dialect, key);
  })().finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}

/** One POST to /api/tts (the client timeout stays above the server's 4.5 s budget). */
function clipOnce(text: string, lang: TtsLang, role: TtsRole, dialect: 'hi' | 'bun', key: string): Promise<ClipResult> {
  return (async (): Promise<ClipResult> => {
    const ctrl = new AbortController();
    inflight.add(ctrl);
    const timer = setTimeout(() => ctrl.abort(), CLOUD_TTS_TIMEOUT_MS);
    const t0 = Date.now();
    try {
      const r = await fetch(TTS_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // English for the bystander only in the call's explicit English mode (never from STT).
        body: JSON.stringify({ text, lang, role, dialect, ...(role === 'bystander' && lang === 'en-IN' ? { bystanderLang: 'en' } : {}) }),
        signal: ctrl.signal,
      });
      if (!(r.headers.get('content-type') ?? '').includes('application/json')) return { reason: `http_${r.status}` };
      const body = (await r.json()) as { audio?: unknown; mimeType?: unknown; provider?: unknown; model?: unknown; reason?: unknown };
      if (typeof body.model === 'string') lastCloudModel = body.model;
      if (!r.ok || typeof body.audio !== 'string' || !body.audio) return { reason: typeof body.reason === 'string' ? body.reason : `http_${r.status}` };
      const clip: Clip = {
        audio: body.audio,
        mimeType: typeof body.mimeType === 'string' ? body.mimeType : 'audio/wav',
        provider: body.provider === 'elevenlabs' ? 'ElevenLabs' : 'Sarvam',
      };
      recordLatency('tts', Date.now() - t0);
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
      cache.set(key, clip);
      return { clip };
    } catch {
      return { reason: ctrl.signal.aborted ? 'client_timeout' : 'network' };
    } finally {
      clearTimeout(timer);
      inflight.delete(ctrl);
    }
  })();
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
      if (ducked) audio.volume = DUCK_VOLUME;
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

/**
 * Speak `chunks` on the cloud voice. Every chunk's request starts NOW (fetch-ahead), so only the
 * first one is waited for. A chunk the cloud can't deliver is spoken on the browser voice -
 * that chunk only; the next line tries the cloud again.
 */
function speakCloudChunks(chunks: string[], lang: TtsLang, opts: SpeakOptions, browserChunk: (i: number) => Promise<void>, replay: () => Promise<void>): Promise<void> {
  const gen = generation;
  const role = opts.role ?? 'bystander';
  const dialect = role === 'emt' ? 'hi' : (opts.dialect ?? 'hi'); // EMT / ER: never a dialect
  const requests = chunks.map((c) => fetchClip(c, lang, role, dialect));
  return enqueue(async () => {
    nowLine = replay;
    for (let i = 0; i < chunks.length; i++) {
      if (gen !== generation) return;
      const res = await requests[i];
      if (gen !== generation) return;
      if ('clip' in res) {
        const played = await playClip(res.clip, chunks[i].length);
        if (gen !== generation) return;
        if (played) {
          noteCloudResult(true);
          tally('cloud');
          continue;
        }
        tally('browser', 'autoplay');
      } else {
        noteCloudResult(false);
        tally('browser', res.reason);
      }
      await browserChunk(i); // seamless: same words, browser voice
    }
  });
}

/**
 * Pre-generate cloud clips for lines that are about to be spoken (call start: greeting, the
 * WhatsApp question, the CPR guide...), one request at a time in the background, so the first
 * words play without waiting. No-op when the cloud voice is off.
 */
export function prewarmSpeech(lines: Array<{ text: string; lang?: TtsLang }>, opts: SpeakOptions = {}): Promise<void> {
  if (audioSandboxed()) return Promise.resolve();
  if (awaitingProbe(opts)) return cloudDecided().then(() => (cloudReady() ? prewarmSpeech(lines, opts) : undefined));
  if (!cloudReady()) return Promise.resolve();
  const role = opts.role ?? 'bystander';
  const dialect = role === 'emt' ? 'hi' : (opts.dialect ?? 'hi');
  return (async () => {
    for (const { text, lang = 'hi-IN' } of lines) {
      for (const chunk of splitForSpeech(normalizeForSpeech(text, lang, 'cloud'))) {
        if (!cloudReady()) return;
        await fetchClip(chunk, lang, role, dialect);
      }
    }
  })();
}

/**
 * Raw cloud-voice audio for a short text (the Sarvam CPR count clips), or null when the cloud
 * voice is off / failing. Waits for a probe still on its way; never throws.
 */
export async function fetchCloudAudio(text: string, lang: TtsLang, opts: SpeakOptions = {}): Promise<ArrayBuffer | null> {
  if (audioSandboxed() || typeof atob === 'undefined') return null;
  await cloudDecided();
  if (!cloudReady()) return null;
  const role = opts.role ?? 'bystander';
  const dialect = role === 'emt' ? 'hi' : (opts.dialect ?? 'hi');
  const res = await fetchClip(normalizeForSpeech(text, lang, 'cloud'), lang, role, dialect);
  if (!('clip' in res)) return null;
  const bin = atob(res.clip.audio);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

/**
 * Sound this module did not play itself (the WebAudio CPR count) still counts as playback: the
 * mic gate, barge-in and the echo guard treat it like any spoken line. Returns the release.
 */
export function holdSpeaking(text: string): () => void {
  spokenText = text;
  rememberSpoken(text);
  setActive(active + 1);
  setPlaying('Sarvam');
  let released = false;
  return () => {
    if (released) return;
    released = true;
    setPlaying(null);
    setActive(active - 1);
  };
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
  // "Level-1 trauma" was read as "LEVEE L-1": always "Level 1" (also "Lvl-1", "L1 trauma").
  let out = text.replace(/\b(?:level|lvl)\s*[-–]?\s*(\d)\b/gi, 'Level $1').replace(/\bL\s*-?\s*1(?=\s+trauma)/gi, 'Level 1');
  out = out.replace(/(\d+)\s*[-–—]\s*(\d+)/g, `$1 ${joiner} $2`);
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
  if (isAudioMuted()) return Promise.resolve(); // presenter mute: shown and logged, not played
  // The probe is still deciding (cold start): wait for it - line 1 must be the cloud voice too.
  if (awaitingProbe(opts)) {
    const gen = generation;
    return cloudDecided().then(() => (gen === generation ? speak(text, lang, rate, opts) : undefined));
  }
  const replay = () => speak(text, lang, rate, opts);
  const forBrowser = normalizeForSpeech(text, lang, 'browser');
  if (opts.cloud !== false && cloudReady()) {
    const chunks = splitForSpeech(text);
    return speakCloudChunks(
      chunks.map((c) => normalizeForSpeech(c, lang, 'cloud')),
      lang,
      opts,
      (i) => speakBrowser(normalizeForSpeech(chunks[i], lang, 'browser'), lang, rate),
      replay,
    );
  }
  if (opts.cloud !== false) tally('browser', cloudStatus === 'on' ? 'backoff' : 'no_cloud_voice');
  return enqueue(() => {
    nowLine = replay;
    return speakBrowser(forBrowser, lang, rate);
  });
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
  if (isAudioMuted()) return Promise.resolve();
  if (awaitingProbe(opts)) {
    const gen = generation;
    return cloudDecided().then(() => (gen === generation ? speakLine(line, opts) : undefined));
  }
  const replay = () => speakLine(line, opts);
  const spoken: ScriptLine = {
    roman: normalizeForSpeech(line.roman, 'hi-IN'),
    dev: line.dev ? normalizeForSpeech(line.dev, 'hi-IN', 'browser') : line.dev,
    en: line.en,
  };
  if (opts.cloud !== false && cloudReady()) {
    const source = line.dev || line.roman;
    const chunks = splitForSpeech(source);
    let romanSpoken = false;
    return speakCloudChunks(
      chunks.map((c) => normalizeForSpeech(c, 'hi-IN', 'cloud')),
      'hi-IN',
      opts,
      (i) => {
        // A Hindi browser voice reads the same Devanagari chunk; without one, the romanised line once.
        const hindiVoice = voices.length === 0 || Boolean(findVoice('hi-IN'));
        if (hindiVoice && line.dev) return speakBrowser(normalizeForSpeech(chunks[i], 'hi-IN', 'browser'), 'hi-IN', rate);
        if (romanSpoken) return Promise.resolve();
        romanSpoken = true;
        return speakBrowser(spoken.roman, 'en-IN', rate);
      },
      replay,
    );
  }
  if (opts.cloud !== false) tally('browser', cloudStatus === 'on' ? 'backoff' : 'no_cloud_voice');
  return enqueue(() => {
    nowLine = replay;
    return speakLineBrowser(spoken, rate);
  });
}

export function cancelSpeech(): void {
  if (audioSandboxed()) return; // an evaluation run never touches the live voice
  generation += 1;
  inflight.forEach((c) => c.abort());
  inflight.clear();
  pending.clear();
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
  nowLine = null;
  ducked = false;
  setActive(0);
}

/** Barge-in started: lower the clip that is playing (restored if it was only a blip). */
export function duckSpeech(on: boolean): void {
  ducked = on;
  try {
    if (current) current.audio.volume = on ? DUCK_VOLUME : 1;
  } catch {
    // ignore
  }
}

/** Barge-in confirmed: stop now, remembering the line in case it was a false alarm. */
export function cutSpeechForBargeIn(): void {
  if (audioSandboxed()) return;
  cutLine = nowLine ? { replay: nowLine, at: Date.now() } : null;
  cancelSpeech();
}

/** The "interruption" was nothing (empty transcript or our own echo): say the cut line again, once. */
export function replayCutLine(now = Date.now()): boolean {
  const c = cutLine;
  cutLine = null;
  if (!c || now - c.at > CUT_REPLAY_WINDOW_MS || isSpeaking()) return false;
  void c.replay();
  return true;
}

/** The interruption was real speech: the cut line stays cut. */
export function clearCutLine(): void {
  cutLine = null;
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

// Presenter mute: stop whatever is playing right now.
onMuteChange((muted) => {
  if (muted) cancelSpeech();
});
