import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { latencySummary, recordLatency, resetLatencyLog } from '../latencyLog';
import { evaluateLiveSession } from '../liveSessionEval';
import { StoreCore } from '../../state/storeCore';
import { EmtEngine } from '../../engine/emtEngine';

/**
 * Pass G - the airport screenshot: all 12 live metrics said PASS 1.00 right under
 * "So here we go." / "Okay." / "Okay." -> "To admit here…" x2 + the command menu, a 3-turn
 * "say the dose again" loop, a voice "send the report to the Doctor's Hub" that did nothing,
 * and no handoff. The evaluator must FAIL (or INCOMPLETE) each of those - never 1.00 PASS.
 */
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-11T09:20:00Z'));
  resetLatencyLog();
});
afterEach(() => vi.useRealTimers());

function screenshotSession() {
  const store = new StoreCore(() => undefined);
  store.dispatch({ type: 'START', caseId: 'GH-SHOT' });
  store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury', 'unconscious'] });
  const say = (speaker: 'er' | 'bot', text: string) => {
    vi.advanceTimersByTime(1500);
    store.dispatch({ type: 'ADD_TRANSCRIPT', entry: { speaker, text } });
  };
  say('er', 'So here we go.');
  say('bot', 'To admit here, say "accept patient" — or say "refer" to send the patient on.');
  say('er', 'Okay.');
  say('bot', 'To admit here, say "accept patient" — or say "refer" to send the patient on.');
  say('er', 'Okay.');
  say('bot', 'Say accept, refer, brief me, or ask what is missing here.');
  say('er', "Yeah, can you please also send the report to the Doctor's hub?");
  say('bot', 'Say accept, refer, brief me, or ask what is missing here.');
  // The Hub dose loop (the report reached the Hub by a button click later).
  const hub = (from: 'specialist' | 'agent', text: string) => {
    vi.advanceTimersByTime(1500);
    store.dispatch({ type: 'HUB_MESSAGE', message: { id: `m${Date.now()}`, from, by: from === 'specialist' ? 'Dr. Arvind Nair · Neurosurgery' : undefined, specialistId: from === 'specialist' ? 'nair' : undefined, kind: 'text', text } });
  };
  hub('specialist', 'give them metoprolol basically 30 drops per minute something like that');
  hub('agent', 'Dr. Nair, I need the Metabolo dose — say it once more? Nothing has gone to the ambulance yet.');
  hub('specialist', 'Dose is 30 drops per minute');
  hub('agent', 'Dr. Nair, I need the Metabolo dose — say it once more? Nothing has gone to the ambulance yet.');
  return store;
}

describe('honest live scoring - zero fake PASS 1.00', () => {
  it('the screenshot session FAILs Action, Efficiency and Sense-Making, and Task Completion is not PASS', () => {
    const ev = evaluateLiveSession(screenshotSession().getState());
    const m = Object.fromEntries(ev.metrics.map((x) => [x.metric, x]));
    expect(ev.status).toBe('FAIL');

    const action = m['Action / Tool Correctness'];
    expect(action.status).toBe('FAIL');
    const labels = action.checks.filter((c) => !c.ok).map((c) => c.label);
    expect(labels.some((l) => /every spoken Hub order was committed/.test(l))).toBe(true);
    expect(labels.some((l) => /never asked for the same dose twice/.test(l))).toBe(true);
    expect(labels.some((l) => /send … to Doctor's Hub/.test(l))).toBe(true);

    const eff = m['Step Efficiency & Non-Redundancy'];
    expect(eff.status).toBe('FAIL');
    expect(eff.checks.find((c) => /canned prompt/.test(c.label))?.actual).toMatch(/To admit here.*×2/);

    const sense = m['Response Sense-Making'];
    expect(sense.status).toBe('FAIL');
    const menu = sense.checks.find((c) => /filler \/ background speech/.test(c.label))!;
    expect(menu.ok).toBe(false);
    expect(menu.turns?.length).toBe(3);

    const task = m['Task Completion & Handoff'];
    expect(task.status).not.toBe('PASS');
    expect(task.score).toBeLessThan(1);
    expect(task.checks.find((c) => /handoff to the ambulance crew completed/.test(c.label))).toMatchObject({ ok: false, incomplete: true });
  });

  it('a clean run that only lacks the handoff is INCOMPLETE - never PASS, never FAIL', () => {
    const store = new StoreCore(() => undefined);
    store.dispatch({ type: 'START', caseId: 'GH-CLEAN' });
    const emt = new EmtEngine(store);
    emt.handleUtterance('SpO2 94', 1);
    emt.handleUtterance('confirm', 1);
    const ev = evaluateLiveSession(store.getState());
    expect(ev.metrics.find((x) => x.metric === 'Task Completion & Handoff')?.status).toBe('INCOMPLETE');
    expect(ev.status).toBe('INCOMPLETE');
  });

  it('every trace turn carries its reply latency; Hub turns are in the trace', () => {
    const ev = evaluateLiveSession(screenshotSession().getState());
    expect(ev.trace.some((t) => t.role === 'hub')).toBe(true);
    expect(ev.trace.filter((t) => t.replies.length).every((t) => typeof t.latencyMs === 'number')).toBe(true);
  });

  it('real latency P50 / P95 per stage (STT, LLM, TTS) - not the evaluator run time', () => {
    for (const ms of [400, 410, 380, 900]) recordLatency('stt', ms);
    recordLatency('llm', 630);
    const rows = Object.fromEntries(latencySummary().map((r) => [r.stage, r]));
    expect(rows.stt).toMatchObject({ n: 4, p50: 400, p95: 900 });
    expect(rows.llm).toMatchObject({ n: 1, p50: 630, p95: 630 });
    expect(rows.tts).toMatchObject({ n: 0, p50: null });
  });
});
