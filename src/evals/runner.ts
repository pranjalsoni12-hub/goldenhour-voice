import { withAudioSandbox } from '../voice/audioSandbox';
import { evidenceFrom, type World } from './harness';
import { aggregate, METRIC_EVALUATORS, scoreMetric } from './metrics';
import { SCENARIOS, type Scenario } from './scenarios';
import type { EvalCase, MetricResult, Stage, SuiteResult, Tag } from './types';

/**
 * Zero-key evaluation runner. Every golden case runs in-process against the real engines,
 * inside an audio sandbox (no sound, no microphone, live session untouched) and an ephemeral
 * store, so the same suite gives the same result in Node, in the CLI and in a browser tab.
 */
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const round = (n: number) => Math.round(n * 100) / 100;

/** Nearest-rank percentile. */
export function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

const tagsOf = (sc: Scenario): Tag[] => [...sc.tags];

export async function runScenario(sc: Scenario): Promise<EvalCase> {
  const t0 = now();
  let world: World | null = null;
  try {
    const run = await sc.run();
    world = run.world;
    const evidence = evidenceFrom(world, run.outcome, run.dialect ?? 'hi');
    const metrics = sc.metrics.map((m) => METRIC_EVALUATORS[m](evidence));
    return {
      id: sc.id,
      stage: sc.stage,
      tags: tagsOf(sc),
      dialect: run.dialect ?? 'hi',
      name: sc.name,
      input: sc.input,
      expectedOutput: sc.expectedOutput,
      actualOutput: run.outcome.actualOutput,
      actionsFired: evidence.actionsFired,
      expectedActions: evidence.expectedActions,
      durationMs: round(now() - t0),
      metrics,
      trace: world ? world.trace() : (run.outcome.trace ?? []),
      // Golden cases are strict: every metric they claim must PASS (N/A there is a broken case).
      passed: metrics.every((m) => m.status === 'PASS'),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const metrics: MetricResult[] = sc.metrics.map((m) => ({ ...scoreMetric(m, [{ ok: false, label: `scenario threw: ${msg}` }]) }));
    return {
      id: sc.id,
      stage: sc.stage,
      tags: tagsOf(sc),
      dialect: 'hi',
      name: sc.name,
      input: sc.input,
      expectedOutput: sc.expectedOutput,
      actualOutput: `Error: ${msg}`,
      actionsFired: [],
      expectedActions: [],
      durationMs: round(now() - t0),
      metrics,
      trace: [],
      passed: false,
    };
  } finally {
    world?.dispose();
  }
}

export function summarise(cases: EvalCase[], totalDurationMs: number): SuiteResult {
  const all = cases.flatMap((c) => c.metrics);
  const durations = cases.map((c) => c.durationMs);
  return {
    cases,
    aggregateMetrics: aggregate(all),
    totalCases: cases.length,
    passedCases: cases.filter((c) => c.passed).length,
    failedCases: cases.filter((c) => !c.passed).length,
    totalMetricChecks: all.length,
    passedMetricChecks: all.filter((m) => m.status === 'PASS').length,
    p50Ms: round(percentile(durations, 50)),
    p95Ms: round(percentile(durations, 95)),
    totalDurationMs: round(totalDurationMs),
  };
}

/** Run the golden suite (optionally one stage, or only some case ids). */
export async function runEvalSuite(opts: { stage?: Stage | 'All'; ids?: readonly string[] } = {}): Promise<SuiteResult> {
  return withAudioSandbox(async () => {
    const t0 = now();
    const cases: EvalCase[] = [];
    const byStage = !opts.stage || opts.stage === 'All' ? SCENARIOS : SCENARIOS.filter((s) => s.stage === opts.stage);
    const list = opts.ids ? byStage.filter((s) => opts.ids!.includes(s.id)) : byStage;
    for (const sc of list) cases.push(await runScenario(sc));
    const total = now() - t0;
    await new Promise((r) => setTimeout(r, 0)); // disposed worlds settle while still sandboxed
    return summarise(cases, total);
  });
}
