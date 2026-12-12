import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiReplier, AiResult } from '../../ai/chatClient';
import { crewQuestionAnswer } from '../../logic/clinicalQa';
import { StoreCore } from '../../state/storeCore';
import { normalizeForSpeech } from '../../voice/tts';
import { EmtEngine } from '../emtEngine';
import { ErEngine } from '../erEngine';

/**
 * Pass I - EMT and ER, from the 4:00 PM recording: 7:30 "BP is now 60 by 100" was not parsed and
 * the AI posted "BP 60/100, dropping" to the ER; 5:02 "Yeah, confirm. And I have put on cervical
 * collar, suction…" lost the SpO2; 6:06-7:48 Hindi crew questions got "Didn't catch a number" or
 * silence; 6:49 gear already on was suggested; 7:09 the prep brief replayed; 8:18 the ER brief cut
 * itself off; 8:56 "Level-1" was spoken "LEVEE L-1".
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function emtSetup(ai?: AiReplier) {
  const store = new StoreCore(() => undefined);
  store.dispatch({ type: 'START', caseId: 'GH-I-EMT' });
  store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury', 'suspected_fracture'] });
  const emt = new EmtEngine(store, ai ? { ai } : {});
  const bots = () => store.getState().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);
  return { store, emt, bots, last: () => bots()[bots().length - 1] };
}

describe('inverted BP is never saved as 60/100', () => {
  it.each(['BP is now 60 by 100.', 'Blood pressure, blood pressure is dropping rapidly. It is now 100, 60 by 100.'])('%s', (said) => {
    const { store, emt, last } = emtSetup();
    emt.handleUtterance(said, 1);
    const s = store.getState();
    expect(last()).toBe('Caught inverted BP 60/100 — normalized to 100/60 mmHg. Say confirm to save.');
    expect(s.pendingVitals).toMatchObject({ sbp: 100, dbp: 60 });
    expect(s.vitals.sbp).toBeUndefined();
    expect(s.erUpdates.some((u) => /60\/100|100\/100/.test(u.text))).toBe(false);
    emt.handleUtterance('confirm', 1);
    expect(store.getState().vitals).toMatchObject({ sbp: 100, dbp: 60 });
  });

  it('a BP only the AI heard goes to the read-back (normalized), never straight to the ER', async () => {
    const ai: AiReplier = { status: () => 'on', ask: async (): Promise<AiResult> => ({ reply: 'BP 60 by 100 saved.', vitalsPatch: { sbp: 60, dbp: 100 }, advanceStep: false, startSteps: false }) };
    const { store, emt, last } = emtSetup(ai);
    emt.handleUtterance('pressure looks like sixty over-ish 100 hmm', 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().vitals.sbp).toBeUndefined();
    expect(store.getState().pendingVitals).toMatchObject({ sbp: 100, dbp: 60 });
    expect(last()).toMatch(/Caught inverted BP 60\/100 — normalized to 100\/60 mmHg\. Say confirm to save\.$/);
  });
});

describe('one breath, several actions', () => {
  it('"Yeah, confirm. And I have put on cervical collar, suction…" saves the SpO2 AND applies the gear', () => {
    const { store, emt, bots } = emtSetup();
    emt.handleUtterance('Okay so, um, SPO2 is ninety.', 1);
    emt.handleUtterance('Yeah, confirm. And I have put on cervical collar, suction unit, oxygen, BVM, AED, spine board, trauma dressing, and air splint on the patient.', 1);
    const s = store.getState();
    expect(s.vitals.spo2).toBe(90);
    expect(s.pendingVitals).toEqual({});
    expect(s.gearApplied.length).toBeGreaterThanOrEqual(7);
    expect(bots().some((b) => /Didn't catch/.test(b))).toBe(false);
  });

  it('"SpO2 is 90, kindly confirm" is said and confirmed in one breath - saved once', () => {
    const { store, emt, bots } = emtSetup();
    emt.handleUtterance('Yeah, SpO2 is 90, kindly confirm.', 1);
    expect(store.getState().vitals.spo2).toBe(90);
    expect(bots().filter((b) => /confirm\?/.test(b))).toHaveLength(0);
  });
});

describe('Hindi / Hinglish crew questions get a crisp English answer', () => {
  it('gear (never items already on), airway, what is left', () => {
    const { store, emt, last } = emtSetup();
    emt.handleUtterance('I have put on cervical collar and spine board', 1);
    emt.handleUtterance('आप और क्या suggest करती हो? मैं और क्या-क्या लगा दूँ?', 1);
    expect(last()).toMatch(/^Still to put on: /);
    expect(last()).not.toMatch(/collar|spine board/i);
    emt.handleUtterance('Airway में क्या बताना है मुझे?', 1);
    expect(last()).toMatch(/^For airway, say 'airway clear' or 'airway compromised'/);
    expect(crewQuestionAnswer('और क्या बाकी है?', store.getState())).toMatch(/^Still need /);
  });
});

describe('briefings', () => {
  it('the EMT prep brief is not replayed when items only come off the list', async () => {
    const { store, emt, bots } = emtSetup();
    store.setLocal({ view: 'emt' });
    (emt as unknown as { onEnterView(): void }).onEnterView();
    const briefs = () => bots().filter((b) => /— prep the /.test(b)).length;
    const n = briefs();
    expect(n).toBe(1);
    emt.handleUtterance('collar applied', 1);
    store.dispatch({ type: 'SAVE_VITALS', values: { gcsM: 1 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(briefs()).toBe(n);
  });

  it('the ER opening brief is protected: its own words heard back are never a doctor turn', () => {
    const store = new StoreCore(() => undefined, 'er-i', { ephemeral: true });
    store.setLocal({ online: true, simulateOffline: false, view: 'er' });
    const er = new ErEngine(store);
    store.dispatch({ type: 'START', caseId: 'GH-I-ER' });
    store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury', 'unconscious'] });
    const brief = 'Incoming critical trauma patient, breathing back after CPR at scene, suspected head injury.';
    (er as unknown as { reply(t: string, o: object): void }).reply(brief, { protect: true });
    const before = store.getState().transcript.length;
    er.handleUtterance('breathing back after CPR at scene suspected head injury', 1);
    expect(store.getState().transcript.length).toBe(before);
    expect(er.getSnapshot()).toMatchObject({ ignored: true });
  });

  it('"Level-1" is spoken "Level 1"', () => {
    expect(normalizeForSpeech('This hospital lacks Neurosurgery and Level-1 Trauma.', 'en-IN', 'cloud')).toBe('This hospital lacks Neurosurgery and Level 1 Trauma.');
    expect(normalizeForSpeech('Lvl-1 trauma centre', 'en-IN', 'cloud')).toBe('Level 1 trauma centre');
  });
});
