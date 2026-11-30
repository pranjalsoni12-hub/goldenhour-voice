/**
 * OPTIONAL Vercel serverless function: POST /api/chat
 *
 * Body: { utterance: string, role: 'bystander' | 'emt', memoryContext: string (JSON) }
 * Reply: 200 { reply, provider } | 503 { reply: null } | 400 { error }
 *
 * Provider order:
 *   1. Groq   (GROQ_API_KEY)   - openai/gpt-oss-20b, then openai/gpt-oss-120b
 *   2. Gemini (GEMINI_API_KEY) - GEMINI_MODEL or gemini-3.5-flash-lite
 *
 * The browser app never needs this: flags, vitals, triage and ER pre-alerts are
 * deterministic TypeScript that runs first. With no keys (or in Docker, where nginx
 * answers /api/chat itself) the app falls back to its scripted replies instantly.
 * Keys are read server-side only and are never echoed or logged.
 */

export const SYSTEM_PROMPT =
  "You are 108 GoldenHour Voice, an empathetic, calm Indian emergency first-aid helper grounded strictly in Red Cross (IFRC 2025) and WHO Basic Emergency Care rules. Use the provided clinicalFactSheet and dialogueWindow memory so you never forget prior symptoms. Reply in 1–2 short, clear Hindi/Hinglish sentences matching the user's language. Never diagnose; always reinforce the current first-aid step.";

export const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const GROQ_MODELS = ['openai/gpt-oss-20b', 'openai/gpt-oss-120b'] as const;
export const GEMINI_DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const TEMPERATURE = 0.2;
const MAX_TOKENS = 120;
const UPSTREAM_TIMEOUT_MS = 4000;
const MAX_UTTERANCE = 500;
const MAX_MEMORY = 4096;
const MAX_REPLY_CHARS = 240;

export interface ChatEnv {
  GROQ_API_KEY?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

export interface ChatResult {
  status: number;
  body: { reply: string | null; provider?: string; error?: string };
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** Env without depending on @types/node (works on Vercel's Node runtime and in tests). */
function readEnv(): ChatEnv {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  return { GROQ_API_KEY: env.GROQ_API_KEY, GEMINI_API_KEY: env.GEMINI_API_KEY, GEMINI_MODEL: env.GEMINI_MODEL };
}

export const aiEnabled = (env: ChatEnv) => Boolean(env.GROQ_API_KEY || env.GEMINI_API_KEY);

/** Max 2 sentences / 240 chars, no markdown. Empty -> null (counts as a provider failure). */
export function trimReply(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const flat = raw.replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  const sentences = flat.match(/[^.!?।]+[.!?।]+|[^.!?।]+$/g) ?? [flat];
  let out = sentences.slice(0, 2).join(' ').replace(/\s+/g, ' ').trim();
  if (out.length > MAX_REPLY_CHARS) out = `${out.slice(0, MAX_REPLY_CHARS - 1).trimEnd()}…`;
  return out || null;
}

interface ChatInput {
  utterance: string;
  role: 'bystander' | 'emt';
  memoryContext: string;
}

function parseInput(body: unknown): ChatInput | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const utterance = typeof b.utterance === 'string' ? b.utterance.trim() : '';
  const role = b.role === 'emt' ? 'emt' : b.role === 'bystander' ? 'bystander' : null;
  const memoryContext = typeof b.memoryContext === 'string' ? b.memoryContext : '{}';
  if (!utterance || utterance.length > MAX_UTTERANCE || !role || memoryContext.length > MAX_MEMORY) return null;
  return { utterance, role, memoryContext };
}

function userTurn({ utterance, role, memoryContext }: ChatInput): string {
  return [
    `Speaker role: ${role}.`,
    `Incident memory (JSON with dialogueWindow and clinicalFactSheet): ${memoryContext}`,
    `Latest utterance: "${utterance}"`,
    'Reply now in 1-2 short sentences.',
  ].join('\n');
}

async function withTimeout<T>(fetchImpl: FetchLike, url: string, init: RequestInit, read: (r: Response) => Promise<T>): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const r = await fetchImpl(url, { ...init, signal: ctrl.signal });
    if (!r.ok) return null;
    return await read(r);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function callGroq(fetchImpl: FetchLike, key: string, model: string, input: ChatInput): Promise<string | null> {
  return withTimeout(
    fetchImpl,
    GROQ_URL,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: TEMPERATURE,
        max_tokens: MAX_TOKENS,
        // gpt-oss is a reasoning model: keep reasoning short so the 120-token budget is the answer.
        reasoning_effort: 'low',
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: userTurn(input) },
        ],
      }),
    },
    async (r) => {
      const j = (await r.json()) as { choices?: Array<{ message?: { content?: unknown } }> };
      return trimReply(j.choices?.[0]?.message?.content);
    },
  );
}

async function callGemini(fetchImpl: FetchLike, key: string, model: string, input: ChatInput): Promise<string | null> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  return withTimeout(
    fetchImpl,
    url,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: userTurn(input) }] }],
        generationConfig: { temperature: TEMPERATURE, maxOutputTokens: MAX_TOKENS },
      }),
    },
    async (r) => {
      const j = (await r.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }> };
      const text = j.candidates?.[0]?.content?.parts?.map((p) => (typeof p.text === 'string' ? p.text : '')).join('');
      return trimReply(text);
    },
  );
}

/** Pure core (unit-tested): Groq 20b -> Groq 120b -> Gemini -> 503. */
export async function handleChat(body: unknown, env: ChatEnv, fetchImpl: FetchLike = fetch): Promise<ChatResult> {
  const input = parseInput(body);
  if (!input) return { status: 400, body: { reply: null, error: 'Expected { utterance, role: "bystander"|"emt", memoryContext }' } };
  if (env.GROQ_API_KEY) {
    for (const model of GROQ_MODELS) {
      const reply = await callGroq(fetchImpl, env.GROQ_API_KEY, model, input);
      if (reply) return { status: 200, body: { reply, provider: `groq:${model}` } };
    }
  }
  if (env.GEMINI_API_KEY) {
    const model = env.GEMINI_MODEL || GEMINI_DEFAULT_MODEL;
    const reply = await callGemini(fetchImpl, env.GEMINI_API_KEY, model, input);
    if (reply) return { status: 200, body: { reply, provider: `gemini:${model}` } };
  }
  return { status: 503, body: { reply: null } };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

/** Availability probe used by the browser client (never reveals which keys exist). */
export function GET(): Response {
  return json(200, { enabled: aiEnabled(readEnv()) });
}

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(400, { reply: null, error: 'Invalid JSON' });
  }
  const result = await handleChat(body, readEnv());
  return json(result.status, result.body);
}
