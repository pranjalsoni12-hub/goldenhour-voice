/**
 * Real voice-loop latency for the Eval Dashboard (never the evaluator's own run time):
 *  - stt: /api/stt round trip for one VAD segment (Sarvam);
 *  - llm: /api/chat round trip for one AI turn;
 *  - tts: /api/tts round trip for one clip that was not cached (time to the first audio chunk).
 * A ring buffer per stage; P50 / P95 over what this page actually measured.
 */
export type LatencyStage = 'stt' | 'llm' | 'tts';

const MAX = 200;
let samples: Record<LatencyStage, number[]> = { stt: [], llm: [], tts: [] };

export function recordLatency(stage: LatencyStage, ms: number): void {
  if (!Number.isFinite(ms) || ms < 0) return;
  samples = { ...samples, [stage]: [...samples[stage], Math.round(ms)].slice(-MAX) };
}

export function resetLatencyLog(): void {
  samples = { stt: [], llm: [], tts: [] };
}

const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];

export interface StageLatency {
  stage: LatencyStage;
  n: number;
  p50: number | null;
  p95: number | null;
}

export function latencySummary(): StageLatency[] {
  return (['stt', 'llm', 'tts'] as const).map((stage) => {
    const sorted = [...samples[stage]].sort((a, b) => a - b);
    return { stage, n: sorted.length, p50: sorted.length ? pct(sorted, 50) : null, p95: sorted.length ? pct(sorted, 95) : null };
  });
}
