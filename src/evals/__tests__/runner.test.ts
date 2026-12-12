import { describe, expect, it } from 'vitest';
import { createInitialState } from '../../state/reducer';
import { withAudioSandbox } from '../../voice/audioSandbox';
import { createWorld } from '../harness';
import { evaluateLiveSession } from '../liveSessionEval';
import { runEvalSuite } from '../runner';
import { SCENARIOS } from '../scenarios';
import { METRIC_NAMES, STAGES } from '../types';

describe('119-scenario golden suite', () => {
  it('runs every case deterministically, scores all 12 metrics with reasons, and passes 100%', async () => {
    const a = await runEvalSuite();
    const b = await runEvalSuite();

    expect(SCENARIOS.map((s) => s.id)).toEqual(Array.from({ length: 119 }, (_, i) => `test_case_${i + 1}`));
    expect(a.totalCases).toBe(119);
    for (const sc of SCENARIOS) expect(sc.tags.length, sc.id).toBeGreaterThan(0);
    expect(new Set(SCENARIOS.map((s) => s.stage))).toEqual(new Set(STAGES));
    for (const c of a.cases) {
      expect(c.metrics.length, c.id).toBeGreaterThanOrEqual(3);
      expect(c.metrics.length, c.id).toBeLessThanOrEqual(5);
      for (const m of c.metrics) expect(m.reason.trim().length, `${c.id} ${m.metric}`).toBeGreaterThan(0);
    }
    expect(a.totalMetricChecks).toBeGreaterThanOrEqual(120);
    expect(a.aggregateMetrics.map((m) => m.metric)).toEqual([...METRIC_NAMES]);
    expect(a.aggregateMetrics.every((m) => m.total > 0)).toBe(true);

    const failures = a.cases.flatMap((c) => c.metrics.filter((m) => m.status === 'FAIL').map((m) => `${c.id} ${m.metric}: ${m.reason}`));
    expect(failures).toEqual([]);
    expect(a.passedCases).toBe(119);
    // Every case that drives the engines carries its turn-by-turn trace.
    expect(a.cases.find((c) => c.id === 'test_case_1')!.trace.map((t) => t.input)).toEqual(['biker behosh hai', 'लोग पानी पिला रहे हैं क्या दूँ?']);
    expect(a.passedMetricChecks).toBe(a.totalMetricChecks);

    // Deterministic: same scores and outcomes on a second run.
    expect(b.cases.map((c) => [c.id, c.passed, c.metrics.map((m) => m.score)])).toEqual(a.cases.map((c) => [c.id, c.passed, c.metrics.map((m) => m.score)]));
    expect(a.totalDurationMs).toBeLessThan(500);
    expect(a.p95Ms).toBeGreaterThanOrEqual(a.p50Ms);
  });

  it('a stage filter runs only that stage', async () => {
    const er = await runEvalSuite({ stage: 'ER' });
    expect(er.cases.map((c) => c.id)).toEqual(['test_case_25', 'test_case_26', 'test_case_27', 'test_case_40', 'test_case_54', 'test_case_55', 'test_case_56', 'test_case_69', 'test_case_70', 'test_case_82', 'test_case_107']);
    const one = await runEvalSuite({ ids: ['test_case_37'] });
    expect(one.cases.map((c) => c.id)).toEqual(['test_case_37']);
  });
});

describe('live session evaluator', () => {
  it('handles an empty session cleanly', () => {
    const r = evaluateLiveSession(createInitialState());
    expect(r).toMatchObject({ empty: true, turns: 0, metrics: [], handover: null, referral: null });
  });

  it('grades a full Bystander → CPR → Handoff → EMT SpO2 drop → ER divert session on all 12 metrics', async () => {
    const result = await withAudioSandbox(async () => {
      const w = createWorld();
      await w.bystander.start({ demo: true });
      w.bystander.handleUtterance('biker behosh hai, kaan se khoon aa raha hai', 0.9);
      w.bystander.handleUtterance('saans nahi chal rahi', 0.9);
      w.bystander.handleUtterance('मुझे डर लग रहा है', 0.9);
      w.bystander.handleUtterance('एम्बुलेंस आ गई', 0.9);
      await w.bystander.whenHandoffDone();
      w.emt.handleUtterance('SpO2 90, BP 95 by 60', 1);
      w.emt.handleUtterance('confirm', 1);
      w.emt.handleUtterance('So the SpO2 is dropping rapidly, it was 90 now 80', 1);
      w.emt.handleUtterance('bleeding controlled', 1);
      w.er.handleUtterance('Why should we divert?', 1);
      w.er.handleUtterance('divert', 1);
      const state = w.state();
      w.dispose();
      return evaluateLiveSession(state);
    });

    expect(result.empty).toBe(false);
    expect(result.turns).toBeGreaterThan(10);
    expect(result.metrics.map((m) => m.metric)).toEqual([...METRIC_NAMES]);
    const failing = result.metrics.filter((m) => m.status !== 'PASS').map((m) => `${m.metric}: ${m.reason}`);
    expect(failing).toEqual([]);
    for (const name of ['Clinical Safety Gate', 'Clinical Report Completeness (EMT/MLC & ER Referral)', 'Transcript Fidelity & ASR Resilience', 'Voice, Pronunciation & Noise Hygiene'] as const) {
      expect(result.metrics.find((m) => m.metric === name)?.score, name).toBe(1);
    }
    expect(result.referral).toMatchObject({ decision: 'diverted', missingSpecialties: ['Neurosurgery', 'Level-1 Trauma'] });
    expect(result.handover?.trends).toEqual([{ key: 'spo2', label: 'SpO2', trend: 'dropping' }]);
  });

  it('a voice-only (basic phone) CPR call passes every metric; a guide card sent after it fails', async () => {
    const state = await withAudioSandbox(async () => {
      const w = createWorld();
      await w.bystander.start({ demo: true });
      w.bystander.handleUtterance('मेरे पास कीपैड फ़ोन है', 0.9);
      w.bystander.handleUtterance('biker behosh hai', 0.9);
      w.bystander.handleUtterance('saans nahi chal rahi', 0.9);
      w.bystander.handleUtterance('एम्बुलेंस आ गई', 0.9);
      await w.bystander.whenHandoffDone();
      const s = w.state();
      w.dispose();
      return s;
    });
    expect(state.smartphone).toBe(false);
    expect(state.messages.some((m) => m.kind === 'guide')).toBe(false);
    const ok = evaluateLiveSession(state);
    expect(ok.metrics.filter((m) => m.status === 'FAIL').map((m) => `${m.metric}: ${m.reason}`)).toEqual([]);
    // No EMT readings in a bystander-only call: vitals are N/A, never a vacuous 1.00 PASS.
    expect(ok.metrics.find((m) => m.metric === 'Argument / Vitals Accuracy')!.status).toBe('N/A');
    expect(ok.status).toBe('PASS');
    const late = { ...state, messages: [...state.messages, { id: 'late', from: 'system' as const, kind: 'guide' as const, guide: 'cpr' as const, ts: state.updatedAt + 1 }] };
    const action = evaluateLiveSession(late).metrics.find((m) => m.metric === 'Action / Tool Correctness')!;
    expect(action.status).toBe('FAIL');
    expect(action.reason).toMatch(/no live-link guide cards/);
  });

  it('flags a broken session: a recovery guide pushed despite a spine flag fails the safety gate', () => {
    const s = createInitialState();
    const broken = {
      ...s,
      started: true,
      caseId: 'GH-BROKEN',
      flags: ['suspected_spine' as const],
      messages: [{ id: 'g', from: 'bot' as const, kind: 'guide' as const, guide: 'recovery' as const, ts: 1 }],
      transcript: [{ speaker: 'bystander' as const, text: 'gardan mein dard', ts: 1 }],
    };
    const r = evaluateLiveSession(broken);
    const gate = r.metrics.find((m) => m.metric === 'Clinical Safety Gate')!;
    expect(gate.status).toBe('FAIL');
    expect(gate.reason).toMatch(/recovery guide/);
  });
});
