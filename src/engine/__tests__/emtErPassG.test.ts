import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiReplier, AiResult } from '../../ai/chatClient';
import { erRecommendation } from '../../logic/erBrief';
import { parseGearApplied, parseGearCommand, AMBULANCE_KIT } from '../../logic/gear';
import { parseVitals, validateVitals } from '../../logic/vitals';
import { StoreCore } from '../../state/storeCore';
import { EmtEngine } from '../emtEngine';
import { ErEngine } from '../erEngine';

/**
 * Pass G - the airport recording, EMT 2:56-6:04 and ER 6:04-8:32:
 *  3:12 "I have put on everything on the checklist" ticked nothing; 3:48 "not breathing properly"
 *  (SpO2 90 confirmed) got "start CPR now"; 4:00 "BP 60 by 100" got two contradictory replies;
 *  5:12 the AI said "GCS M1 saved — total 3. All ABCDE items now confirmed" with nothing saved;
 *  7:14 "can you please also send the report to the Doctor's Hub?" did nothing; 7:08 after
 *  "Referred to Electronic City" the ER recommended "accepting".
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function emtSetup(ai?: AiReplier) {
  const store = new StoreCore(() => undefined);
  store.dispatch({ type: 'START', caseId: 'GH-EMT-G' });
  store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury', 'unconscious'] });
  const emt = new EmtEngine(store, ai ? { ai } : {});
  const bots = () => store.getState().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);
  return { store, emt, bots, last: () => bots()[bots().length - 1] };
}

describe('EMT checklist: bulk and multi-item Applied, synced to the ER', () => {
  it('"I have put on everything on the checklist" / "sab laga diya hai" / "सब लगा दिया": every recommended item Applied + ER update', () => {
    for (const t of ['I have put on everything on the checklist', 'everything on the checklist is applied', 'sab laga diya hai', 'saari cheezein laga di hain', 'सब लगा दिया']) {
      const { store, emt, last } = emtSetup();
      emt.handleUtterance(t, 1);
      const s = store.getState();
      expect(s.gearApplied.length, t).toBeGreaterThanOrEqual(5);
      expect(last(), t).toMatch(/^All \d+ recommended items applied at \d\d:\d\d — on the ER board\.$/);
      expect(s.erUpdates.some((u) => /^Pre-hospital: .*applied/.test(u.text)), t).toBe(true);
    }
  });

  it('a list in one sentence marks every item Applied and the ER gets that exact list', () => {
    const { store, emt } = emtSetup();
    emt.handleUtterance('cervical collar, spine board, trauma dressing, suction, oxygen, BVM and AED we have already put upon the patient', 1);
    expect(store.getState().gearApplied.map((g) => g.item).sort()).toEqual(['AED', 'BVM', 'Cervical collar', 'Oxygen', 'Spine board', 'Suction unit', 'Trauma dressings']);
    expect(store.getState().erUpdates[store.getState().erUpdates.length - 1]?.text).toMatch(/^Pre-hospital: collar, O2, BVM, dressings, suction, spine board, AED applied/);
  });

  it('"we have everything on the checklist" marks all 9 Ready; a named item never triggers the bulk rule', () => {
    expect(parseGearCommand('we have everything on the checklist', [])?.items).toHaveLength(AMBULANCE_KIT.length);
    expect(parseGearApplied('collar put on', [])?.bulk).toBeUndefined();
    expect(parseGearApplied('should we put on everything?', [])).toBeNull();
  });
});

describe('EMT clinical wording from the recording', () => {
  it('"not breathing properly" with SpO2 90: assist with the BVM - no CPR, no not_breathing flag', () => {
    const { store, emt, last } = emtSetup();
    store.dispatch({ type: 'ADD_FLAGS', flags: ['breathing_restored'] });
    emt.handleUtterance('The patient is not breathing properly.', 1);
    expect(last()).toMatch(/^Breathing inadequate — assist with the BVM/);
    expect(last()).not.toMatch(/start CPR now/);
    expect(store.getState().flags).not.toContain('not_breathing');
    expect(store.getState().flags).toContain('breathing_restored');
  });

  it('"BP 60 by 100": one read-back, swapped to 100 over 60 - never "DBP 100 out of range" too', () => {
    expect(validateVitals(parseVitals('the BP is 60 by 100')).valid).toMatchObject({ sbp: 100, dbp: 60 });
    const { emt, bots } = emtSetup();
    const n = bots().length;
    emt.handleUtterance('The BP is 60 by 100.', 1);
    expect(bots().slice(n)).toEqual(['Caught inverted BP 60/100 — normalized to 100/60 mmHg. Say confirm to save.']);
  });

  it('"जी" / "Ha." / "ठीक है" confirm a pending reading on the first try', () => {
    for (const yes of ['जी', 'Ha.', 'ठीक है', 'okay', 'yeah']) {
      const { store, emt } = emtSetup();
      emt.handleUtterance('SpO2 90', 1);
      emt.handleUtterance(yes, 1);
      expect(store.getState().vitals.spo2, yes).toBe(90);
    }
  });

  it('natural motor scores save: "motor is not functioning, give it a 1", "motor is two marks out of six"', () => {
    const { store, emt } = emtSetup();
    emt.handleUtterance('Eyes are not functioning properly to light, give it 1 marks. Verbal, not responding, give it 1 marks.', 1);
    emt.handleUtterance('A motor is not functioning, give it a 1', 1);
    expect(store.getState().vitals).toMatchObject({ gcsE: 1, gcsV: 1, gcsM: 1 });
    emt.handleUtterance('Motor is two marks out of six.', 1);
    expect(store.getState().vitals.gcsM).toBe(2);
  });

  it('an AI "GCS M1 saved — all ABCDE confirmed" with nothing saved is never spoken', async () => {
    const ai: AiReplier = { status: () => 'on', ask: async (): Promise<AiResult> => ({ reply: 'GCS M1 saved — total 3. All ABCDE items now confirmed.', advanceStep: false, startSteps: false }) };
    const { store, emt, bots } = emtSetup(ai);
    emt.handleUtterance('the thing with the hand is weird', 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(bots().some((b) => /saved — total 3/.test(b))).toBe(false);
    expect(store.getState().vitals.gcsM).toBeUndefined();
  });
});

function erSetup() {
  const store = new StoreCore(() => undefined, 'er-g4', { ephemeral: true });
  store.setLocal({ online: true, simulateOffline: false, view: 'er' });
  const er = new ErEngine(store);
  store.dispatch({ type: 'START', caseId: 'GH-ER-G4' });
  store.dispatch({ type: 'DISPATCH_AMBULANCE' });
  store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury', 'unconscious'] });
  const bots = () => store.getState().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);
  return { store, er, last: () => bots()[bots().length - 1] };
}

describe('ER: polite Hub request and the referral wording', () => {
  it('"Yeah, can you please also send the report to the Doctor\'s hub?" sends it - even with the referral drawer open', () => {
    const { store, er, last } = erSetup();
    er.handleUtterance('refer to Electronic City', 1);
    expect(store.getState().referral?.to).toBe('ecity-trauma');
    er.handleUtterance("Yeah, can you please also send the report to the Doctor's hub?", 1);
    expect(store.getState().hubReport).not.toBeNull();
    expect(last()).toMatch(/^Report sent to Doctor's Hub/);
    er.handleUtterance('Did you send the report to the doctors hub?', 1);
    expect(last()).toMatch(/^Yes — sent to Doctor's Hub at \d\d:\d\d\.$/);
  });

  it('after "Referred to Electronic City" the ER never recommends accepting', () => {
    const { store, er } = erSetup();
    er.handleUtterance('refer to Electronic City', 1);
    const rec = erRecommendation(store.getState());
    expect(rec.text).toMatch(/^Referred to Electronic City Trauma Centre/);
    expect(rec.text).not.toMatch(/accept/i);
  });
});
