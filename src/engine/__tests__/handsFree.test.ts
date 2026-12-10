import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerClinicalQuestion, isQuestion } from '../../logic/clinicalQa';
import { parseAbcdeNotes, parseTrend } from '../../logic/vitals';
import { StoreCore } from '../../state/storeCore';
import { isLikelyEcho } from '../../voice/echoGuard';
import { isStopCommand, isUndo } from '../dashboardVoice';
import { BystanderEngine } from '../bystanderEngine';
import { DemoRunner } from '../demoRunner';
import { EmtEngine } from '../emtEngine';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup() {
  const store = new StoreCore(() => undefined);
  store.dispatch({ type: 'START', caseId: 'GH-HF' });
  const emt = new EmtEngine(store);
  const lastBot = () => [...store.getState().transcript].reverse().find((t) => t.speaker === 'bot')?.text;
  return { store, emt, lastBot };
}

describe('trend parser: always the CURRENT value', () => {
  it('"was X now Y" / "from X to Y" extract Y, never X', () => {
    expect(parseTrend('So the SpO2 is dropping rapidly, it was 90 now 80')).toEqual({ key: 'spo2', value: 80, previous: 90, trend: 'dropping' });
    expect(parseTrend('sats from 94 to 86')).toEqual({ key: 'spo2', value: 86, previous: 94, trend: 'dropping' });
    expect(parseTrend('BP falling, was 110 by 70 now 90 by 60')).toEqual({ key: 'sbp', value: 90, dbp: 60, previous: 110, trend: 'dropping' });
    expect(parseTrend('heart rate was 100 now 130')).toEqual({ key: 'hr', value: 130, previous: 100, trend: 'rising' });
    expect(parseTrend('SpO2 eighty and falling')).toMatchObject({ key: 'spo2', value: 80, trend: 'dropping' });
    expect(parseTrend('oxygen saturation dropped to 82')).toMatchObject({ key: 'spo2', value: 82 });
  });

  it('no direction, no vital, or only the earlier value -> null (never saved blind)', () => {
    expect(parseTrend('SpO2 90')).toBeNull();
    expect(parseTrend('BP 90 by 60')).toBeNull();
    expect(parseTrend('dropping fast')).toBeNull();
    expect(parseTrend('SpO2 dropping from 90')).toBeNull();
  });
});

describe('hands-free EMT: trend updates save instantly and alert the ER', () => {
  it('"So the SpO2 is dropping rapidly, it was 90 now 80"', () => {
    const { store, emt, lastBot } = setup();
    expect(store.getState().erAlert).toBeNull();
    emt.handleUtterance('So the SpO2 is dropping rapidly, it was 90 now 80', 0.95);
    const s = store.getState();
    expect(s.vitals.spo2).toBe(80);
    expect(s.trends.spo2).toBe('dropping');
    expect(s.pendingVitals).toEqual({}); // no read-back step for a trend
    expect(s.erUpdates[s.erUpdates.length - 1]).toMatchObject({ text: 'SpO2 80%, dropping (was 90)', critical: true });
    expect(s.erAlert).not.toBeNull();
    expect(lastBot()).toBe('SpO2 is now 80, marked dropping. Alerting the on-duty ER doctor now.');
    expect(s.transcript[s.transcript.length - 2]).toMatchObject({ speaker: 'emt', text: 'So the SpO2 is dropping rapidly, it was 90 now 80' });
  });

  it('"undo" restores the previous values', () => {
    const { store, emt, lastBot } = setup();
    emt.handleUtterance('SpO2 92', 1);
    emt.handleUtterance('confirm', 1);
    emt.handleUtterance('SpO2 falling, now 85', 1);
    expect(store.getState().vitals.spo2).toBe(85);
    emt.handleUtterance('undo', 1);
    expect(store.getState().vitals.spo2).toBe(92);
    expect(store.getState().trends.spo2).toBeUndefined();
    expect(lastBot()).toBe('Undone. Back to the previous values.');
  });

  it('a newer confirmed plain reading clears the old trend on that vital', () => {
    const { store, emt } = setup();
    emt.handleUtterance('SpO2 dropping, was 90 now 80', 1);
    expect(store.getState().trends.spo2).toBe('dropping');
    emt.handleUtterance('SpO2 95', 1);
    emt.handleUtterance('confirm', 1);
    expect(store.getState().vitals.spo2).toBe(95);
    expect(store.getState().trends.spo2).toBeUndefined();
  });

  it('plain dictation still needs "confirm"; BP / pulse / airway go through the read-back', () => {
    const { store, emt, lastBot } = setup();
    emt.handleUtterance('BP 90 by 60, pulse 130, airway clear', 1);
    expect(store.getState().vitals.sbp).toBeUndefined();
    expect(store.getState().pendingVitals).toMatchObject({ sbp: 90, dbp: 60, hr: 130, airway: 'Airway patent' });
    expect(lastBot()).toBe('Airway patent, BP 90 by 60, HR 130, confirm?');
    emt.handleUtterance('confirm', 1);
    expect(store.getState().vitals).toMatchObject({ sbp: 90, dbp: 60, hr: 130 });
  });

  it('ABCDE observations are noted directly: bleeding controlled, pupils; a GCS total is a saved value', () => {
    const { store, emt, lastBot } = setup();
    emt.handleUtterance('bleeding controlled', 1);
    expect(store.getState().abcdeNotes.C).toBe('Bleeding controlled');
    expect(lastBot()).toBe('Noted: bleeding controlled.');
    emt.handleUtterance('GCS 9, pupils equal and reactive', 1);
    expect(store.getState().abcdeNotes.D).toBe('Pupils equal and reactive');
    expect(store.getState().vitals.gcs).toBe(9); // triage and the GCS panel use the reported total
    expect(parseAbcdeNotes('GCS E2 V3 M4')).toEqual({}); // components go to the GCS parser
  });

  it('answers natural questions from live state; statements are not questions', () => {
    const { store, emt, lastBot } = setup();
    store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury'] });
    emt.handleUtterance("what's the ETA?", 1);
    expect(lastBot()).toMatch(/^About \d+ minutes? to /);
    emt.handleUtterance('which hospital are we going to?', 1);
    expect(lastBot()).toMatch(/It has no Neurosurgery/);
    expect(isQuestion('ambulance is two minutes away')).toBe(false);
    expect(answerClinicalQuestion('ambulance is two minutes away', store.getState(), 'emt')).toBeNull();
  });
});

describe('voice stop / mute and screen ownership', () => {
  it('stop commands are whole, short utterances only', () => {
    for (const t of ['stop', 'Stop listening.', 'mute', 'quiet', 'be quiet', 'okay stop', 'चुप रहो', 'रुक जाओ', 'chup raho']) expect(isStopCommand(t), t).toBe(true);
    for (const t of ['bleeding stopped', 'stop the bleeding', 'the bleeding has stopped now', 'SpO2 is dropping', '']) expect(isStopCommand(t), t).toBe(false);
    expect(isUndo('undo that')).toBe(true);
    expect(isUndo('undone bandage')).toBe(false);
    // The mic is paused while the assistant talks; a late echo of its line is dropped, a short "stop" never is.
    expect(isLikelyEcho('got it SpO2 80', 10_000, ['Got it — SpO2 80.'], 9_000, false)).toBe(true);
    expect(isLikelyEcho('stop', 10_000, ['Got it — SpO2 80.'], 9_000, false)).toBe(false);
  });

  it('"stop" pauses the assistant until the pill is tapped; "bleeding stopped" does not', () => {
    const { emt } = setup();
    emt.handleUtterance('bleeding stopped', 1);
    expect(emt.getSnapshot().paused).toBe(false);
    emt.handleUtterance('stop', 1);
    expect(emt.getSnapshot()).toMatchObject({ paused: true, on: false });
    expect(emt.pausedByVoice).toBe(true);
    emt.resume();
    expect(emt.getSnapshot().paused).toBe(false);
  });

  it('auto-listens on the EMT screen, releases the mic when leaving, and stays paused if the user paused it', async () => {
    const { store, emt } = setup();
    const setMic = vi.spyOn(emt, 'setMic');
    store.setLocal({ view: 'emt' });
    expect(setMic).not.toHaveBeenCalledWith(true); // next tick: after the bystander released its audio
    await vi.advanceTimersByTimeAsync(0);
    expect(setMic).toHaveBeenLastCalledWith(true);
    store.setLocal({ view: 'er' });
    expect(setMic).toHaveBeenLastCalledWith(false);

    emt.pauseByVoice();
    setMic.mockClear();
    store.setLocal({ view: 'emt' });
    await vi.advanceTimersByTimeAsync(0);
    expect(setMic).not.toHaveBeenCalledWith(true);
  });

  it('after a demo ends on the EMT screen, hands-free listening comes back on', async () => {
    const store = new StoreCore(() => undefined);
    const bystander = new BystanderEngine(store, { noiseGuard: null });
    const emt = new EmtEngine(store);
    const demo = new DemoRunner(store, bystander, emt);
    const setMic = vi.spyOn(emt, 'setMic');
    const run = demo.run('bleeding_biker');
    await vi.advanceTimersByTimeAsync(30_000);
    await run;
    expect(store.getLocal().view).toBe('emt');
    await vi.advanceTimersByTimeAsync(0);
    expect(setMic).toHaveBeenLastCalledWith(true);
    bystander.stopAll();
  });
});
