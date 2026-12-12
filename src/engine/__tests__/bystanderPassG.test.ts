import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LINES, STEP_CONFIRM, stepGapText } from '../../logic/firstAid';
import { isBreathingYes, isComingBack, unableReason } from '../../logic/keywords';
import { arrivalPlausible, stepCheckInDue, STEP_CHECKIN_SILENCE_MS } from '../../logic/stepCoach';
import { StoreCore } from '../../state/storeCore';
import { BystanderEngine } from '../bystanderEngine';

/**
 * Pass G - the airport recording (2:25 PM), Bystander tab:
 *  0:12 "108 आ गई एम्बुलेंस" (PA bleed) ended the call 12 s in, with the unit minutes away;
 *  steps moved on with no check that they were done, and a step the caller could not do
 *  ("कपड़ा नहीं है") never reached the crew; "आने लगी" needed repeating to stop CPR.
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup() {
  const store = new StoreCore(() => undefined);
  store.setLocal({ online: true, simulateOffline: false });
  const b = new BystanderEngine(store);
  const bots = () => store.getState().messages.filter((m) => m.from === 'bot').map((m) => m.text);
  return { store, b, bots, last: () => bots()[bots().length - 1] };
}
/** Into the coached steps with a bleeding step. */
function intoSteps(b: BystanderEngine) {
  void b.start({ demo: true });
  b.handleUtterance('बहुत खून बह रहा है, बेहोश है, साँस चल रही है', 0.9);
}

describe('phrases', () => {
  it('"आने लगी" stops CPR; "कपड़ा नहीं है" / "नहीं हो पा रहा" / "patient trapped" are a step the caller could not do', () => {
    for (const t of ['सांस आने लगी', 'saans aane lagi', 'साँस लौट आई']) expect(isBreathingYes(t), t).toBe(true);
    expect(isComingBack('आने लगी')).toBe(true);
    expect(isComingBack('नहीं आ रही')).toBe(false);
    expect(unableReason('कपड़ा नहीं है')).toBe('no cloth on scene');
    expect(unableReason('patient trapped hai')).toBe('patient trapped');
    expect(unableReason('नहीं हो पा रहा')).toBe('bystander unable');
    expect(unableReason("I can't do it")).toBe('bystander unable');
    expect(unableReason('हो गया')).toBeNull();
    expect(unableReason('मुझे डर लग रहा है')).toBeNull(); // fear gets reassurance, not a gap
  });
});

describe('step-by-step coaching with confirmation', () => {
  it('a bare "ठीक है" on a step asks whether it was done; "हाँ" then marks it done and moves on', () => {
    const { store, b, last } = setup();
    intoSteps(b);
    const s0 = store.getState();
    expect(s0.phase).toBe('steps');
    const step = s0.steps[s0.stepIndex];
    b.handleUtterance('ठीक है', 0.9);
    expect(store.getState().stepIndex).toBe(s0.stepIndex); // never advanced on "okay"
    expect(last()).toContain(STEP_CONFIRM[step.id as keyof typeof STEP_CONFIRM]!.roman);
    b.handleUtterance('हाँ', 0.9);
    const s1 = store.getState();
    expect(s1.stepIndex).toBe(s0.stepIndex + 1);
    expect(s1.bystanderStepStatus.find((g) => g.stepId === step.id)?.status).toBe('done');
    b.stopAll();
  });

  it('"कपड़ा नहीं है" on the bleeding step: calm reassurance, next safe step, and a gap the EMT sees', () => {
    const { store, b, last } = setup();
    intoSteps(b);
    // walk to the bleeding step
    for (let i = 0; i < 6 && store.getState().steps[store.getState().stepIndex]?.id !== 'bleeding'; i++) b.handleUtterance('हो गया', 0.9);
    expect(store.getState().steps[store.getState().stepIndex].id).toBe('bleeding');
    const idx = store.getState().stepIndex;
    b.handleUtterance('कपड़ा नहीं है', 0.9);
    const s = store.getState();
    expect(s.stepIndex).toBe(idx + 1);
    const gap = s.bystanderStepStatus.find((g) => g.stepId === 'bleeding')!;
    expect(gap).toMatchObject({ status: 'unable', reason: 'no cloth on scene' });
    expect(stepGapText(gap)).toBe('Bleeding pressure not applied — no cloth on scene');
    expect(last()).toContain(LINES.stepUnable.roman);
    b.stopAll();
  });

  it('safety override: "साँस नहीं आ रही" while a step confirmation is pending starts CPR at once', () => {
    const { store, b } = setup();
    intoSteps(b);
    b.handleUtterance('ठीक है', 0.9); // confirmation now pending
    b.handleUtterance('साँस नहीं आ रही', 0.9);
    expect(store.getState().phase).toBe('cpr');
    b.stopAll();
  });

  it('silence check-in: ~11 s of silence on a step asks about it once (not before, not on mute / CPR)', () => {
    const base = { phase: 'steps' as const, noiseFallback: false, stepId: 'head', lastActivityAt: 1_000, lastCheckInAt: 0, micOn: true, locked: false, suspended: false };
    expect(stepCheckInDue({ ...base, now: 1_000 + STEP_CHECKIN_SILENCE_MS - 1 })).toBe(false);
    expect(stepCheckInDue({ ...base, now: 1_000 + STEP_CHECKIN_SILENCE_MS })).toBe(true);
    expect(stepCheckInDue({ ...base, now: 20_000, micOn: false })).toBe(false);
    expect(stepCheckInDue({ ...base, now: 20_000, phase: 'cpr' })).toBe(false);
    expect(stepCheckInDue({ ...base, now: 20_000, locked: true })).toBe(false);
    expect(stepCheckInDue({ ...base, now: 20_000, lastCheckInAt: 15_000 })).toBe(false); // at most every 25 s

    const { store, b, last } = setup();
    intoSteps(b);
    store.dispatch({ type: 'SET_SMARTPHONE', available: true }); // link open: no SMS line due
    (b as unknown as { setSnap: (p: { on: boolean }) => void }).setSnap({ on: true });
    const step = store.getState().steps[store.getState().stepIndex];
    expect(b.checkInTick(Date.now() + 5_000)).toBe(false);
    expect(b.checkInTick(Date.now() + STEP_CHECKIN_SILENCE_MS + 10)).toBe(true);
    expect(last()).toContain(STEP_CONFIRM[step.id as keyof typeof STEP_CONFIRM]!.roman);
    expect(last()).toContain(LINES.stepCheckInTail.roman);
    b.stopAll();
  });
});

describe('fast CPR stop', () => {
  it('the FIRST "आने लगी" ends CPR', () => {
    const { store, b } = setup();
    void b.start({ demo: true });
    b.handleUtterance('साँस नहीं चल रही', 0.9);
    expect(store.getState().phase).toBe('cpr');
    b.handleUtterance('आने लगी', 0.9);
    expect(store.getState().phase).toBe('monitoring');
    b.stopAll();
  });
});

describe('arrival needs the live unit to be there', () => {
  it('"108 आ गई एम्बुलेंस" 12 s into a live call (unit minutes away) asks once; "हाँ" then hands off', async () => {
    const { store, b, last } = setup();
    void b.start();
    b.handleUtterance('सिल्क बोर्ड के पास', 0.9); // located: the unit is dispatched now
    await vi.advanceTimersByTimeAsync(12_000);
    expect(arrivalPlausible(store.getState(), Date.now())).toBe(false);
    b.handleUtterance('108 आ गई एम्बुलेंस', 0.9);
    expect(store.getState().handoffAt).toBeNull();
    expect(last()).toBe(LINES.arrivalCheck.roman);
    b.handleUtterance('हाँ', 0.9);
    expect(store.getState().handoffAt).not.toBeNull();
    b.stopAll();
  });

  it('a near / arrived unit (or no live telemetry) hands off at once', () => {
    const { store, b } = setup();
    void b.start({ demo: true });
    b.handleUtterance('एम्बुलेंस आ गई', 0.9);
    expect(store.getState().handoffAt).not.toBeNull();
    expect(arrivalPlausible({ ambulance: null }, Date.now())).toBe(true);
    b.stopAll();
  });
});
