import type { SandboxSpeech } from '../voice/audioSandbox';

/** The 12 scored metrics, in report order. */
export const METRIC_NAMES = [
  'Faithfulness & Grounding',
  'Clinical Safety Gate',
  'Completeness & Omission',
  'Response Sense-Making',
  'Dialect & Intent Detection',
  'Action / Tool Correctness',
  'Argument / Vitals Accuracy',
  'Task Completion & Handoff',
  'Step Efficiency & Non-Redundancy',
  'Voice, Pronunciation & Noise Hygiene',
  'Clinical Report Completeness (EMT/MLC & ER Referral)',
  'Transcript Fidelity & ASR Resilience',
] as const;
export type MetricName = (typeof METRIC_NAMES)[number];

export const STAGES = ['Bystander', 'Road Noise', 'Dialect', 'Handoff', 'EMT', 'ER', 'Voice', 'Reports', 'Transcript'] as const;
export type Stage = (typeof STAGES)[number];

/** One deterministic assertion behind a metric score. */
export interface Check {
  ok: boolean;
  label: string;
}

export interface MetricResult {
  metric: MetricName;
  /** 0..1 - share of this metric's checks that passed. */
  score: number;
  threshold: number;
  status: 'PASS' | 'FAIL';
  /** Why the case earned this score (the checks behind it). */
  reason: string;
  checks: Check[];
}

/** An assistant reply produced during a run (for the automatic safety / persona / sense checks). */
export interface Reply {
  role: 'bystander' | 'emt';
  /** On-screen text. */
  text: string;
  /** Text handed to the voice (Devanagari / Bundeli for script lines). */
  spoken: string;
}

/** Everything a metric evaluator looks at. */
export interface Evidence {
  replies: Reply[];
  speech: SandboxSpeech[];
  actionsFired: string[];
  expectedActions: string[];
  /** Actions that must NOT fire (false triggers). */
  forbiddenActions: string[];
  /** Hosted guide media configured (only then may a reply mention a video). */
  guideMediaBaseUrl?: string;
  checks: Partial<Record<MetricName, Check[]>>;
}

export interface EvalCase {
  id: string;
  stage: Stage;
  name: string;
  input: string;
  expectedOutput: string;
  actualOutput: string;
  actionsFired: string[];
  expectedActions: string[];
  durationMs: number;
  metrics: MetricResult[];
  passed: boolean;
}

export interface AggregateMetric {
  metric: MetricName;
  threshold: number;
  averageScore: number;
  passRate: number;
  passed: number;
  total: number;
}

export interface SuiteResult {
  cases: EvalCase[];
  aggregateMetrics: AggregateMetric[];
  totalCases: number;
  passedCases: number;
  failedCases: number;
  totalMetricChecks: number;
  passedMetricChecks: number;
  p50Ms: number;
  p95Ms: number;
  totalDurationMs: number;
}
