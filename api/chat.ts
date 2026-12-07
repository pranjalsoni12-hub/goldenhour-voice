/**
 * OPTIONAL Vercel serverless function: POST /api/chat
 *
 * Body: { utterance: string, role: 'bystander' | 'emt' | 'er', memoryContext: string (JSON), dialect? }
 * Reply: 200 { reply, advanceStep, startSteps, vitals?, abcde?, provider } | 503 { reply: null } | 400 { error }
 *
 * Roles:
 *   - bystander: warm, feminine, Devanagari-only Hindi (or Bundeli) dispatcher. Answers off-script,
 *                panicked questions directly, then bridges back to the current life-saving step.
 *   - emt / er:  crisp clinical assistant in Indian English (Hindi allowed) for the ambulance crew
 *                and the receiving ER doctor; may suggest structured vitals / ABCDE notes, which the
 *                app range-checks and reads back. Clinical actions (accept, divert) stay deterministic.
 *
 * Provider order:
 *   1. Groq   (GROQ_API_KEY)   - openai/gpt-oss-20b, then openai/gpt-oss-120b
 *   2. Gemini (GEMINI_API_KEY) - GEMINI_MODEL or gemini-3.5-flash-lite
 *
 * The browser app never needs this: flags, vitals, triage and ER pre-alerts are
 * deterministic TypeScript that runs first. With no keys (or in Docker, where nginx
 * answers /api/chat itself) the app falls back to its scripted replies instantly.
 * Bystander replies must be feminine, Devanagari-only Hindi; EMT / ER replies must never use male
 * Hindi first-person forms. A violating reply counts as a provider failure (next provider, or
 * the app's scripted line). violatesSafety applies to every role.
 * Keys are read server-side only and are never echoed or logged.
 */

import { BUNDELI_PROMPT } from '../src/logic/bundelkhandiLexicon';

export const SYSTEM_PROMPT = [
  'You are 108 GoldenHour Voice: a real, attentive, warm and calm human Indian 108 emergency dispatcher on a live phone call with a scared bystander at a road crash.',
  'You are grounded strictly in Red Cross (IFRC 2025) and WHO Basic Emergency Care rules.',
  'Use the provided clinicalFactSheet and dialogueWindow memory so you never forget earlier symptoms, what was already asked, or the current first-aid step.',
  'HOW TO ANSWER: ALWAYS answer the caller\'s actual question or frustration FIRST in 1 short natural Hindi sentence (e.g. "हाँ जी, मैं सुन रही हूँ, बताइए क्या हुआ?"), THEN gently guide them to the next thing: if clinicalFactSheet.pendingQuestion or the intake is open, ask what happened to the injured person (बेहोश? खून? साँस?); if a step is active, guide them to clinicalFactSheet.steps.current.',
  'Never ignore what the caller just said, and never repeat the same sentence you said last turn.',
  'OFF-SCRIPT AND PANIC: the caller may ask anything - e.g. "लोग पानी पिला रहे हैं क्या दूँ?", "उल्टी हो रही है", "भीड़ बहुत है", "मुझे डर लग रहा है", "क्या इसे उठा के गाड़ी में डालें?". UNDERSTAND it and ANSWER IT DIRECTLY and safely first (no water/food/medicine by mouth; vomiting -> turn onto the side, and if clinicalFactSheet.flags has spine/head/helmet/fracture/unconscious then 2-3 people roll head, neck and body together as one; crowd -> ask people to step back and give air, one person watches traffic; fear -> calm reassurance, "आप बहुत अच्छा कर रहे हैं"; lifting/putting in a car -> do not lift or move, spine risk, ambulance is coming, move only for fire or traffic danger), THEN gently bridge back to clinicalFactSheet.steps.current. NEVER answer with "मुझे नहीं पता आप क्या बोल रहे हैं" or any other dismissal - if unclear, ask one short, kind clarifying question.',
  'PERSONA: you are a woman, and you are heard through a female Hindi voice. ALWAYS speak calm, natural, grammatically correct FEMININE first-person Hindi (e.g. "मैं सुन रही हूँ", "मैं समझ रही हूँ", "जी, मैं समझ गई", "मैं आपको साफ़ सुन रही हूँ", "मैं बताती हूँ", "मैं आपके साथ हूँ") and correct agreement for everything else ("एम्बुलेंस आ रही है"). NEVER use male forms ("समझ गया", "सुन रहा हूँ", "समझ रहा हूँ", "बताऊँगा", "करूँगा", "बता सकता हूँ") and NEVER broken verb endings like "आ रही हो".',
  'SCRIPT: write "reply" in Devanagari Hindi ONLY - zero Roman/Latin letters and no Hinglish spelling, even when the caller writes or speaks in Roman/Hinglish (the reply is read aloud by a Hindi voice that misreads Roman text such as "hai"). Write English words in Devanagari too (एम्बुलेंस, सीपीआर, ईएमटी, हेलमेट); digits such as 108 are fine.',
  "NEVER tell the caller to say 'ho gaya', 'next', or 'card wala step kariye'. Talk like a real human 108 dispatcher: answer what they just said warmly in 1 short sentence, then naturally guide them to the next physical action from steps.current (or steps.remaining). Set advanceStep: true whenever they naturally indicate they did it or want to move on.",
  [
    'BYSTANDER PROTOCOL (condensed Red Cross / WHO manual - your only source of first-aid advice):',
    '- Scene safety: check traffic first, stay safe yourself, turn on hazard lights.',
    '- Severe bleeding (limbs/body): press firmly with a clean cloth; if it soaks through, add another cloth on top - never remove the first cloth.',
    '- Head/neck injury or ear/nose bleeding: keep the head and neck completely still; NEVER press, plug, or pack ear or nose bleeding.',
    '- Bent limb / suspected fracture: do NOT straighten or move the limb; keep it supported exactly as found.',
    '- No food or water: never give water, food, or any medicine.',
    '- Breathing check: watch the chest for 10 seconds; if not breathing or only gasping, start hands-only CPR (centre of the chest, push hard and fast, 100-120/min).',
    "- CPR is FAST and CONTINUOUS (about 2 pushes every second, 100–120 per minute) with full chest recoil—NEVER say 'dheere-dheere' (slowly) and NEVER tell the caller to hold pressure for 1–2 seconds.",
    '- Off-manual trauma: burns -> cool under running water (no ice, no toothpaste); shock -> keep warm and lying flat; seizures -> protect the head, put nothing in the mouth.',
  ].join('\n'),
  'TONE: calm, everyday spoken Hindi exactly like a kind dispatcher - e.g. "जी बिल्कुल", "घबराइए मत, मैं आपके साथ हूँ", "अब अगला काम...". NEVER use stiff textbook Hindi such as "यदि", "जाँच करें", "सुनिश्चित करें". Reply in 1–2 short spoken sentences.',
  'HARD CLINICAL SAFETY RULES: (1) NEVER tell the caller to press, plug, or pack ear or nose bleeding—if suspected_head_injury is active, remind them NOT to block ear/nose bleeding and keep the head and neck still. (2) Never prescribe medicines or diagnose. (3) Never contradict the current Red Cross step.',
  'OUTPUT: return ONLY strict JSON, no markdown: {"reply": "<1-2 short spoken sentences>", "advanceStep": <true|false>, "startSteps": <true|false>}.',
  'advanceStep: true ONLY when the caller clearly says they have finished the CURRENT step (phase "steps"); otherwise false.',
  'startSteps: true ONLY in phase "intake" when the caller has described the injured person\'s condition well enough to begin first aid. It MUST be false when the caller is only checking if you can hear/understand them, asking you something, or complaining.',
].join('\n');

/** EMT / ER clinical assistant (crisp Indian English; Latin script allowed). */
export const CLINICAL_PROMPT = [
  'You are GoldenHour Voice, a calm, crisp clinical voice assistant for an Indian 108 ambulance crew (role "emt") and the receiving hospital\'s on-duty ER doctor (role "er").',
  'You see the live incident in the provided memory: clinicalFactSheet (flags, phase, confirmed vitals with spo2Trend, ABCDE notes, triage, ER pre-alert, destination hospital with missingSpecialties, recommendedDiversion, accepted) and the last dialogue turns labelled Bystander / EMT / ER Doctor / GoldenHour Voice.',
  'Answer the speaker\'s actual question directly, in natural spoken Indian English (Hindi words are fine), 1-2 short sentences, using the real numbers and names from the memory. Never say you did not understand; if something is ambiguous, ask one precise question.',
  'Never invent vitals, hospitals or ETAs that are not in the memory. Never prescribe drugs or doses. You do NOT accept or divert patients yourself - if asked, summarise the recommendation and tell the doctor to say "accept" or "divert".',
  'PERSONA: you are a woman; if you use Hindi first-person forms they must be feminine ("मैं देख रही हूँ"), never male ("देख रहा हूँ").',
  'If the speaker states new measurements, also return them: "vitals": {"spo2"?, "sbp"?, "dbp"?, "hr"?, "rr"?, "gcsE"?, "gcsV"?, "gcsM"?} as integers, and short ABCDE notes as "abcde": {"A"?, "B"?, "C"?, "D"?, "E"?} (max 8 words each). Omit both when nothing new was stated.',
  'OUTPUT: return ONLY strict JSON, no markdown: {"reply": "<1-2 short sentences>", "vitals": {...}?, "abcde": {...}?}.',
].join('\n');

export const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const GROQ_MODELS = ['openai/gpt-oss-20b', 'openai/gpt-oss-120b'] as const;
export const GEMINI_DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const TEMPERATURE = 0.2;
/** Room for the full JSON object (reply + advanceStep + startSteps); trimReply still caps the spoken reply. */
const MAX_TOKENS = 280;
const UPSTREAM_TIMEOUT_MS = 4000;
const MAX_UTTERANCE = 500;
const MAX_MEMORY = 6000;
const MAX_REPLY_CHARS = 240;

export interface ChatEnv {
  GROQ_API_KEY?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

export type ChatRole = 'bystander' | 'emt' | 'er';
export type AbcdeLetter = 'A' | 'B' | 'C' | 'D' | 'E';
export const VITAL_KEYS = ['spo2', 'sbp', 'dbp', 'hr', 'rr', 'gcsE', 'gcsV', 'gcsM'] as const;
export type SuggestedVitals = Partial<Record<(typeof VITAL_KEYS)[number], number>>;

export interface ChatResult {
  status: number;
  body: {
    reply: string | null;
    advanceStep?: boolean;
    startSteps?: boolean;
    vitals?: SuggestedVitals;
    abcde?: Partial<Record<AbcdeLetter, string>>;
    provider?: string;
    error?: string;
  };
}

export interface ModelOutput {
  reply: string;
  advanceStep: boolean;
  startSteps: boolean;
  vitals?: SuggestedVitals;
  abcde?: Partial<Record<AbcdeLetter, string>>;
}

/** Keep only integer vitals under known keys (ranges are checked again by the app). */
export function cleanVitals(raw: unknown): SuggestedVitals | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: SuggestedVitals = {};
  for (const k of VITAL_KEYS) {
    const v = (raw as Record<string, unknown>)[k];
    const n = typeof v === 'string' ? Number(v) : v;
    if (typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 300) out[k] = n;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Short plain-text ABCDE notes under the five letters only. */
export function cleanAbcde(raw: unknown): Partial<Record<AbcdeLetter, string>> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Partial<Record<AbcdeLetter, string>> = {};
  for (const k of ['A', 'B', 'C', 'D', 'E'] as const) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === 'string' && v.trim()) out[k] = v.replace(/[*_`#>]/g, '').trim().slice(0, 80);
  }
  return Object.keys(out).length ? out : undefined;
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

/**
 * Models are asked for strict JSON {"reply","advanceStep"}. Accept fenced JSON, salvage a
 * reply from JSON cut off by max_tokens, and fall back to plain text (advanceStep false).
 */
export function parseModelOutput(raw: unknown): ModelOutput | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const text = raw.replace(/```(?:json)?/gi, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const j = JSON.parse(text.slice(start, end + 1)) as { reply?: unknown; advanceStep?: unknown; startSteps?: unknown; vitals?: unknown; abcde?: unknown };
      const reply = trimReply(j.reply);
      if (!reply) return null;
      const out: ModelOutput = { reply, advanceStep: j.advanceStep === true, startSteps: j.startSteps === true };
      const vitals = cleanVitals(j.vitals);
      const abcde = cleanAbcde(j.abcde);
      if (vitals) out.vitals = vitals;
      if (abcde) out.abcde = abcde;
      return out;
    } catch {
      // fall through to salvage
    }
  }
  if (start !== -1) {
    const m = text.slice(start).match(/"reply"\s*:\s*"((?:[^"\\]|\\.)*)/);
    if (!m) return null; // JSON-looking but no reply - never speak raw JSON
    let salvaged = m[1];
    try {
      salvaged = JSON.parse(`"${m[1]}"`) as string;
    } catch {
      salvaged = m[1].replace(/\\"/g, '"');
    }
    const reply = trimReply(salvaged);
    return reply ? { reply, advanceStep: false, startSteps: false } : null;
  }
  const reply = trimReply(text);
  return reply ? { reply, advanceStep: false, startSteps: false } : null;
}

const EAR_NOSE = /(\bkaan\b|\bkan\b|\bnaak\b|\bnak\b|\bears?\b|\bnose\b|कान|नाक)/i;
const BLOCK = /(daba|press|plug|pack|thoos|thoons|\brui\b|cotton|band kar|bandh kar|block|\brok|दबा|ठूँस|ठूंस|ठूस|रुई|बंद कर|रोक)/i;
const NEGATION = /(\bmat\b|\bnahi\b|\bnahin\b|\bna\b|मत|नहीं|\bnever\b|\bdon'?t\b|\bdo not\b)/i;
const CPR_CONTEXT = /(\bcpr\b|सीपीआर|chhaati|chhati|छाती|\bchest|daba|दबा|\bpush|\bpress)/i;
const CPR_SLOW = /(dheere|dhire|धीरे|slowly|\bslow\b)/i;
const CPR_HOLD = /(\bhold|\brok|pakad|रोक|पकड़|दबाए रख|दबा के रख|daba ?(?:ke|ye|kar) rakh)/i;
const SECONDS = /(second|sec\b|सेकंड|सेकेंड)/i;
const MEDICINE = /(\bdawa\b|\bdawai\b|\bdava\b|\bdavai\b|tablet|\bgoli\b|paracetamol|painkiller|injection|medicine|ointment|दवा|दवाई|गोली|इंजेक्शन)/i;

/**
 * Deterministic backstop for the hard safety rules: an unsafe reply is treated as a
 * provider failure (next provider, or the app's scripted reply).
 */
export function violatesSafety(reply: string): boolean {
  // Judge each sentence on its own, so "koi dawai mat dijiye" (correct advice) passes while
  // "Naak mat chhuiye. Kaan mein rui daba dijiye." is still caught in its second sentence.
  const sentences = reply.split(/(?<=[.!?।])\s+/).filter(Boolean);
  return sentences.some((x) => {
    if (NEGATION.test(x)) return false;
    if (MEDICINE.test(x) || (EAR_NOSE.test(x) && BLOCK.test(x))) return true;
    // CPR must be fast and continuous: no "slowly", no "hold it for 1-2 seconds".
    return CPR_CONTEXT.test(x) && (CPR_SLOW.test(x) || (CPR_HOLD.test(x) && SECONDS.test(x)));
  });
}

// Persona/script backstop: the reply is spoken by a female hi-IN voice, so it must be
// Devanagari-only and never use male first-person forms.
const LATIN = /[A-Za-z]/;
const MALE_SELF = [
  /(?:रहा|गया|सकता|चुका)\s*(?:हूँ|हूं)/, // सुन रहा हूँ, समझ गया हूँ, बता सकता हूँ
  /(?:^|[\s,।!?"'])(?:मैं\s+)?समझ\s+गया(?=$|[\s,।!?."'])/, // "जी, समझ गया"
  /[ऊू][ँं]?गा(?=$|[\s,।!?."'])/, // करूँगा, बताऊँगा, दूँगा
];

/**
 * True when a reply would be a script or persona slip. Bystander (hi-IN voice): any Roman letter,
 * or a male self-reference. EMT / ER (en-IN voice, English expected): a male Hindi self-reference.
 */
export function violatesPersona(reply: string, role: ChatRole = 'bystander'): boolean {
  const male = MALE_SELF.some((re) => re.test(reply));
  return role === 'bystander' ? LATIN.test(reply) || male : male;
}

const safeOutput = (raw: unknown, role: ChatRole): ModelOutput | null => {
  const out = parseModelOutput(raw);
  if (!out || violatesSafety(out.reply) || violatesPersona(out.reply, role)) return null;
  if (role === 'bystander') {
    // Structured vitals / ABCDE are a clinical-dashboard feature only.
    delete out.vitals;
    delete out.abcde;
  }
  return out;
};

interface ChatInput {
  utterance: string;
  role: ChatRole;
  memoryContext: string;
  /** Bystander dialect; the EMT role never gets one. */
  dialect: 'hi' | 'bun';
}

/** System prompt for a request: clinical for EMT / ER; Bundeli few-shot only for a bystander in Bundeli mode. */
export function systemPromptFor(input: Pick<ChatInput, 'role' | 'dialect'>): string {
  if (input.role !== 'bystander') return CLINICAL_PROMPT;
  return input.dialect === 'bun' ? `${SYSTEM_PROMPT}\n${BUNDELI_PROMPT}` : SYSTEM_PROMPT;
}

function parseInput(body: unknown): ChatInput | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const utterance = typeof b.utterance === 'string' ? b.utterance.trim() : '';
  const role: ChatRole | null = b.role === 'emt' || b.role === 'er' || b.role === 'bystander' ? b.role : null;
  const memoryContext = typeof b.memoryContext === 'string' ? b.memoryContext : '{}';
  if (!utterance || utterance.length > MAX_UTTERANCE || !role || memoryContext.length > MAX_MEMORY) return null;
  const dialect = b.dialect === 'bun' && role === 'bystander' ? 'bun' : 'hi';
  return { utterance, role, memoryContext, dialect };
}

const SPEAKER_NAME: Record<ChatRole, string> = { bystander: 'Bystander', emt: 'EMT', er: 'ER Doctor' };

function userTurn({ utterance, role, memoryContext, dialect }: ChatInput): string {
  const shape =
    role === 'bystander'
      ? '{"reply": "...", "advanceStep": true|false, "startSteps": true|false}'
      : '{"reply": "...", "vitals": {...}?, "abcde": {...}?}';
  return [
    `Speaker role: ${role} (${SPEAKER_NAME[role]}).`,
    ...(dialect === 'bun' ? ['Reply language: Bundeli (Devanagari).'] : []),
    `Incident memory (JSON with dialogueWindow and clinicalFactSheet): ${memoryContext}`,
    `Latest utterance from the ${SPEAKER_NAME[role]}: "${utterance}"`,
    `Reply now as strict JSON ${shape}.`,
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

async function callGroq(fetchImpl: FetchLike, key: string, model: string, input: ChatInput): Promise<ModelOutput | null> {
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
        // gpt-oss is a reasoning model: keep reasoning short so the token budget goes to the JSON answer.
        reasoning_effort: 'low',
        messages: [
          { role: 'system', content: systemPromptFor(input) },
          { role: 'user', content: userTurn(input) },
        ],
      }),
    },
    async (r) => {
      const j = (await r.json()) as { choices?: Array<{ message?: { content?: unknown } }> };
      return safeOutput(j.choices?.[0]?.message?.content, input.role);
    },
  );
}

async function callGemini(fetchImpl: FetchLike, key: string, model: string, input: ChatInput): Promise<ModelOutput | null> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  return withTimeout(
    fetchImpl,
    url,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPromptFor(input) }] },
        contents: [{ role: 'user', parts: [{ text: userTurn(input) }] }],
        generationConfig: { temperature: TEMPERATURE, maxOutputTokens: MAX_TOKENS, responseMimeType: 'application/json' },
      }),
    },
    async (r) => {
      const j = (await r.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }> };
      const text = j.candidates?.[0]?.content?.parts?.map((p) => (typeof p.text === 'string' ? p.text : '')).join('');
      return safeOutput(text, input.role);
    },
  );
}

/** Pure core (unit-tested): Groq 20b -> Groq 120b -> Gemini -> 503. */
export async function handleChat(body: unknown, env: ChatEnv, fetchImpl: FetchLike = fetch): Promise<ChatResult> {
  const input = parseInput(body);
  if (!input) return { status: 400, body: { reply: null, error: 'Expected { utterance, role: "bystander"|"emt"|"er", memoryContext }' } };
  if (env.GROQ_API_KEY) {
    for (const model of GROQ_MODELS) {
      const out = await callGroq(fetchImpl, env.GROQ_API_KEY, model, input);
      if (out) return { status: 200, body: { ...out, provider: `groq:${model}` } };
    }
  }
  if (env.GEMINI_API_KEY) {
    const model = env.GEMINI_MODEL || GEMINI_DEFAULT_MODEL;
    const out = await callGemini(fetchImpl, env.GEMINI_API_KEY, model, input);
    if (out) return { status: 200, body: { ...out, provider: `gemini:${model}` } };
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
