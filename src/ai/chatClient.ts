/**
 * Optional AI phrasing layer (Groq -> Gemini via the Vercel function `api/chat.ts`).
 *
 * The deterministic engine ALWAYS runs first. This client is only asked for a
 * friendlier reply to off-script speech, and only when a one-time probe of
 * `GET /api/chat` returned JSON `{ enabled: true }`. Everywhere else - Docker/nginx
 * (returns `{"enabled":false}`), `vite dev`/`preview` (returns HTML), tests (no window) -
 * the status is 'off' and the engine answers instantly from its own scripts.
 * Never throws, never logs.
 */
import { demoFallbacks } from '../demo/fallbackSwitches';
import { violatesLanguage } from './languageGuard';
import { recordLatency } from '../evals/latencyLog';
import { crispSpoken } from '../logic/crisp';
import type { VitalsValues } from '../types';

export type AiStatus = 'unknown' | 'on' | 'off';
/** What the status pill shows: probing, live, or the offline (scripted) fallback. */
export type AiConnection = 'checking' | 'connected' | 'fallback';
export type AiRole = 'bystander' | 'emt' | 'er' | 'hub';
export type AbcdeNotes = Partial<Record<'A' | 'B' | 'C' | 'D' | 'E', string>>;

export interface AiRequest {
  utterance: string;
  role: AiRole;
  /** Compact JSON from buildMemoryContext(). */
  memoryContext: string;
  /** Bystander dialect; 'bun' = reply in Bundeli (Devanagari). */
  /** 'en' = the bystander asked for English (this call only). */
  dialect?: 'hi' | 'bun' | 'en';
  /** Live snapshot from buildAiContext() (state, telemetry, hospitals, recent turns). */
  context?: Record<string, unknown>;
}

export type BystanderIntent = 'eta' | 'arrival' | 'photo' | 'qa' | 'step_ack' | 'other';
export type EmtIntent = 'vitals_update' | 'eta_qa' | 'clinical_qa' | 'other';
export type ErAiCommand = 'accept' | 'divert' | 'find' | 'hub' | 'qa' | 'none';
export type AiVitalsPatch = Partial<Record<'spo2' | 'hr' | 'sbp' | 'dbp' | 'rr' | 'gcs', number>>;

export interface AiResult {
  reply: string;
  /** The model judged the utterance background speech: say nothing, change nothing. */
  ignore?: boolean;
  /** The model judged the caller has finished the current step. */
  advanceStep: boolean;
  /** Intake only: the caller has described the patient enough to begin first-aid steps. */
  startSteps: boolean;
  /** EMT / ER only: measurements the model heard (range-checked and read back by the app). */
  vitals?: VitalsValues;
  /** EMT / ER only: short ABCDE notes per letter. */
  abcde?: AbcdeNotes;
  /** Bystander: answer to "do you have WhatsApp?" (only while it is awaited). */
  whatsappAnswer?: boolean;
  /** Bystander: answer to "is the patient conscious?" (only while it is awaited). */
  consciousAnswer?: boolean;
  /** Conditions reported this turn (flag ids; checked again by the engines). */
  flags?: string[];
  intent?: BystanderIntent | EmtIntent;
  /** EMT: bounded vitals the crew just reported. */
  vitalsPatch?: AiVitalsPatch;
  /** ER: what the doctor wants (the engine applies its own guards first). */
  command?: ErAiCommand;
  targetHospitalId?: string;
  /** Doctor's Hub: orders, do-not-give warnings and items to repeat (checked against the words said). */
  orders?: string[];
  contraindications?: string[];
  needsRepeat?: string[];
  /** e.g. "groq:openai/gpt-oss-20b" - for the status pill. */
  provider?: string;
}

export interface AiReplier {
  status(): AiStatus;
  ask(req: AiRequest): Promise<AiResult | null>;
  /** Live connection for the status pill (optional for test doubles). */
  connection?(): AiConnection;
  /** "Groq" / "Gemini" after a successful reply, else null. */
  provider?(): string | null;
  /** Why the last ask failed (non-secret), else null. */
  failureReason?(): string | null;
  subscribe?(listener: () => void): () => void;
}

export const AI_ENDPOINT = '/api/chat';
const PROBE_TIMEOUT_MS = 1500;
/** Past this the scripted reply is used (the server's own budget is 3000 ms). */
export const ASK_TIMEOUT_MS = 3300;
const MAX_REPLY_CHARS = 240;
/** The status pill shows "offline fallback" only after this many failed asks IN A ROW. */
export const FAILS_BEFORE_FALLBACK_PILL = 3;

/**
 * Filler a voice agent must never say (the prompts forbid it; this is the deterministic backstop):
 * empty openers ("Got it.", "Noted.", "समझ गई, नोट कर लिया है।") and sign-offs ("Awaiting your
 * next update.", "Let me know if you need anything."). Whole filler sentences are dropped.
 */
const FILLER_SENTENCE = new RegExp(
  [
    String.raw`^(?:okay|ok|sure|alright|got it|noted|understood|roger|copy(?: that)?)[.!,]*$`,
    String.raw`^(?:got it|noted|understood|okay|ok)[,.]?\s*(?:emt|doctor|sir|ma'?am)?[,:.]?\s*(?:i'?m |i am |we'?re )?(?:awaiting|standing by|waiting)\b`,
    String.raw`\b(?:awaiting|waiting for) (?:your|the) next (?:update|input|instruction)s?\b`,
    String.raw`^(?:i'?m |i am )?standing by\b`,
    String.raw`\blet me know if you need anything\b`,
    String.raw`^(?:is there )?anything else\??$`,
    String.raw`^(?:समझ गई|समझ गयी|जी, समझ गई)[,।]?\s*(?:नोट कर लिया है|मैंने नोट कर लिया है)?[।.!]?$`,
    String.raw`^(?:नोट कर लिया है|मैंने नोट कर लिया है|ठीक है, मैंने लिख लिया है|जी, मैंने सुन लिया)[।.!]?$`,
    String.raw`अगले अपडेट का इंतज़ार`,
  ].join('|'),
  'i',
);
/** Leading filler clause in front of a real answer: "Got it, SpO2 90..." -> "SpO2 90...". */
const FILLER_OPENER = /^(?:okay|ok|sure|alright|got it|noted|understood|samajh gayi|समझ गई|नोट कर लिया है)[,.!।:—-]+\s+(?=\S)/i;

/** One sentence: a "." between two digits ("4.2 km") never ends it. */
const SENTENCE_RE = /(?:[^.!?।]|(?<=\d)\.(?=\d))+(?:[.!?।]+|$)/g;
/** Drop filler sentences and empty openers; null when nothing useful is left. */
export function stripFiller(text: string): string | null {
  const sentences = text.match(SENTENCE_RE) ?? [text];
  const kept = sentences.map((x) => x.trim()).filter((x) => x && !FILLER_SENTENCE.test(x));
  let out = kept.join(' ').trim();
  for (let i = 0; i < 2; i++) out = out.replace(FILLER_OPENER, '');
  out = out.replace(/^[a-z]/, (c) => c.toUpperCase());
  return out && /[\p{L}\p{N}]/u.test(out) ? out : null;
}

/** Keep AI output short and plain: max 2 sentences / 240 chars, no markdown, no filler. */
export function sanitizeReply(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // "4. 2 km" (spaced decimal) -> "4.2 km" before sentences are split and re-joined.
  const plain = raw.replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim().replace(/(\d)\.\s+(\d)/g, '$1.$2');
  const flat = plain ? stripFiller(plain) : null;
  if (!flat) return null;
  const sentences = flat.match(SENTENCE_RE) ?? [flat];
  let out = crispSpoken(sentences.slice(0, 2).join(' ')).replace(/\s+/g, ' ').trim();
  if (out.length > MAX_REPLY_CHARS) out = `${out.slice(0, MAX_REPLY_CHARS - 1).trimEnd()}…`;
  return out || null;
}

const VITAL_FIELDS = ['spo2', 'sbp', 'dbp', 'hr', 'rr', 'gcsE', 'gcsV', 'gcsM'] as const;

/** Integer vitals under known keys only (the engines still range-check them). */
export function numericVitals(raw: unknown): VitalsValues | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: VitalsValues = {};
  for (const k of VITAL_FIELDS) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === 'number' && Number.isInteger(v)) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

export function abcdeNotes(raw: unknown): AbcdeNotes | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: AbcdeNotes = {};
  for (const k of ['A', 'B', 'C', 'D', 'E'] as const) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === 'string' && v.trim()) out[k] = v.trim().slice(0, 80);
  }
  return Object.keys(out).length ? out : undefined;
}

async function fetchWithTimeout(url: string, init: RequestInit, ms: number): Promise<Response | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const isJson = (r: Response) => (r.headers.get('content-type') ?? '').includes('application/json');

const pick = <T extends string>(list: readonly T[], v: unknown): T | undefined => (typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : undefined);
const BYSTANDER_INTENTS = ['eta', 'arrival', 'photo', 'qa', 'step_ack', 'other'] as const;
const EMT_INTENTS = ['vitals_update', 'eta_qa', 'clinical_qa', 'other'] as const;
const ER_COMMANDS = ['accept', 'divert', 'find', 'hub', 'qa', 'none'] as const;
const PATCH_KEYS = ['spo2', 'hr', 'sbp', 'dbp', 'rr', 'gcs'] as const;

/** Role fields from a /api/chat body, re-checked on the client (types only; engines check meaning). */
export function roleFieldsFrom(body: Record<string, unknown>): Partial<AiResult> {
  const out: Partial<AiResult> = {};
  if (typeof body.whatsappAnswer === 'boolean') out.whatsappAnswer = body.whatsappAnswer;
  if (typeof body.consciousAnswer === 'boolean') out.consciousAnswer = body.consciousAnswer;
  if (Array.isArray(body.flags)) {
    const flags = body.flags.filter((f): f is string => typeof f === 'string');
    if (flags.length) out.flags = flags;
  }
  const intent = pick(BYSTANDER_INTENTS, body.intent) ?? pick(EMT_INTENTS, body.intent);
  if (intent) out.intent = intent;
  if (body.vitalsPatch && typeof body.vitalsPatch === 'object') {
    const patch: AiVitalsPatch = {};
    for (const k of PATCH_KEYS) {
      const v = (body.vitalsPatch as Record<string, unknown>)[k];
      if (typeof v === 'number' && Number.isInteger(v)) patch[k] = v;
    }
    if (Object.keys(patch).length) out.vitalsPatch = patch;
  }
  const command = pick(ER_COMMANDS, body.command);
  if (command) out.command = command;
  if (typeof body.targetHospitalId === 'string' && body.targetHospitalId) out.targetHospitalId = body.targetHospitalId;
  for (const k of ['orders', 'contraindications', 'needsRepeat'] as const) {
    if (!Array.isArray(body[k])) continue;
    const lines = (body[k] as unknown[]).filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim().slice(0, 120)).slice(0, 8);
    if (lines.length) out[k] = lines;
  }
  if (typeof body.provider === 'string' && body.provider) out.provider = body.provider;
  return out;
}

/** "groq:openai/gpt-oss-20b" -> "Groq"; "gemini:..." -> "Gemini". */
export function providerLabel(provider: string | undefined | null): string | null {
  if (!provider) return null;
  const name = provider.split(':')[0];
  return name === 'groq' ? 'Groq' : name === 'gemini' ? 'Gemini' : name ? name[0].toUpperCase() + name.slice(1) : null;
}

export class HttpAiClient implements AiReplier {
  private state: AiStatus = 'unknown';
  private probing: Promise<void> | null = null;
  /** Pill state: a run of failed asks shows the fallback until the next success. */
  private live: AiConnection = 'checking';
  private failStreak = 0;
  /** Non-secret reason the last ask failed ("groq:...=http_429", "client_timeout"), for diagnostics. */
  private lastFailure: string | null = null;
  private lastProvider: string | null = null;
  private listeners = new Set<() => void>();

  constructor(private endpoint = AI_ENDPOINT) {}

  status(): AiStatus {
    return this.state;
  }

  connection(): AiConnection {
    return this.live;
  }

  provider(): string | null {
    return this.lastProvider;
  }

  failureReason(): string | null {
    return this.lastFailure;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private setLive(next: AiConnection, provider: string | null = this.lastProvider): void {
    if (next === this.live && provider === this.lastProvider) return;
    this.live = next;
    this.lastProvider = provider;
    this.listeners.forEach((l) => l());
  }

  /** One GET per page load. Anything but JSON `{enabled:true}` -> 'off' for good. */
  probe(): Promise<void> {
    if (!this.probing) {
      this.probing = (async () => {
        const r = await fetchWithTimeout(this.endpoint, { method: 'GET', headers: { accept: 'application/json' } }, PROBE_TIMEOUT_MS);
        if (!r || !r.ok || !isJson(r)) {
          this.state = 'off';
          this.setLive('fallback');
          return;
        }
        try {
          const body = (await r.json()) as { enabled?: unknown };
          this.state = body.enabled === true ? 'on' : 'off';
        } catch {
          this.state = 'off';
        }
        this.setLive(this.state === 'on' ? 'connected' : 'fallback');
      })();
    }
    return this.probing;
  }

  async ask(req: AiRequest): Promise<AiResult | null> {
    if (this.state !== 'on') return null;
    // Demo ▾ "Force Cloud AI Down": no request at all - the zero-LLM path and the deterministic
    // engines answer every turn (tier 4).
    if (demoFallbacks().aiDown) {
      this.lastFailure = 'ai_down_simulated';
      this.setLive('fallback');
      return null;
    }
    const t0 = Date.now();
    const r = await fetchWithTimeout(
      this.endpoint,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) },
      ASK_TIMEOUT_MS,
    );
    // One slow or failed turn uses the scripted reply for THAT turn only; the pill flips to
    // "offline fallback" only after several failures in a row (it flapped on single timeouts).
    const failed = (reason: string) => {
      this.failStreak += 1;
      this.lastFailure = reason;
      if (this.failStreak >= FAILS_BEFORE_FALLBACK_PILL) this.setLive('fallback');
      else this.listeners.forEach((l) => l());
      return null;
    };
    if (!r) return failed('client_timeout');
    if (!r.ok || !isJson(r)) {
      let reason = `http_${r.status}`;
      try {
        const b = isJson(r) ? ((await r.json()) as { reason?: unknown }) : null;
        if (typeof b?.reason === 'string') reason = b.reason;
      } catch {
        // keep the status
      }
      return failed(reason);
    }
    try {
      const body = (await r.json()) as Record<string, unknown>;
      recordLatency('llm', Date.now() - t0);
      // Background speech (PA, crowd, side talk): the model chose silence - not a failure.
      if (body.ignore === true) {
        this.failStreak = 0;
        this.setLive('connected', providerLabel(typeof body.provider === 'string' ? body.provider : undefined));
        return { reply: '', ignore: true, advanceStep: false, startSteps: false };
      }
      const reply = sanitizeReply(body.reply);
      if (!reply) return failed('filler_or_empty_reply');
      // Wrong language for this screen's voice (Marathi on the bystander, Hindi on a clinical
      // screen, another script): never shown or spoken - the scripted line is used instead.
      if (violatesLanguage(reply, req.role, { english: req.dialect === 'en' })) return failed('language_guard');
      const out: AiResult = { reply, advanceStep: body.advanceStep === true, startSteps: body.startSteps === true, ...roleFieldsFrom(body) };
      const vitals = numericVitals(body.vitals);
      const abcde = abcdeNotes(body.abcde);
      if (vitals) out.vitals = vitals;
      if (abcde) out.abcde = abcde;
      this.failStreak = 0;
      this.setLive('connected', providerLabel(out.provider));
      return out;
    } catch {
      return failed('bad_json');
    }
  }
}

/** Used in Node/tests and anywhere fetch/window is missing. */
export const disabledAi: AiReplier = {
  status: () => 'off',
  ask: async () => null,
  connection: () => 'fallback',
  provider: () => null,
  subscribe: () => () => undefined,
};

/** Browser default: probe once, in the background. */
export function createDefaultAi(): AiReplier {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return disabledAi;
  const client = new HttpAiClient();
  void client.probe();
  return client;
}
