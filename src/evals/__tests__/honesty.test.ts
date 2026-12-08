import { describe, expect, it } from 'vitest';
import { createInitialState, reducer } from '../../state/reducer';
import type { SharedAction, SharedActionBody } from '../../state/actions';
import type { Speaker } from '../../types';
import { evaluateLiveSession } from '../liveSessionEval';
import { recordRuntime, resetRuntimeLog, runtimeLabel, runtimeSummary } from '../runtimeLog';
import { liveTrace } from '../trace';

const T = 1_800_000_000_000;
let seq = 0;
const session = (lines: Array<[number, Speaker, string]>) =>
  [[0, { type: 'START', caseId: 'GH-HONEST' }] as [number, SharedActionBody], ...lines.map(([dt, speaker, text]) => [dt, { type: 'ADD_TRANSCRIPT', entry: { speaker, text } }] as [number, SharedActionBody])].reduce(
    (s, [dt, a]) => reducer(s, { ...a, id: `h${seq++}`, at: T + dt } as SharedAction),
    createInitialState(),
  );
const metric = (r: ReturnType<typeof evaluateLiveSession>, name: string) => r.metrics.find((m) => m.metric === name)!;

describe('honest live scoring', () => {
  it('a real answer that repeats the question is not an echo; the assistant heard back is', () => {
    const ok = evaluateLiveSession(session([[1000, 'bot', 'क्या खून बह रहा है?'], [2500, 'bystander', 'हाँ खून बह रहा है']]), { now: T + 9000 });
    expect(metric(ok, 'Transcript Fidelity & ASR Resilience').status).toBe('PASS');
    const echo = evaluateLiveSession(session([[1000, 'bot', 'Nazar rakhiye, hilaaiye mat, ambulance aa rahi hai.'], [4000, 'bystander', 'nazar rakhiye hilaaiye mat ambulance aa rahi']]), { now: T + 9000 });
    const fid = metric(echo, 'Transcript Fidelity & ASR Resilience');
    expect(fid.status).toBe('FAIL');
    expect(fid.checks.find((c) => !c.ok)?.turns).toEqual([0]);
    // The same words 30 s later are the caller repeating it, not an echo.
    const later = evaluateLiveSession(session([[1000, 'bot', 'Nazar rakhiye, hilaaiye mat, ambulance aa rahi hai.'], [40_000, 'bystander', 'nazar rakhiye hilaaiye mat ambulance aa rahi']]), { now: T + 60_000 });
    expect(metric(later, 'Transcript Fidelity & ASR Resilience').status).toBe('PASS');
  });

  it('a question answered with filler fails sense-making; answered properly passes', () => {
    const filler = evaluateLiveSession(session([[1000, 'bystander', 'कितनी देर में आ रही है'], [1200, 'bot', 'Samajh gayi, note kar liya hai. Nazar rakhiye, ambulance aa rahi hai.']]));
    const r = metric(filler, 'Response Sense-Making');
    expect(r.status).toBe('FAIL');
    expect(r.checks.find((c) => !c.ok)?.turns).toEqual([0]);
    const answered = evaluateLiveSession(session([[1000, 'bystander', 'कितनी देर में आ रही है'], [1200, 'bot', 'Ambulance lagbhag 4 minute mein pahunch jaayegi.']]));
    expect(metric(answered, 'Response Sense-Making').status).toBe('PASS');
  });

  it('nothing to judge is N/A, never a 1.00 PASS', () => {
    const r = evaluateLiveSession(session([[1000, 'bystander', 'hello'], [1200, 'bot', 'Haan, main sun rahi hoon.']]));
    expect(metric(r, 'Argument / Vitals Accuracy')).toMatchObject({ status: 'N/A', score: 0 });
  });

  it('the trace pairs each user turn with the assistant lines after it', () => {
    const t = liveTrace(session([[1000, 'emt', 'Spo 290'], [1400, 'bot', "Didn't catch a number."], [5000, 'emt', 'confirm']]));
    expect(t.map((x) => [x.role, x.input, x.replies])).toEqual([
      ['emt', 'Spo 290', ["Didn't catch a number."]],
      ['emt', 'confirm', []],
    ]);
  });
});

describe('runtime truth header', () => {
  it('records which AI and voice actually ran, with switches', () => {
    resetRuntimeLog();
    recordRuntime('ai', 'Checking', 100);
    recordRuntime('ai', 'Offline fallback', 200);
    recordRuntime('voice', 'Sarvam', 300);
    recordRuntime('voice', 'Browser TTS', 5000);
    const r = runtimeSummary(250);
    expect(r).toMatchObject({ ai: 'Offline fallback', liveAi: false, voices: ['Sarvam', 'Browser TTS'] });
    expect(runtimeLabel(r)).toBe('Offline Fallback · Sarvam → Browser TTS');
    recordRuntime('ai', 'Groq', 6000);
    expect(runtimeLabel(runtimeSummary(250))).toBe('Live AI · Groq · Sarvam → Browser TTS');
    resetRuntimeLog();
    expect(runtimeLabel(runtimeSummary())).toBe('Offline Fallback · Browser TTS');
  });
});
