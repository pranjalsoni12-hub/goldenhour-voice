import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { erBriefing, erClosingPrompt, hospitalOptions, hospitalOptionsReply, parseErCommand } from '../../logic/erBrief';
import { MAX_SPOKEN_SENTENCE } from '../../logic/clinicalQa';
import { liveAmbulance, routeBadge, routeLines, routeMapModel } from '../../logic/telemetry';
import { StoreCore } from '../../state/storeCore';
import type { Flag } from '../../types';
import { EmtEngine } from '../emtEngine';
import { ErEngine } from '../erEngine';

const T0 = new Date('2026-12-08T10:00:00Z').getTime();
const TREND = 'So the SpO2 is dropping rapidly, it was 90 now 80';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

/** Live case with the 108 unit on its way; ER screen shown in this tab. */
function setup(flags: Flag[] = ['suspected_head_injury', 'unconscious']) {
  const store = new StoreCore(() => undefined, 'er-confirm', { ephemeral: true });
  store.setLocal({ online: true, simulateOffline: false, view: 'er' });
  const emt = new EmtEngine(store);
  const er = new ErEngine(store);
  store.dispatch({ type: 'START', caseId: 'GH-CONFIRM' });
  store.dispatch({ type: 'DISPATCH_AMBULANCE' });
  if (flags.length) store.dispatch({ type: 'ADD_FLAGS', flags });
  const bot = () => store.getState().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);
  const lastBot = () => bot()[bot().length - 1];
  return { store, emt, er, bot, lastBot };
}
const sentences = (t: string) => t.split(/(?<=[.?!])\s+/);

describe('crew-update timestamp', () => {
  it('vitals and urgent updates count; bystander intake flags do not; findings after handoff do', () => {
    const { store, emt } = setup();
    expect(store.getState().lastEmtUpdateAt).toBeNull();
    store.dispatch({ type: 'ADD_FLAGS', flags: ['severe_bleeding'] }); // still the bystander's report
    expect(store.getState().lastEmtUpdateAt).toBeNull();
    emt.handleUtterance(TREND, 1);
    expect(store.getState().lastEmtUpdateAt).toBe(T0);
    vi.setSystemTime(T0 + 5000);
    store.dispatch({ type: 'HANDOFF', by: 'emt' });
    store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_fracture'] });
    expect(store.getState().lastEmtUpdateAt).toBe(T0 + 5000);
  });
});

describe('ER confirmation after an EMT update (keep same vs refer / divert)', () => {
  it('before any crew update: "Neurosurgery … missing here … look for nearby hospitals" (one closing line)', () => {
    const { store } = setup();
    const p = erClosingPrompt(store.getState());
    expect(p.kind).toBe('readiness-gap');
    expect(p.text).toBe('Serious case inbound. Neurosurgery is missing here. Check if we can handle this, or tell me to look for nearby hospitals.');
    const brief = erBriefing(store.getState());
    expect(brief.endsWith(p.text)).toBe(true);
    expect(brief).not.toContain('Should I divert or accept?');
  });

  it('EMT SpO2 drop while en route → confirm prompt (+N min) → "divert" re-routes map, banners and tracker', async () => {
    const { store, emt, er, bot } = setup();
    await vi.advanceTimersByTimeAsync(60_000);
    emt.handleUtterance(TREND, 1);
    const p = erClosingPrompt(store.getState());
    expect(p).toMatchObject({ kind: 'confirm', to: { id: 'ecity-trauma' }, current: { id: 'hosur-road-general' }, extraMins: 5 });
    expect(p.text).toBe('Refer there, 5 more minutes, or keep the patient here?');
    const spoken = bot().find((t) => t.startsWith('Urgent update'))!;
    expect(spoken).toMatch(/^Urgent update from the ambulance: SpO2 80%, dropping \(was 90\)\./);
    expect(spoken.endsWith('Refer there, 5 more minutes, or keep the patient here?')).toBe(true);
    expect(spoken.match(/\?/g)).toHaveLength(1);

    const before = routeLines(store.getState(), Date.now())!;
    const etaBefore = liveAmbulance(store.getState(), Date.now())!.toHospital.etaSeconds;
    er.handleUtterance('divert', 1);
    const s = store.getState();
    expect(s.destinationId).toBe('ecity-trauma');
    expect(s.ambulance).toMatchObject({ hospitalId: 'ecity-trauma', leg: 'scene' }); // Stop 1 is kept
    expect(routeMapModel(s, Date.now())).toMatchObject({ hospital: { id: 'ecity-trauma' }, badge: 'diverted', previous: { label: 'Hosur Road General Hospital' } });
    const after = routeLines(s, Date.now())!; // EMT banner, ER banner and tracker all use this
    expect(after.stop2).toMatch(/^Stop 2 · DIVERTED → Electronic City Trauma Centre: \d+\.\d km · \d+ min \(via accident site\)$/);
    expect(after.stop2).not.toBe(before.stop2);
    expect(s.ambulance!.toHospital.etaSeconds - etaBefore).toBeCloseTo(300, -1); // recalculated: +5 min via the new hospital
    expect(erClosingPrompt(s).kind).not.toBe('confirm'); // decided: no prompt until the next crew update
  });

  it('across tabs (trend save and urgent update arrive separately) the ER still hears "Urgent update from the ambulance"', async () => {
    const { store, bot } = setup();
    await vi.advanceTimersByTimeAsync(0);
    const plainBefore = bot().filter((t) => t.startsWith('Incoming')).length;
    // What another tab's EMT engine sends, one synced message at a time.
    store.dispatch({ type: 'SAVE_VITALS', values: { spo2: 80 }, trend: { key: 'spo2', trend: 'dropping' } });
    await vi.advanceTimersByTimeAsync(0); // the next BroadcastChannel message is a separate task
    store.dispatch({ type: 'ER_UPDATE', text: 'SpO2 80%, dropping (was 90)', critical: true });
    await vi.advanceTimersByTimeAsync(0);
    const urgent = bot().filter((t) => t.startsWith('Urgent update from the ambulance: SpO2 80%, dropping (was 90).'));
    expect(urgent).toHaveLength(1);
    expect(bot().filter((t) => t.startsWith('Incoming'))).toHaveLength(plainBefore); // no plain briefing ahead of it
  });

  it('"keep same" locks the current hospital: ER CONFIRMED · BAY READY, prompt gone', async () => {
    const { store, emt, er, lastBot } = setup();
    emt.handleUtterance(TREND, 1);
    expect(erClosingPrompt(store.getState()).kind).toBe('confirm');
    er.handleUtterance('keep same', 1);
    const s = store.getState();
    expect(s.erDecision.acceptedHospitalId).toBe('hosur-road-general');
    expect(s.destinationId).toBeNull();
    expect(routeBadge(s)).toBe('confirmed');
    expect(routeMapModel(s, Date.now())?.badge).toBe('confirmed');
    expect(erClosingPrompt(s).kind).toBe('none');
    expect(lastBot()).toMatch(/^Accepted at Hosur Road General Hospital/);
  });

  it('"keep the patient here" accepts; questions and negations never accept or divert', () => {
    const { store, emt, er } = setup();
    emt.handleUtterance(TREND, 1);
    for (const q of ['Why should we divert?', 'क्यों भेजें?', "don't divert", 'Why keep the patient here?', "don't keep", 'do not keep him here']) {
      expect(parseErCommand(q, store.getState()), q).toBeNull();
      er.handleUtterance(q, 1);
    }
    expect(store.getState().destinationId).toBeNull();
    expect(store.getState().erDecision.acceptedHospitalId).toBeNull();
    expect(parseErCommand('keep same', store.getState())).toEqual({ type: 'accept' });
    expect(parseErCommand('keep the patient here', store.getState())).toEqual({ type: 'accept' });
    expect(parseErCommand('यहीं रखो', store.getState())).toEqual({ type: 'accept' });
  });

  it('no prompt once the ambulance is at the hospital, or when this hospital is capable and nothing is serious', async () => {
    const a = setup();
    a.emt.handleUtterance(TREND, 1);
    a.store.dispatch({ type: 'HANDOFF', by: 'emt' });
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    a.store.dispatch({ type: 'UPDATE_AMBULANCE_POS' });
    expect(a.store.getState().ambulance?.status).toBe('at_hospital');
    expect(erClosingPrompt(a.store.getState()).kind).toBe('none');

    const b = setup(['suspected_fracture']);
    b.emt.handleUtterance('SpO2 96, BP 120 by 80', 1);
    b.emt.handleUtterance('confirm', 1);
    expect(erClosingPrompt(b.store.getState()).kind).toBe('none');
  });
});

describe('ER readiness check + "look for nearby hospitals"', () => {
  it('serious case with no listed gap, after a crew update → check team / ICU / equipment', async () => {
    const { store, emt, bot } = setup(['suspected_fracture']);
    emt.handleUtterance('SpO2 85, BP 100 by 70', 1);
    emt.handleUtterance('confirm', 1); // SpO2 < 90 → RED
    const p = erClosingPrompt(store.getState());
    expect(p).toEqual({ kind: 'readiness', text: 'Critical case inbound. Please check if our team, ICU, and equipment are ready. If not, tell me to look for nearby hospitals.' });
    const brief = erBriefing(store.getState());
    expect(brief.endsWith(p.text)).toBe(true);
    expect(brief).toMatch(/^Incoming critical trauma patient: suspected fracture\. SpO2 85\. This hospital can take the patient — I recommend accepting\. Critical case/);
    expect(brief).not.toContain('Should I accept?');
    await vi.advanceTimersByTimeAsync(0); // the re-brief runs right after the update
    // Spoken on the ER screen after the confirmed vitals - a confirmed SpO2 < 90 now leads with
    // an urgent update (it used to reach the ER only inside the brief).
    expect(bot().some((t) => t.startsWith('Urgent update from the ambulance: SpO2 85 (crew, confirmed).') && t.endsWith(p.text))).toBe(true);
    expect(store.getState().erUpdates.some((u) => u.critical && u.text === 'SpO2 85 (crew, confirmed)')).toBe(true);
  });

  it('"not ready" reads the nearest better-equipped options without diverting; then "divert" goes to the first one', () => {
    const { store, emt, er, lastBot } = setup(['suspected_fracture']);
    emt.handleUtterance('SpO2 85, BP 100 by 70', 1);
    emt.handleUtterance('confirm', 1);
    er.handleUtterance('not ready', 1);
    expect(store.getState().destinationId).toBeNull();
    expect(store.getLocal().erOptions?.ids).toEqual(['ecity-trauma', 'hosur-burns-unit']);
    expect(lastBot()).toBe(
      'Nearest better-equipped option: Electronic City Trauma Centre, 5 more minutes. Divert, or keep same?',
    );
    er.handleUtterance('divert', 1);
    const s = store.getState();
    expect(s.destinationId).toBe('ecity-trauma'); // the option that was spoken first, even with no capability gap
    expect(routeLines(s, Date.now())?.stop2).toMatch(/DIVERTED → Electronic City Trauma Centre/);
    expect(routeMapModel(s, Date.now())?.hospital.id).toBe('ecity-trauma');
    expect(store.getLocal().erOptions).toBeNull();
  });

  it('Hindi and other phrasings; questions still go to Q&A', () => {
    const { store } = setup(['suspected_fracture']);
    const s = store.getState();
    for (const t of ['look for nearest hospitals', 'find a better hospital', 'check nearby hospitals', 'no bed', 'CT down', 'पास के अस्पताल देखो', 'दूसरा अस्पताल बताओ']) {
      expect(parseErCommand(t, s), t).toEqual({ type: 'find' });
    }
    expect(parseErCommand('Why should we divert?', s)).toBeNull();
    expect(parseErCommand('no bed, divert', s)).toMatchObject({ type: 'divert' });
  });

  it('every new spoken ER line keeps sentences within the speech limit, with at most one question', () => {
    const { store, emt } = setup();
    const texts = [erBriefing(store.getState()), hospitalOptionsReply(hospitalOptions(store.getState()))];
    emt.handleUtterance(TREND, 1);
    texts.push(erBriefing(store.getState()), erClosingPrompt(store.getState()).text);
    for (const t of texts) {
      for (const sentence of sentences(t)) expect(sentence.length, sentence).toBeLessThanOrEqual(MAX_SPOKEN_SENTENCE);
      expect((t.match(/\?/g) ?? []).length, t).toBeLessThanOrEqual(1);
    }
  });
});
