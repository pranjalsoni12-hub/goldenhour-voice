import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { erBriefing, erRecommendation, parseErCommand } from '../../logic/erBrief';
import { transcriptLine } from '../../logic/transcript';
import { StoreCore } from '../../state/storeCore';
import type { Flag } from '../../types';
import { EmtEngine } from '../emtEngine';
import { ErEngine } from '../erEngine';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(flags: Flag[] = ['suspected_head_injury']) {
  const store = new StoreCore(() => undefined);
  store.dispatch({ type: 'START', caseId: 'GH-ER' });
  if (flags.length) store.dispatch({ type: 'ADD_FLAGS', flags });
  const emt = new EmtEngine(store);
  const er = new ErEngine(store);
  const bot = () => store.getState().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);
  const lastBot = () => bot()[bot().length - 1];
  return { store, emt, er, bot, lastBot };
}

describe('ER briefing + referral recommendation', () => {
  it('head injury at a hospital without Neurosurgery -> divert to the nearest capable hospital', () => {
    const { store } = setup();
    store.dispatch({ type: 'SAVE_VITALS', values: { spo2: 80 }, trend: { key: 'spo2', trend: 'dropping' } });
    const text = erBriefing(store.getState());
    expect(text).toMatch(/^Incoming (critical )?trauma patient: suspected head injury\. SpO2 dropped to 80\. /);
    // The crew's SpO2 update makes it a confirmation: one closing question, refer (+N min) or keep.
    expect(text).toContain('This hospital lacks Neurosurgery — I recommend diverting to Electronic City Trauma Centre, 11 minutes away. Refer there, 5 more minutes, or keep the patient here?');
    expect(text.match(/\?/g)).toHaveLength(1);
    expect(text).not.toContain('(demo)'); // screen label never spoken
    expect(erRecommendation(store.getState())).toMatchObject({ action: 'divert', to: { id: 'ecity-trauma' } });
  });

  it('capable hospital -> recommend accepting; after accept -> says the bay is locked', () => {
    const { store } = setup(['suspected_fracture']);
    expect(erRecommendation(store.getState()).text).toBe('This hospital can take the patient — I recommend accepting. Should I accept?');
    store.dispatch({ type: 'ACCEPT_PATIENT' });
    expect(erRecommendation(store.getState()).action).toBe('none');
  });
});

describe('ER voice commands: questions are never executed', () => {
  it('parses accept / divert / named referral', () => {
    const { store } = setup();
    const s = store.getState();
    expect(parseErCommand('Divert.', s)).toEqual({ type: 'divert', to: 'ecity-trauma' });
    expect(parseErCommand('refer to Silk Board', s)).toEqual({ type: 'divert', to: 'silk-board-neuro' });
    expect(parseErCommand('okay accept the patient', s)).toEqual({ type: 'accept' });
    expect(parseErCommand('भेज दो', s)).toMatchObject({ type: 'divert' });
  });

  it('question phrasing and negations go to Q&A instead of firing DIVERT / ACCEPT', () => {
    const { store } = setup();
    const s = store.getState();
    for (const t of ['Why should we divert?', 'why divert', 'Should we divert', 'can we accept him', 'what if we accept?', 'how do I divert?', 'क्यों भेजें?', "don't divert", 'do not accept yet', 'divert or accept']) {
      expect(parseErCommand(t, s), t).toBeNull();
    }
  });

  it('"Why should we divert?" is answered, and nothing changes; "divert" then acts', () => {
    const { store, er, lastBot } = setup();
    er.handleUtterance('Why should we divert?', 1);
    expect(store.getState().destinationId).toBeNull();
    expect(store.getState().erDecision.diversions).toHaveLength(0);
    expect(lastBot()).toBe("Hosur Road General Hospital has no Neurosurgery. That's needed for suspected head injury. Electronic City Trauma Centre is 11 minutes away with 3 ICU beds free.");

    er.handleUtterance('divert', 1);
    expect(store.getState().destinationId).toBe('ecity-trauma');
    expect(lastBot()).toBe('Referring to Electronic City Trauma Centre, 11 minutes away. The referral email is ready on screen.');
    expect(store.getState().referral).toMatchObject({ to: 'ecity-trauma', from: 'hosur-road-general' });

    // This ER is the referring hospital now: "accept" never accepts on Electronic City's behalf.
    er.handleUtterance('accept', 1);
    expect(store.getState().erDecision.acceptedHospitalId).toBeNull();
    expect(lastBot()).toBe('Already referred to Electronic City Trauma Centre — their team accepts on arrival.');
    expect(transcriptLine(store.getState().transcript.filter((t) => t.speaker === 'er')[0])).toBe('ER Doctor: Why should we divert?');
  });

  it('ER doctor ABCDE / vitals updates use the same parsers, logged as ER Doctor', () => {
    const { store, er, lastBot } = setup();
    er.handleUtterance('pupils unequal', 1);
    expect(store.getState().abcdeNotes.D).toBe('Pupils unequal');
    expect(lastBot()).toBe('Noted: pupils unequal.');
    er.handleUtterance('SpO2 88 and dropping', 1);
    expect(store.getState().vitals.spo2).toBe(88);
    expect(store.getState().erUpdates).toHaveLength(0); // the doctor IS the ER - no update to itself
  });

  it('"stop" / "mute" pauses the ER assistant', () => {
    const { er } = setup();
    er.handleUtterance('mute', 1);
    expect(er.getSnapshot()).toMatchObject({ paused: true, on: false });
  });
});

describe('ER proactive briefing + single-view ownership', () => {
  it('briefs once when the ER screen opens, and again only when something changed', async () => {
    const { store, bot } = setup();
    store.setLocal({ view: 'er' });
    await vi.advanceTimersByTimeAsync(0);
    expect(bot().filter((t) => t.startsWith('Incoming'))).toHaveLength(1);
    store.setLocal({ view: 'emt' });
    store.setLocal({ view: 'er' });
    await vi.advanceTimersByTimeAsync(0);
    expect(bot().filter((t) => t.startsWith('Incoming'))).toHaveLength(1); // nothing new: no repeat
  });

  it('the briefing leads with what decides care: CPR and head injury are never hidden behind "more findings"', () => {
    const { store } = setup();
    store.dispatch({ type: 'ADD_FLAGS', flags: ['unconscious', 'helmet_on', 'severe_bleeding', 'not_breathing'] });
    const text = erBriefing(store.getState());
    expect(text).toMatch(/^Incoming (critical )?trauma patient: not breathing at scene, CPR coached, suspected head injury, unconscious and 2 more findings\./);
  });

  it('a critical EMT vital triggers an urgent spoken briefing on the ER screen', async () => {
    const { store, emt, bot } = setup();
    store.setLocal({ view: 'er' });
    await vi.advanceTimersByTimeAsync(0);
    emt.handleUtterance('So the SpO2 is dropping rapidly, it was 90 now 80', 1);
    const urgent = bot().find((t) => t.startsWith('Urgent update from the ambulance'));
    expect(urgent).toContain('SpO2 80%, dropping (was 90).');
    expect(urgent).toContain('trauma patient: suspected head injury. This hospital lacks Neurosurgery');
    expect(urgent?.match(/SpO2/g)).toHaveLength(1); // said once, not repeated by the briefing
    expect(urgent).toContain('I recommend diverting to Electronic City Trauma Centre');
  });

  it('no briefing on a screen that is not showing the ER', () => {
    const { store, emt, bot } = setup();
    store.setLocal({ view: 'emt' });
    emt.handleUtterance('SpO2 dropping, now 82', 1);
    expect(bot().some((t) => t.startsWith('Urgent update'))).toBe(false);
  });

  it('switching screens hands the mic from the ER assistant to the EMT assistant', async () => {
    const { store, emt, er } = setup();
    const erMic = vi.spyOn(er, 'setMic');
    const emtMic = vi.spyOn(emt, 'setMic');
    store.setLocal({ view: 'er' });
    await vi.advanceTimersByTimeAsync(0);
    expect(erMic).toHaveBeenLastCalledWith(true);
    store.setLocal({ view: 'emt' });
    expect(erMic).toHaveBeenLastCalledWith(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(emtMic).toHaveBeenLastCalledWith(true);
    store.setLocal({ view: 'bystander' });
    expect(emtMic).toHaveBeenLastCalledWith(false);
  });
});
