import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiReplier, AiRequest, AiResult } from '../../ai/chatClient';
import { hospitalOptions } from '../../logic/erBrief';
import { StoreCore } from '../../state/storeCore';
import type { Flag } from '../../types';
import { EmtEngine } from '../emtEngine';
import { ErEngine } from '../erEngine';

const T0 = new Date('2026-12-08T10:00:00Z').getTime();
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

const r = (reply: string, extra: Partial<AiResult> = {}): AiResult => ({ reply, advanceStep: false, startSteps: false, ...extra });
type Answer = AiResult | null | ((req: AiRequest) => AiResult | null | Promise<AiResult | null>);
function fakeAi(...answers: Answer[]) {
  const calls: AiRequest[] = [];
  const ai: AiReplier = {
    status: () => 'on',
    ask: async (req) => {
      calls.push(req);
      const a = answers.length > 1 ? answers.shift()! : answers[0];
      return typeof a === 'function' ? a(req) : (a ?? null);
    },
  };
  return { ai, calls };
}
/** Live case, 108 unit on its way; ER screen shown (its briefings are spoken). */
function setup(opts: { emtAi?: AiReplier; erAi?: AiReplier; flags?: Flag[] } = {}) {
  const store = new StoreCore(() => undefined, 'ai-dash', { ephemeral: true });
  store.setLocal({ online: true, simulateOffline: false, view: 'er' });
  const emt = new EmtEngine(store, opts.emtAi ? { ai: opts.emtAi } : {});
  const er = new ErEngine(store, opts.erAi ? { ai: opts.erAi } : {});
  store.dispatch({ type: 'START', caseId: 'GH-AI-DASH' });
  store.dispatch({ type: 'DISPATCH_AMBULANCE' });
  store.dispatch({ type: 'ADD_FLAGS', flags: opts.flags ?? ['suspected_head_injury', 'unconscious'] });
  const bot = () => store.getState().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);
  const lastBot = () => bot()[bot().length - 1];
  return { store, emt, er, bot, lastBot };
}
const flush = () => vi.advanceTimersByTimeAsync(0);

describe('EMT through the AI', () => {
  it('"SpO2 dropped to 84, pulse 130, head injury, update ER": the script understood it -> answered at once, no AI call (zero-LLM fast path)', async () => {
    const { ai, calls } = fakeAi(r('should not be used', { intent: 'vitals_update', vitalsPatch: { spo2: 84, hr: 130 } }));
    const { store, emt, bot } = setup({ emtAi: ai, flags: ['unconscious'] });
    await flush();
    emt.handleUtterance('SpO2 dropped to 84, pulse 130, head injury, update ER', 1);
    const s = store.getState(); // all applied synchronously - nothing waits for /api/chat
    expect(s.vitals.spo2).toBe(84); // the spoken trend: saved at once
    expect(s.pendingVitals.hr).toBe(130); // plain dictation keeps its read-back -> "confirm" rule
    expect(s.erUpdates.some((u) => u.critical && u.text.includes('SpO2'))).toBe(true);
    expect(s.lastEmtUpdateAt).toBe(T0);
    expect(bot().some((t) => t.startsWith('Urgent update from the ambulance:'))).toBe(true); // the ER heard it
    await flush();
    expect(calls).toHaveLength(0);
    expect(bot()).not.toContain('should not be used');
  });

  it('off-script speech still goes to the AI, with the live context', async () => {
    const reply = 'Head injury and heavy bleeding noted. I have sent the ER an urgent update.';
    const { ai, calls } = fakeAi(r(reply, { intent: 'vitals_update', flags: ['suspected_head_injury', 'severe_bleeding'] }));
    const { store, emt, bot } = setup({ emtAi: ai, flags: ['unconscious'] });
    await flush();
    emt.handleUtterance('he hit the divider hard and there is a lot of blood on the road', 1);
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].context).toMatchObject({ role: 'emt', ambulance: expect.any(Object), hospitals: expect.any(Array) });
    expect(store.getState().flags).toEqual(expect.arrayContaining(['suspected_head_injury', 'severe_bleeding']));
    expect(bot()).toContain(reply);
  });

  it('a vital the crew never said is dropped; a reply quoting it is replaced by the scripted summary', async () => {
    const { ai } = fakeAi(r('Saved SpO2 84 and HR 150.', { intent: 'vitals_update', vitalsPatch: { spo2: 84, hr: 150 } }));
    const { store, emt, lastBot } = setup({ emtAi: ai });
    emt.handleUtterance('saturation went down to eighty four', 1);
    await flush();
    expect(store.getState().vitals.spo2).toBe(84);
    expect(store.getState().vitals.hr).toBeUndefined();
    expect(lastBot()).toBe('Saved SpO2 84. ER updated.');
  });

  it('an ETA answer with invented numbers is replaced by the live telemetry answer', async () => {
    const { ai, calls } = fakeAi(r('We are 17 minutes out.', { intent: 'eta_qa' }));
    const { emt, lastBot } = setup({ emtAi: ai });
    await flush();
    emt.handleUtterance("What's our ETA?", 1);
    await flush();
    expect(lastBot()).toMatch(/^Accident site \d\.\d km, about \d+ minutes\./);
    expect(calls).toHaveLength(0); // a live-state answer never waits for the AI
  });

  it('confirm / undo stay instant and scripted', async () => {
    const { ai, calls } = fakeAi(r('x'));
    const { store, emt } = setup({ emtAi: ai });
    store.dispatch({ type: 'SET_PENDING_VITALS', values: { spo2: 92 }, readback: 'SpO2 92' });
    emt.handleUtterance('confirm', 1);
    expect(store.getState().vitals.spo2).toBe(92);
    emt.handleUtterance('undo', 1);
    expect(calls).toHaveLength(0);
  });
});

describe('ER through the AI', () => {
  it('"Neurosurgeon is in OT, check nearby trauma centres" -> find: options read, nothing diverted; "send him there" -> the first option', async () => {
    const { ai } = fakeAi(r('Reading the nearest better-equipped options now.', { command: 'find' }), r('Diverting now to the first option.', { command: 'divert' }));
    const { store, er, lastBot } = setup({ erAi: ai });
    er.handleUtterance('Neurosurgeon is in OT, check nearby trauma centres', 1);
    await flush();
    const options = store.getLocal().erOptions;
    expect(options?.ids[0]).toBe(hospitalOptions(store.getState())[0].hospital.id);
    expect(store.getState().destinationId).toBeNull();
    expect(lastBot()).toBe('Reading the nearest better-equipped options now.');
    er.handleUtterance('ok send him there', 1);
    await flush();
    expect(store.getState().destinationId).toBe(options!.ids[0]);
  });

  it('"CT is down, find another hospital" -> find (deterministic phrase), answered at once without the AI', async () => {
    const { ai, calls } = fakeAi(r('CT is down here, so I am reading the nearest options for you.', { command: 'find' }));
    const { store, er, lastBot } = setup({ erAi: ai });
    await flush();
    er.handleUtterance('CT is down, find another hospital', 1);
    expect(store.getLocal().erOptions).not.toBeNull(); // applied at once
    await flush();
    expect(store.getState().destinationId).toBeNull();
    expect(lastBot()).toMatch(/^Nearest better-equipped option:/);
    expect(calls).toHaveLength(0);
  });

  it('questions and negations never accept or divert, whatever the AI says', async () => {
    for (const [text, command] of [
      ['Why should we divert?', 'divert'],
      ["don't divert", 'divert'],
      ["don't keep him", 'accept'],
      ['can we accept the patient?', 'accept'],
    ] as const) {
      const { ai } = fakeAi(r('Diverting now.', { command, targetHospitalId: 'ecity-trauma' }));
      const { store, er, lastBot } = setup({ erAi: ai });
      er.handleUtterance(text, 1);
      await flush();
      expect(store.getState().destinationId, text).toBeNull();
      expect(store.getState().erDecision.acceptedHospitalId, text).toBeNull();
      expect(lastBot(), text).not.toBe('Diverting now.'); // the words must match what happened
    }
  });

  it('"Keep the patient here" -> accept at once, scripted (no AI call)', async () => {
    const { ai, calls } = fakeAi(r('Done, the patient stays here and the bay is locked.', { command: 'accept' }));
    const { store, er, lastBot } = setup({ erAi: ai });
    await flush();
    er.handleUtterance('Keep the patient here', 1);
    expect(store.getState().erDecision.acceptedHospitalId).toBe('hosur-road-general'); // instant
    await flush();
    expect(lastBot()).toMatch(/Accepted at Hosur Road General Hospital/);
    expect(calls).toHaveLength(0);
  });

  it('a natural divert names a hospital by id; an AI reply that contradicts the action is not spoken', async () => {
    const { ai } = fakeAi(r('Sending the ambulance to Electronic City Trauma Centre.', { command: 'divert', targetHospitalId: 'ecity-trauma' }));
    const { store, er } = setup({ erAi: ai });
    await flush();
    er.handleUtterance('our neuro team is not here today, the patient should go to electronic city instead', 1);
    await flush();
    expect(store.getState().destinationId).toBe('ecity-trauma');

    const { ai: mismatch } = fakeAi(r('I will keep the patient here.', { command: 'qa' }));
    const w = setup({ erAi: mismatch });
    await flush();
    w.er.handleUtterance('divert', 1); // the exact command already diverted
    await flush();
    expect(w.store.getState().destinationId).not.toBeNull();
    expect(w.lastBot()).toMatch(/^Referring to /);
  });

  it('"What do the EMT scene photos show?" -> what is attached (offline answer too)', async () => {
    const { store, er, lastBot } = setup();
    store.dispatch({ type: 'ADD_SCENE_PHOTO', photo: { id: 'a', tag: 'scene', dataUrl: 'data:image/png;base64,AA' } });
    store.dispatch({ type: 'ADD_SCENE_PHOTO', photo: { id: 'b', tag: 'injury', dataUrl: 'data:image/png;base64,AA' } });
    er.handleUtterance('What do the EMT scene photos show?', 1);
    expect(lastBot()).toMatch(/^2 photos from the crew: 1 scene, 1 injury, latest at .+\. Open them in Scene & injury photos\.$/);
  });
});

describe('fallback on every screen', () => {
  it('disabled, timed out (null) or failing AI: scripted replies, no unhandled rejections', async () => {
    const rejections: unknown[] = [];
    const onRej = (e: unknown) => rejections.push(e);
    process.on('unhandledRejection', onRej);
    const failing: AiReplier = { status: () => 'on', ask: () => Promise.reject(new Error('down')) };
    const { ai: nulls } = fakeAi(null);
    for (const ai of [failing, nulls]) {
      const { store, emt, er, lastBot } = setup({ emtAi: ai, erAi: ai });
      await flush();
      emt.handleUtterance("What's our ETA?", 1);
      await flush();
      expect(lastBot()).toMatch(/^Accident site/);
      er.handleUtterance('not ready', 1);
      await flush();
      expect(store.getLocal().erOptions).not.toBeNull();
      expect(lastBot()).toMatch(/^Nearest better-equipped option:/);
    }
    await flush();
    process.off('unhandledRejection', onRej);
    expect(rejections).toEqual([]);
  });
});
