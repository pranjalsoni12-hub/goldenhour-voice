import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiReplier, AiResult } from '../../ai/chatClient';
import { isHubRequest, liveCase, NO_CASE_LINE } from '../../logic/hub';
import { StoreCore } from '../../state/storeCore';
import { ErEngine } from '../erEngine';
import { HubEngine } from '../hubEngine';

/**
 * Pass I - the ER -> Doctor's Hub hand-off, from the 4:00 PM recording: 10:43 "Send the patient's
 * conditions to the doctor's hub please" got "Sending… now" and nothing was sent; the Hub showed
 * "No case report yet" mid-emergency; "Hi, can you listen to me?", "Do you have any patient's
 * information?", "is there a patient?" all got "Dr. Nair, say the drug, dose and route".
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function erSetup(ai?: AiReplier) {
  const store = new StoreCore(() => undefined, 'er-hub-i', { ephemeral: true });
  store.setLocal({ online: true, simulateOffline: false, view: 'er' });
  const er = new ErEngine(store, ai ? { ai } : {});
  store.dispatch({ type: 'START', caseId: 'GH-I-HUB' });
  store.dispatch({ type: 'DISPATCH_AMBULANCE' });
  store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury', 'unconscious'] });
  const bots = () => store.getState().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);
  return { store, er, bots, last: () => bots()[bots().length - 1] };
}

describe('ER -> Hub: every natural phrasing, deterministically', () => {
  it.each([
    "Send the patient's conditions to the doctor's hub please so that we can get a specialized update on what can we do.",
    'update the doctor hub',
    "send the update to the Doctor's Hub",
    'consult specialist',
    'escalate to hub',
    "Doctor's Hub.",
  ])('%s', (said) => {
    expect(isHubRequest(said)).toBe(true);
    const { store, er, last } = erSetup();
    er.handleUtterance(said, 1);
    expect(store.getState().hubReport).not.toBeNull();
    expect(last()).toMatch(/^Report sent to Doctor's Hub/);
  });

  it('"any update from the hub?" is a question about the Hub - not a send', () => {
    expect(isHubRequest('any update from the hub?')).toBe(false);
  });

  it('"refer to Electronic City Trauma Center and send the update to the Doctor\'s Hub" does BOTH', () => {
    const { store, er, bots } = erSetup();
    er.handleUtterance("refer to Electronic City Trauma Center and send the update to the Doctor's Hub", 1);
    const s = store.getState();
    expect(s.referral?.to).toBe('ecity-trauma');
    expect(s.hubReport).not.toBeNull();
    expect(bots().join(' ')).toMatch(/Referred to Electronic City Trauma Centre/);
    expect(bots().join(' ')).toMatch(/Doctor's Hub/);
  });

  it('an AI "Sending to Doctor\'s Hub now" is never spoken without the report really going', async () => {
    const ai: AiReplier = { status: () => 'on', ask: async (): Promise<AiResult> => ({ reply: "Sending patients' conditions to Doctor's Hub now.", command: 'qa', advanceStep: false, startSteps: false }) };
    const { store, er, bots } = erSetup(ai);
    er.handleUtterance('what do you think about the case overall', 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().hubReport).toBeNull();
    expect(bots().some((b) => /Sending patients' conditions/.test(b))).toBe(false);
  });
});

describe("Doctor's Hub conversation", () => {
  function hubSetup(escalate: boolean) {
    const { store, er } = erSetup();
    if (escalate) er.sendHubReport();
    const hub = new HubEngine(store);
    const agent = () => store.getState().hubMessages.filter((m) => m.from === 'agent').map((m) => m.text);
    return { store, hub, agent, last: () => agent()[agent().length - 1] };
  }

  it('the live case is on the Hub before the ER escalates', () => {
    const { store } = hubSetup(false);
    expect(store.getState().hubReport).toBeNull();
    expect(liveCase(store.getState())).toBe(true);
  });

  it('"can you listen to me?" / "do you have patient information?" / "is there a patient?" are answered from the case', async () => {
    const { hub, last, agent } = hubSetup(false);
    await hub.specialistNote('Hi, uh, can you listen to me?', 'voice');
    expect(last()).toMatch(/^Yes, I can hear you clearly, Dr\. Nair\./);
    await hub.specialistNote("Do you have any patient's information?", 'voice');
    expect(last()).toMatch(/^Dr\. Nair, Incoming (?:RED|YELLOW|GREEN) trauma.*Live from the 108 call — the ER has not escalated yet\.$/);
    await hub.specialistNote('No, but is there a patient that needs these things?', 'voice');
    expect(last()).toMatch(/^Dr\. Nair, Incoming (?:RED|YELLOW|GREEN) trauma/);
    expect(agent().some((t) => /say the drug, dose and route/.test(t))).toBe(false);
  });

  it('after escalation the brief comes from the ER report; an unclear note never repeats the same prompt', async () => {
    const { hub, last } = hubSetup(true);
    await hub.specialistNote('brief me', 'voice');
    expect(last()).not.toMatch(/not escalated/);
    await hub.specialistNote('hmm let me think about the bigger picture here', 'voice');
    const first = last();
    await hub.specialistNote('hmm let me think about the bigger picture here', 'voice');
    expect(last()).not.toBe(first);
  });

  it('nothing reported yet: "No active emergency case yet — waiting for the ER."', async () => {
    const store = new StoreCore(() => undefined);
    store.dispatch({ type: 'START', caseId: 'GH-I-EMPTY' });
    const hub = new HubEngine(store);
    await hub.specialistNote('what is the status?', 'voice');
    expect(store.getState().hubMessages.filter((m) => m.from === 'agent').pop()?.text).toBe(NO_CASE_LINE);
  });
});
