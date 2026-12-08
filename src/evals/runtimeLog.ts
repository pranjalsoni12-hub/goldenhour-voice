/**
 * Runtime truth for the Eval Dashboard: which AI and which voice a session ACTUALLY ran on,
 * with the moments they switched. A scripted offline run on the browser voice must never be
 * mistaken for a live AI run (a live test once scored 12/12 while every reply was scripted).
 *
 * Fed from the browser engines (useEngines): AI connection / provider and the voice heard.
 */
export type RuntimeKind = 'ai' | 'voice';
export interface RuntimeEvent {
  at: number;
  kind: RuntimeKind;
  /** ai: "Groq" | "Gemini" | "AI connected" | "Offline fallback" | "Checking"; voice: "Sarvam" | "ElevenLabs" | "Browser TTS". */
  value: string;
}

export interface RuntimeSummary {
  /** Headline: "Groq", "Gemini", "Groq + Gemini", or "Offline fallback". */
  ai: string;
  /** Every voice heard in the window, in order ("Sarvam", "Browser TTS"). */
  voices: string[];
  /** Live AI = an AI provider was connected at some point in the window. */
  liveAi: boolean;
  /** Changes inside the window (e.g. Sarvam -> Browser TTS at 12:01:10). */
  switches: RuntimeEvent[];
}

const MAX_EVENTS = 200;
let events: RuntimeEvent[] = [];

export function recordRuntime(kind: RuntimeKind, value: string, at = Date.now()): void {
  const last = [...events].reverse().find((e) => e.kind === kind);
  if (last?.value === value) return;
  events = [...events, { at, kind, value }].slice(-MAX_EVENTS);
}

export function resetRuntimeLog(): void {
  events = [];
}

export const runtimeEvents = (): readonly RuntimeEvent[] => events;

const AI_PROVIDERS = new Set(['Groq', 'Gemini', 'AI connected']);

/**
 * What ran between `from` and `to`: the state in force at `from` plus every change after it.
 * With no record at all the session is reported as offline on the browser voice (the honest
 * default for Docker, preview and tests).
 */
export function runtimeSummary(from = 0, to = Infinity, log: readonly RuntimeEvent[] = events): RuntimeSummary {
  const windowed = (kind: RuntimeKind) => {
    const before = [...log].reverse().find((e) => e.kind === kind && e.at <= from);
    const inside = log.filter((e) => e.kind === kind && e.at > from && e.at <= to);
    return { all: [...(before ? [before] : []), ...inside], inside };
  };
  const ai = windowed('ai');
  const voice = windowed('voice');
  const providers = [...new Set(ai.all.map((e) => e.value).filter((v) => AI_PROVIDERS.has(v)))];
  const named = providers.filter((p) => p !== 'AI connected');
  const voices = [...new Set(voice.all.map((e) => e.value))];
  return {
    ai: providers.length ? (named.length ? named.join(' + ') : 'AI connected') : 'Offline fallback',
    voices: voices.length ? voices : ['Browser TTS'],
    liveAi: providers.length > 0,
    switches: [...ai.inside, ...voice.inside].sort((a, b) => a.at - b.at),
  };
}

/** "Live AI · Groq · Sarvam → Browser TTS" / "Offline Fallback · Browser TTS". */
export function runtimeLabel(r: RuntimeSummary): string {
  return `${r.liveAi ? `Live AI · ${r.ai}` : 'Offline Fallback'} · ${r.voices.join(' → ')}`;
}
