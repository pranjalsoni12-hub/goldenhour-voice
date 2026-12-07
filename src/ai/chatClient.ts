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
import type { VitalsValues } from '../types';

export type AiStatus = 'unknown' | 'on' | 'off';
export type AiRole = 'bystander' | 'emt' | 'er';
export type AbcdeNotes = Partial<Record<'A' | 'B' | 'C' | 'D' | 'E', string>>;

export interface AiRequest {
  utterance: string;
  role: AiRole;
  /** Compact JSON from buildMemoryContext(). */
  memoryContext: string;
  /** Bystander dialect; 'bun' = reply in Bundeli (Devanagari). */
  dialect?: 'hi' | 'bun';
}

export interface AiResult {
  reply: string;
  /** The model judged the caller has finished the current step. */
  advanceStep: boolean;
  /** Intake only: the caller has described the patient enough to begin first-aid steps. */
  startSteps: boolean;
  /** EMT / ER only: measurements the model heard (range-checked and read back by the app). */
  vitals?: VitalsValues;
  /** EMT / ER only: short ABCDE notes per letter. */
  abcde?: AbcdeNotes;
}

export interface AiReplier {
  status(): AiStatus;
  ask(req: AiRequest): Promise<AiResult | null>;
}

export const AI_ENDPOINT = '/api/chat';
const PROBE_TIMEOUT_MS = 1500;
export const ASK_TIMEOUT_MS = 3500;
const MAX_REPLY_CHARS = 240;

/** Keep AI output short and plain: max 2 sentences / 240 chars, no markdown. */
export function sanitizeReply(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const flat = raw.replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  const sentences = flat.match(/[^.!?।]+[.!?।]+|[^.!?।]+$/g) ?? [flat];
  let out = sentences.slice(0, 2).join(' ').replace(/\s+/g, ' ').trim();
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

export class HttpAiClient implements AiReplier {
  private state: AiStatus = 'unknown';
  private probing: Promise<void> | null = null;

  constructor(private endpoint = AI_ENDPOINT) {}

  status(): AiStatus {
    return this.state;
  }

  /** One GET per page load. Anything but JSON `{enabled:true}` -> 'off' for good. */
  probe(): Promise<void> {
    if (!this.probing) {
      this.probing = (async () => {
        const r = await fetchWithTimeout(this.endpoint, { method: 'GET', headers: { accept: 'application/json' } }, PROBE_TIMEOUT_MS);
        if (!r || !r.ok || !isJson(r)) {
          this.state = 'off';
          return;
        }
        try {
          const body = (await r.json()) as { enabled?: unknown };
          this.state = body.enabled === true ? 'on' : 'off';
        } catch {
          this.state = 'off';
        }
      })();
    }
    return this.probing;
  }

  async ask(req: AiRequest): Promise<AiResult | null> {
    if (this.state !== 'on') return null;
    const r = await fetchWithTimeout(
      this.endpoint,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) },
      ASK_TIMEOUT_MS,
    );
    if (!r || !r.ok || !isJson(r)) return null;
    try {
      const body = (await r.json()) as { reply?: unknown; advanceStep?: unknown; startSteps?: unknown; vitals?: unknown; abcde?: unknown };
      const reply = sanitizeReply(body.reply);
      if (!reply) return null;
      const out: AiResult = { reply, advanceStep: body.advanceStep === true, startSteps: body.startSteps === true };
      const vitals = numericVitals(body.vitals);
      const abcde = abcdeNotes(body.abcde);
      if (vitals) out.vitals = vitals;
      if (abcde) out.abcde = abcde;
      return out;
    } catch {
      return null;
    }
  }
}

/** Used in Node/tests and anywhere fetch/window is missing. */
export const disabledAi: AiReplier = {
  status: () => 'off',
  ask: async () => null,
};

/** Browser default: probe once, in the background. */
export function createDefaultAi(): AiReplier {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return disabledAi;
  const client = new HttpAiClient();
  void client.probe();
  return client;
}
