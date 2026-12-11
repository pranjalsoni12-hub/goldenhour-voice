import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiReplier, AiResult } from '../../ai/chatClient';
import { hospitalById } from '../../data/hospitals';
import { erRecommendation, extraMinutes } from '../../logic/erBrief';
import { doorOpenedAt, homeHospital, hospitalBadge, isReadinessGapQuestion } from '../../logic/erHome';
import { StoreCore } from '../../state/storeCore';
import { ErEngine } from '../erEngine';

/**
 * Fixes from the 9:46 PM live recording (ER Trauma Bay):
 *  7:10-7:25 "what is missing from hospital readiness?" (3 times) got "Bay, team, airway and 3 more"
 *            and "I can brief you, accept or divert";
 *  7:55 "refer the patient to Electronic Trauma Center and also send the report to Doctor's Hub"
 *       only sent the report; 13:55 an AI "accept" from test talk locked the bay at a hospital
 *       without neurosurgery; Door-to-Triage was "+03:26 overdue" before arrival; "11 minutes
 *       away" / "+5 min" / "6 minutes out" for one trip.
 */
const T0 = new Date('2026-12-10T16:20:00Z').getTime();
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

function setup(ai?: AiReplier) {
  const store = new StoreCore(() => undefined, 'er-f', { ephemeral: true });
  store.setLocal({ online: true, simulateOffline: false, view: 'er' });
  const er = new ErEngine(store, ai ? { ai } : {});
  store.dispatch({ type: 'START', caseId: 'GH-ER-F' });
  store.dispatch({ type: 'DISPATCH_AMBULANCE' });
  store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury', 'unconscious'] });
  const bot = () => store.getState().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);
  return { store, er, bot, lastBot: () => bot()[bot().length - 1] };
}

describe('hospital identity: Govt · This Hospital vs Private · Referral', () => {
  it('Hosur Road is this (government) hospital; the others are private referral hospitals', () => {
    const { store } = setup();
    const home = homeHospital(store.getState());
    expect(home.id).toBe('hosur-road-general');
    expect(hospitalBadge(home, home)).toEqual({ owner: 'Govt', role: 'This Hospital', isHome: true });
    expect(hospitalBadge(hospitalById('ecity-trauma')!, home)).toEqual({ owner: 'Private · Level-1 Trauma', role: 'Referral Hospital', isHome: false });
  });
});

describe('readiness Q&A: what is missing, who covers it', () => {
  it('"What is missing from hospital readiness?" names the gaps and the capable hospital - one answer, no list', async () => {
    const { er, lastBot } = setup();
    await vi.advanceTimersByTimeAsync(0);
    for (const q of ['What have we missing from the hospital readiness list?', 'So tell me what is the thing that is missing from the hospital readiness from our hospital so that we have to refer.', 'Why should we refer?']) {
      expect(isReadinessGapQuestion(q), q).toBe(true);
      er.handleUtterance(q, 1);
      expect(lastBot(), q).toMatch(/^Hosur Road General Hospital lacks (?:Level-1 Trauma and Neurosurgery|Neurosurgery and Level-1 Trauma|Neurosurgery)\. Electronic City Trauma Centre has (?:both|Neurosurgery), \+\d+ min — I recommend referring there\.$/);
    }
  });
});

describe('compound command + strict Accept / Refer', () => {
  it('"refer ... Electronic Trauma Center and also send the report to Doctor\'s Hub" does both, confirmed once', async () => {
    const { store, er, lastBot } = setup();
    await vi.advanceTimersByTimeAsync(0);
    er.handleUtterance("I think refer this patient to Electronic Trauma Center and also send the report to Doctor's Hub.", 1);
    const s = store.getState();
    expect(s.destinationId).toBe('ecity-trauma');
    expect(s.referral?.to).toBe('ecity-trauma');
    expect(s.hubReport?.destination).toBe('Electronic City Trauma Centre');
    expect(s.erDecision.acceptedHospitalId).toBeNull();
    expect(lastBot()).toBe("Referred to Electronic City Trauma Centre. Report sent to Doctor's Hub — the referral email is ready on screen.");
  });

  it('an AI "accept" without the doctor saying accept never locks the bay', async () => {
    const ai: AiReplier = { status: () => 'on', ask: async (): Promise<AiResult> => ({ reply: 'Accepted at Hosur Road General Hospital; the bay is locked.', advanceStep: false, startSteps: false, command: 'accept' }) };
    const { store, er, lastBot } = setup(ai);
    await vi.advanceTimersByTimeAsync(0);
    const before = lastBot();
    // Side talk: the bay stays open and nothing is said (Pass G - no canned line on chatter).
    er.handleUtterance('20 seconds to reply back. I have to show a very fast demo.', 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().erDecision.acceptedHospitalId).toBeNull();
    expect(lastBot()).toBe(before);
    // Talk about admitting: the explicit phrase is asked for - still nothing locked.
    er.handleUtterance('maybe we keep him with us', 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().erDecision.acceptedHospitalId).toBeNull();
    expect(lastBot()).toBe('To admit here, say "accept patient" — or say "refer" to send the patient on.');
  });

  it('the spoken recommendation uses the same live "+N" as the Refer button', () => {
    const { store } = setup();
    const s = store.getState();
    const rec = erRecommendation(s);
    const n = extraMinutes(s, hospitalById('ecity-trauma')!, Date.now());
    expect(rec.text).toContain(`I recommend referring to Electronic City Trauma Centre, ${n} more minute`);
    expect(rec.text).not.toMatch(/divert|minutes away/i);
  });
});

describe('door-to clocks start at the door', () => {
  it('no door time before the patient reaches the ER, then a stable arrival time', async () => {
    const { store } = setup();
    store.dispatch({ type: 'SEND_ER_ALERT' });
    expect(doorOpenedAt(store.getState(), Date.now())).toBeNull();
    store.dispatch({ type: 'HANDOFF', by: 'emt' }); // pickup: the unit leaves for the hospital
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    const a = doorOpenedAt(store.getState(), Date.now());
    expect(a).not.toBeNull();
    expect(doorOpenedAt(store.getState(), Date.now() + 120_000)).toBe(a);
    expect(a!).toBeLessThan(Date.now());
  });
});
