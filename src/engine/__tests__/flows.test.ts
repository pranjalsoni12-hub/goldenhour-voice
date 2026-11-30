import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LINES, STEPS } from '../../logic/firstAid';
import { triageForState } from '../../logic/triage';
import { StoreCore } from '../../state/storeCore';
import type { AiReplier, AiResult } from '../../ai/chatClient';
import { BystanderEngine, lastBotText } from '../bystanderEngine';
import { DemoRunner } from '../demoRunner';
import { EMT_HINT, EmtEngine } from '../emtEngine';

/**
 * Headless end-to-end flows. In Node there is no SpeechSynthesis /
 * SpeechRecognition / BroadcastChannel window wiring, so speech resolves
 * instantly and the engines run purely on their deterministic rules.
 */
const last = <T,>(arr: T[]): T | undefined => arr[arr.length - 1];

function setup(ai?: AiReplier) {
  const store = new StoreCore(() => undefined);
  store.setLocal({ online: true, simulateOffline: false });
  const bystander = new BystanderEngine(store, { ai });
  const emt = new EmtEngine(store);
  const demo = new DemoRunner(store, bystander, emt);
  return { store, bystander, emt, demo };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Bleeding Biker demo', () => {
  it('runs intake → flags → steps → monitoring → EMT handoff (RED)', async () => {
    const { store, demo } = setup();
    const run = demo.run('bleeding_biker');
    await vi.advanceTimersByTimeAsync(30_000);
    await run;

    const s = store.getState();
    expect(s.started).toBe(true);
    expect(s.gps).toMatchObject({ lat: 23.2599, lng: 77.4126, source: 'fallback' });
    expect(s.flags).toEqual(expect.arrayContaining(['unconscious', 'helmet_on', 'severe_bleeding', 'suspected_head_injury']));
    expect(s.stepsGiven.map((g) => g.id)).toEqual(['safety', 'helmet', 'head', 'spine', 'bleeding', 'water', 'breathing_check', 'monitor']);
    expect(s.messages[0].text).toBe(LINES.callback.roman); // 108 call-back opens the thread
    expect(s.erAlert).toMatchObject({ mode: 'auto' }); // head injury auto-alerts the ER
    expect(s.erAlert?.reasons).toContain('Suspected head injury');
    expect(s.phase).toBe('monitoring');
    expect(s.breathing).toBe('yes');
    expect(s.messages.some((m) => m.kind === 'photo')).toBe(true);
    expect(s.arrivedAt).not.toBeNull();
    expect(s.vitals).toMatchObject({ spo2: 90, sbp: 95, dbp: 60, rr: 28, gcsE: 2, gcsV: 2, gcsM: 4, airway: 'C-collar on' });
    expect(s.pendingVitals).toEqual({});
    expect(triageForState(s).level).toBe('RED');
    expect(store.getLocal().view).toBe('emt');
  });
});

describe('CPR Mode demo', () => {
  it('enters CPR on "saans nahi" and stops on "saans aa gayi"', async () => {
    const { store, demo, bystander } = setup();
    void demo.run('cpr_mode');
    await vi.advanceTimersByTimeAsync(3_000);
    const s = store.getState();
    expect(s.phase).toBe('cpr');
    expect(s.flags).toContain('not_breathing');
    expect(s.breathing).toBe('no');

    bystander.reportBreathingReturned();
    expect(store.getState().phase).toBe('monitoring');
    bystander.stopAll();
  });
});

describe('Noisy Highway demo', () => {
  it('falls back to HAAN / NA on low confidence', async () => {
    const { store, demo, bystander } = setup();
    void demo.run('noisy_highway');
    await vi.advanceTimersByTimeAsync(3_000);
    let s = store.getState();
    expect(s.noiseFallback).toBe(true);
    expect(s.pendingQuestion).toBe('breathing');
    const lastBot = [...s.messages].reverse().find((m) => m.from === 'bot');
    expect(lastBot?.quickReplies).toBe(true);
    expect(lastBot?.text).toMatch(/^Shor zyada hai/);

    bystander.quickReply(true); // HAAN -> breathing, continue steps without the breathing check
    s = store.getState();
    expect(s.noiseFallback).toBe(false);
    expect(s.breathing).toBe('yes');
    expect(s.phase).toBe('steps');
    expect(s.steps.map((x) => x.id)).not.toContain('breathing_check');
    bystander.stopAll();
  });

  it('two silences also trigger the fallback', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleSilence();
    expect(store.getState().noiseFallback).toBe(false);
    bystander.handleSilence();
    expect(store.getState().noiseFallback).toBe(true);
    bystander.stopAll();
  });
});

describe('bystander rules', () => {
  it('asks "Kya khoon beh raha hai?" when nothing matched, and never auto-advances a step', async () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('pata nahi kya hua', 0);
    expect(store.getState().pendingQuestion).toBe('bleeding');
    expect(last(store.getState().messages)?.text).toBe('Kya khoon beh raha hai?');

    bystander.handleUtterance('haan', 0.9);
    let s = store.getState();
    expect(s.flags).toContain('severe_bleeding');
    expect(s.phase).toBe('steps');
    expect(s.steps[s.stepIndex].id).toBe('safety');

    await vi.advanceTimersByTimeAsync(60_000); // a full minute of silence while they act
    s = store.getState();
    expect(s.steps[s.stepIndex].id).toBe('safety');

    bystander.handleUtterance('next', 0.9); // only an explicit "ho gaya" / "kar diya" / "next" (or a tap) moves on
    s = store.getState();
    expect(s.steps[s.stepIndex].id).toBe('spine');
    bystander.advance('tap');
    s = store.getState();
    expect(s.steps[s.stepIndex].id).toBe('bleeding');
    bystander.stopAll();
  });

  it('treats confidence 0 as unknown, not noise', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('biker behosh hai', 0);
    expect(store.getState().noiseFallback).toBe(false);
    expect(store.getState().flags).toContain('unconscious');
    bystander.stopAll();
  });
});

describe('EMT rules', () => {
  it('rejects out-of-range values and keeps unconfirmed values out of triage', () => {
    const { store, bystander, emt } = setup();
    void bystander.start({ demo: true });
    emt.handleUtterance('SpO2 45', 0.9);
    expect(store.getState().pendingVitals).toEqual({});
    expect(last(store.getState().transcript)?.text).toBe('SpO2 45 out of range. Dobara boliye.');

    emt.handleUtterance('BP 80 by 50', 0.9);
    expect(store.getState().readback).toBe('BP 80 by 50, confirm?');
    expect(triageForState(store.getState()).level).toBe('YELLOW'); // grey value ignored
    emt.handleUtterance('haan', 0.9);
    expect(store.getState().vitals.sbp).toBe(80);
    expect(triageForState(store.getState()).level).toBe('RED');
    bystander.stopAll();
  });
});

describe('offline queue', () => {
  it('queues while offline and flushes when back online', () => {
    const { store, bystander } = setup();
    store.setLocal({ simulateOffline: true });
    void bystander.start({ demo: true });
    expect(store.getLocal().queued).toBeGreaterThan(0);
    store.setLocal({ simulateOffline: false });
    expect(store.getLocal().queued).toBe(0);
    bystander.stopAll();
  });
});

describe('head injury + off-script handling', () => {
  const botTexts = (store: StoreCore) => store.getState().messages.filter((m) => m.from === 'bot').map((m) => m.text);

  it('adds the IFRC head step and the head-injury flag from Devanagari speech', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('कान से खून आ रहा है', 0);
    const s = store.getState();
    expect(s.flags).toEqual(['suspected_head_injury']); // ear bleed is NOT "severe bleeding"
    expect(s.steps.map((x) => x.id)).toEqual(['safety', 'head', 'spine', 'water', 'breathing_check']);
    expect(s.erAlert?.mode).toBe('auto');
    bystander.stopAll();
  });

  it('answers a photo question without diagnosing and keeps the step', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('biker behosh hai', 0.9);
    const before = store.getState().stepIndex;
    bystander.handleUtterance('photo dekh ke batao kya lag raha hai', 0.9);
    expect(lastBotText(store.getState().messages)).toBe(LINES.photoAnswer.roman);
    expect(store.getState().stepIndex).toBe(before);
    bystander.stopAll();
  });

  it('explains how to check breathing (naak / kaise dekhu)', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('biker behosh hai', 0.9);
    bystander.handleUtterance('naak ke paas kaise dekhu?', 0.9);
    expect(lastBotText(store.getState().messages)).toBe(LINES.breathingHowTo.roman);
    bystander.stopAll();
  });

  it('acknowledges off-script speech and never posts the same bot bubble back-to-back', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('biker behosh hai', 0.9);
    bystander.handleUtterance('bahut bheed hai yahan', 0.9);
    bystander.handleUtterance('log video bana rahe hain', 0.9);
    bystander.handleUtterance('police abhi tak nahi aayi', 0.9);
    const texts = botTexts(store);
    expect(texts).toContain(LINES.ackStep.roman);
    expect(texts).toContain(LINES.ackStepAlt.roman);
    for (let i = 1; i < texts.length; i++) expect(texts[i]).not.toBe(texts[i - 1]);
    bystander.stopAll();
  });

  it('re-prompts the breathing question with a different bubble instead of repeating it', async () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('biker behosh hai', 0.9);
    for (let i = 0; i < 3; i++) bystander.handleUtterance('ho gaya', 0.9); // safety, spine, water -> breathing_check
    expect(lastBotText(store.getState().messages)).toBe(STEPS.breathing_check.roman);
    bystander.handleUtterance('ho gaya', 0.9);
    bystander.handleUtterance('pata nahi yaar dekh raha hoon', 0.9);
    bystander.handleUtterance('ho gaya', 0.9); // explicit re-ask (no timer any more)
    const texts = botTexts(store);
    for (let i = 1; i < texts.length; i++) expect(texts[i]).not.toBe(texts[i - 1]);
    expect(store.getState().pendingQuestion).toBe('breathing');
    bystander.stopAll();
  });

  it('does not spam the chat while monitoring (voice-only reminders)', async () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('haan, saans chal rahi hai', 0.9); // skip breathing check
    bystander.handleUtterance('ho gaya', 0.9);
    bystander.handleUtterance('ho gaya', 0.9);
    bystander.handleUtterance('ho gaya', 0.9);
    expect(store.getState().phase).toBe('monitoring');
    const count = store.getState().messages.length;
    await vi.advanceTimersByTimeAsync(180_000);
    expect(store.getState().messages.length).toBe(count);
    expect(store.getState().phaseStartedAt).not.toBeNull();
    bystander.stopAll();
  });
});

describe('EMT off-script feedback + ER pre-alert', () => {
  it('shows an inline hint for unparsed speech and clears it on a valid parse', () => {
    const { store, bystander, emt } = setup();
    void bystander.start({ demo: true });
    emt.handleUtterance('ambulance is two minutes away', 0.9);
    expect(emt.getSnapshot().hint).toBe(EMT_HINT);
    expect(last(store.getState().transcript)?.text).toBe(EMT_HINT);
    emt.handleUtterance('SpO2 96', 0.9);
    expect(emt.getSnapshot().hint).toBeNull();
    bystander.stopAll();
  });

  it('auto-alerts the ER when confirmed vitals make triage RED', () => {
    const { store, bystander, emt } = setup();
    void bystander.start({ demo: true });
    expect(store.getState().erAlert).toBeNull();
    emt.handleUtterance('BP 85 by 50', 0.9);
    expect(store.getState().erAlert).toBeNull(); // unconfirmed values never trigger it
    emt.handleUtterance('confirm', 0.9);
    expect(store.getState().erAlert).toMatchObject({ mode: 'auto', reasons: ['Triage RED: SBP 85 < 90'] });
    bystander.stopAll();
  });

  it('manual pre-alert and ETA adjustment', () => {
    const { store, bystander, emt } = setup();
    void bystander.start({ demo: true });
    emt.sendErAlert();
    const a = store.getState().erAlert!;
    expect(a.mode).toBe('manual');
    emt.adjustEta(5);
    expect(store.getState().erAlert!.etaAt).toBe(a.etaAt + 5 * 60_000);
    emt.sendErAlert(); // idempotent
    expect(store.getState().erAlert!.sentAt).toBe(a.sentAt);
    bystander.stopAll();
  });
});

describe('deterministic Hindi intents', () => {
  const lastBot = (store: StoreCore) => lastBotText(store.getState().messages);

  it('answers a hearing check in intake without jumping to the bleeding question', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('Hello? Sunai de raha hai?', 0.9);
    expect(lastBot(store)).toBe(LINES.hearingOk.roman);
    expect(store.getState().phase).toBe('intake');
    expect(store.getState().pendingQuestion).toBeNull();
    bystander.handleUtterance('क्या आवाज़ आ रही है', 0.9);
    expect(store.getState().phase).toBe('intake');
    bystander.stopAll();
  });

  it('answers a photo offer (Roman + Devanagari) with the camera instruction', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('biker behosh hai', 0.9);
    bystander.handleUtterance('photo bhej dun?', 0.9);
    expect(lastBot(store)).toBe(LINES.photoOffer.roman);
    expect(store.getState().steps[store.getState().stepIndex].id).toBe('safety'); // no step skipped
    bystander.handleUtterance('फ़ोटो भेजूं?', 0.9);
    expect(lastBot(store)).toBe(LINES.photoOffer.roman); // same answer, no duplicate bubble
    expect(store.getState().messages.filter((m) => m.text === LINES.photoOffer.roman)).toHaveLength(1);
    bystander.stopAll();
  });

  it('"kya karu" reads out the pinned card’s actual instruction', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('kaan se khoon aa raha hai', 0.9); // safety -> head
    bystander.handleUtterance('ho gaya', 0.9);
    expect(store.getState().steps[store.getState().stepIndex].id).toBe('head');
    bystander.handleUtterance('main sun nahi paya', 0.9); // off-script ack in between
    bystander.handleUtterance('ab kya karu?', 0.9);
    expect(lastBot(store)).toBe(STEPS.head.roman);
    bystander.handleUtterance('बताइए', 0.9);
    expect(store.getState().steps[store.getState().stepIndex].id).toBe('head');
    bystander.stopAll();
  });
});

describe('optional AI layer (stubbed)', () => {
  const stub = (impl: () => Promise<AiResult | null>): AiReplier & { calls: unknown[] } => {
    const calls: unknown[] = [];
    return { calls, status: () => 'on', ask: (req) => (calls.push(req), impl()) };
  };

  it('uses the AI reply (with incident memory) for generic off-script speech', async () => {
    const ai = stub(async () => ({ reply: 'Main samajh raha hoon. Abhi card wala step kariye, sir mat hilaaiye.', advanceStep: false }));
    const { store, bystander } = setup(ai);
    void bystander.start({ demo: true });
    bystander.handleUtterance('biker behosh hai aur sir mein chot hai', 0.9);
    bystander.handleUtterance('woh kuch bol raha hai shayad', 0.9);
    await vi.advanceTimersByTimeAsync(0);
    const m = last(store.getState().messages)!;
    expect(m).toMatchObject({ from: 'bot', source: 'ai' });
    expect(m.text).toContain('sir mat hilaaiye');
    const req = ai.calls[0] as { role: string; utterance: string; memoryContext: string };
    expect(req.role).toBe('bystander');
    const mem = JSON.parse(req.memoryContext);
    expect(mem.clinicalFactSheet.flags.map((f: { id: string }) => f.id)).toEqual(
      expect.arrayContaining(['unconscious', 'suspected_head_injury']),
    );
    // deterministic logic still ran first
    expect(store.getState().flags).toContain('suspected_head_injury');
    bystander.stopAll();
  });

  it('falls back to the deterministic ack when the AI fails', async () => {
    const { store, bystander } = setup(stub(async () => Promise.reject(new Error('down'))));
    void bystander.start({ demo: true });
    bystander.handleUtterance('biker behosh hai', 0.9);
    bystander.handleUtterance('woh kuch bol raha hai shayad', 0.9);
    await vi.advanceTimersByTimeAsync(0);
    expect(lastBotText(store.getState().messages)).toBe(LINES.ackStep.roman);
    bystander.stopAll();
  });

  it('never routes flags, intents or yes/no through the AI', () => {
    const ai = stub(async () => ({ reply: 'x', advanceStep: false }));
    const { bystander } = setup(ai);
    void bystander.start({ demo: true });
    bystander.handleUtterance('khoon beh raha hai', 0.9);
    bystander.handleUtterance('sunai de raha hai?', 0.9);
    bystander.handleUtterance('ho gaya', 0.9);
    expect(ai.calls).toHaveLength(0);
    bystander.stopAll();
  });

  it('drops a late AI reply once the bystander has spoken again', async () => {
    let resolve!: (v: AiResult) => void;
    const { store, bystander } = setup(stub(() => new Promise<AiResult>((r) => (resolve = r))));
    void bystander.start({ demo: true });
    bystander.handleUtterance('biker behosh hai', 0.9);
    bystander.handleUtterance('woh kuch bol raha hai shayad', 0.9);
    bystander.handleUtterance('ho gaya', 0.9);
    resolve({ reply: 'late reply', advanceStep: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().messages.some((m) => m.text === 'late reply')).toBe(false);
    expect(store.getState().steps[store.getState().stepIndex].id).toBe('spine'); // only the explicit "ho gaya" advanced
    bystander.stopAll();
  });

  it('advances the pinned card when the AI says advanceStep', async () => {
    const ai = stub(async () => ({ reply: 'Ji bilkul, bahut achha kiya. Ab agla kaam dekhiye.', advanceStep: true }));
    const { store, bystander } = setup(ai);
    void bystander.start({ demo: true });
    bystander.handleUtterance('biker behosh hai', 0.9);
    expect(store.getState().steps[store.getState().stepIndex].id).toBe('safety');
    bystander.handleUtterance('haan maine gaadiyon ko rok ke rakha hai side mein', 0.9);
    await vi.advanceTimersByTimeAsync(0);
    const s = store.getState();
    expect(s.steps[s.stepIndex].id).toBe('spine');
    const bots = s.messages.filter((m) => m.from === 'bot');
    expect(bots[bots.length - 2]).toMatchObject({ source: 'ai', text: 'Ji bilkul, bahut achha kiya. Ab agla kaam dekhiye.' });
    expect(bots[bots.length - 1].text).toBe(STEPS.spine.roman);
    bystander.stopAll();
  });

  it('never lets advanceStep skip the breathing yes/no question', async () => {
    const { store, bystander } = setup(stub(async () => ({ reply: 'Ji, dhyan se dekhiye.', advanceStep: true })));
    void bystander.start({ demo: true });
    bystander.handleUtterance('biker behosh hai', 0.9);
    for (let i = 0; i < 3; i++) bystander.handleUtterance('ho gaya', 0.9); // -> breathing_check
    bystander.handleUtterance('pata nahi bhai woh hil nahi raha', 0.9); // unsure -> how-to, not AI
    bystander.handleUtterance('main dekh raha hoon abhi', 0.9);
    await vi.advanceTimersByTimeAsync(0);
    const s = store.getState();
    expect(s.steps[s.stepIndex].id).toBe('breathing_check');
    expect(s.pendingQuestion).toBe('breathing');
    bystander.stopAll();
  });
});

describe('step advancement phrases (live-test fix)', () => {
  const stepId = (store: StoreCore) => store.getState().steps[store.getState().stepIndex].id;

  it('"kar di, ab aage bataiye" advances instead of re-reading step 1', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('biker behosh hai', 0.9);
    expect(stepId(store)).toBe('safety');
    bystander.handleUtterance('kar di, ab aage bataiye', 0.9);
    expect(stepId(store)).toBe('spine');
    expect(lastBotText(store.getState().messages)).toBe(STEPS.spine.roman);
    bystander.handleUtterance('आगे बताइए', 0.9);
    expect(stepId(store)).toBe('water');
    bystander.stopAll();
  });

  it('"kar dijiye" is not "done" - it still reads the card', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('biker behosh hai', 0.9);
    bystander.handleUtterance('kya kar dijiye bataiye', 0.9);
    expect(stepId(store)).toBe('safety');
    expect(lastBotText(store.getState().messages)).toBe(STEPS.safety.roman);
    bystander.stopAll();
  });

  it('"ho gaya, pair se khoon beh raha hai" inserts the bleeding step, then advances', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('biker behosh hai', 0.9); // safety, spine, water, breathing_check
    bystander.handleUtterance('ho gaya, pair se khoon beh raha hai', 0.9);
    const s = store.getState();
    expect(s.flags).toContain('severe_bleeding');
    expect(s.steps.map((x) => x.id)).toEqual(['safety', 'spine', 'bleeding', 'water', 'breathing_check']);
    expect(stepId(store)).toBe('spine');
    bystander.stopAll();
  });
});

