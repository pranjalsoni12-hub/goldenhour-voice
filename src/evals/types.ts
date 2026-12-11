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

export const STAGES = ['Bystander', 'Road Noise', 'Dialect', 'Handoff', 'EMT', 'ER', 'Hub', 'Voice', 'Reports', 'Transcript'] as const;
export type Stage = (typeof STAGES)[number];

/** Filter tags shown as chips on the Eval Dashboard. */
export const TAGS = ['Bystander', 'CPR', 'Voice-Only', 'EMT', 'ER', 'Hub', 'Safety', 'Telemetry'] as const;
export type Tag = (typeof TAGS)[number];

/** One deterministic assertion behind a metric score. */
export interface Check {
  ok: boolean;
  label: string;
  /** What should have happened / what did (shown on failing assertion cards). */
  expected?: string;
  actual?: string;
  /** Offending turns (indices into the case trace), highlighted in the turn-by-turn view. */
  turns?: number[];
  /** A failure that means "not finished yet" (no handoff, orders unacknowledged) -> INCOMPLETE. */
  incomplete?: boolean;
}

/** N/A: nothing in the run to judge (never a silent 1.00 PASS). INCOMPLETE: the job is not done yet. */
export type MetricStatus = 'PASS' | 'FAIL' | 'INCOMPLETE' | 'N/A';

export interface MetricResult {
  metric: MetricName;
  /** 0..1 - share of this metric's checks that passed (0 when N/A). */
  score: number;
  threshold: number;
  status: MetricStatus;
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

/** One state change after a turn, shown as a chip ("triage: YELLOW → RED"). */
export interface DiffChip {
  key: string;
  from?: string;
  to: string;
}

/** One conversational turn: what the person said, what the assistant said back, what changed. */
export interface TraceTurn {
  index: number;
  /** ms timestamp (live sessions). */
  at?: number;
  role: 'bystander' | 'emt' | 'er' | 'hub';
  input: string;
  replies: string[];
  diff: DiffChip[];
  /** Live sessions: ms from the turn being logged to the assistant's first line for it. */
  latencyMs?: number;
}

export interface EvalCase {
  id: string;
  stage: Stage;
  tags: Tag[];
  /** Bystander dialect the case ran in. */
  dialect: 'hi' | 'bun';
  name: string;
  input: string;
  expectedOutput: string;
  actualOutput: string;
  actionsFired: string[];
  expectedActions: string[];
  durationMs: number;
  metrics: MetricResult[];
  /** Turn-by-turn conversation (empty for cases that check pure functions). */
  trace: TraceTurn[];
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
