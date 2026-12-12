import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LINES, STEPS } from '../../logic/firstAid';
import { triageForState } from '../../logic/triage';
import { erBriefing } from '../../logic/erBrief';
import { buildHandoverReport } from '../../report/handoverReport';
import { StoreCore } from '../../state/storeCore';
import type { AiReplier, AiResult } from '../../ai/chatClient';
import { BystanderEngine, CHIP_TEXT, FALLBACK_GPS, highNoiseActive, lastBotText, shouldSpeakReminder } from '../bystanderEngine';
import { ACCIDENT_SITE } from '../../logic/geo';
import { DemoRunner } from '../demoRunner';
import { EMT_HINT, EmtEngine } from '../emtEngine';
import { metronome } from '../../voice/metronome';
import { audioReleaseCount } from '../../voice/audioOwner';
import { startLocated } from './callHelpers';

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
    expect(s.gps).toMatchObject({ lat: ACCIDENT_SITE.lat, lng: ACCIDENT_SITE.lng, source: 'fallback' });
    expect(FALLBACK_GPS).toEqual({ lat: 12.8452, lng: 77.6602 }); // the demo corridor's Stop 1
    expect(s.flags).toEqual(expect.arrayContaining(['unconscious', 'helmet_on', 'severe_bleeding', 'suspected_head_injury']));
    expect(s.stepsGiven.map((g) => g.id)).toEqual(['safety', 'helmet', 'head', 'spine', 'bleeding', 'water', 'breathing_check', 'monitor']);
    expect(s.messages.some((m) => m.text === LINES.callback.roman)).toBe(false); // no scripted pre-call message: live transcript only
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
  it('Red Cross order when nothing matched: response + breathing first, then "Kya khoon beh raha hai?"; never auto-advances', async () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('pata nahi kya hua', 0);
    expect(last(store.getState().messages)?.text).toBe(LINES.askResponse.roman);
    bystander.handleUtterance('haan', 0.9); // conscious: on to bleeding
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
    expect(last(store.getState().transcript)?.text).toBe('SpO2 45 out of range — say it again.');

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
    let texts = botTexts(store);
    // A plain remark right after the step was read: a short nudge, not "noted" + the whole step
    // again (the crowd question is answered and bridged back to the step).
    expect(texts[texts.length - 1]).toBe(LINES.keepGoing.roman);
    expect(texts).toContain(LINES.offCrowd.roman);
    expect(texts.filter((t) => t === LINES.ackStep.roman || t === LINES.ackStepAlt.roman)).toEqual([]);
    for (let i = 1; i < texts.length; i++) expect(texts[i]).not.toBe(texts[i - 1]);
    // 20 s later a remark gets one short ack and the step again (never a dead end).
    vi.setSystemTime(Date.now() + 21_000);
    bystander.handleUtterance('gaadi wala bhaag gaya', 0.9);
    texts = botTexts(store);
    expect(texts.slice(-2)).toEqual([expect.stringMatching(new RegExp(`^(${LINES.ackStep.roman}|${LINES.ackStepAlt.roman})$`)), STEPS.safety.roman]);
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
    void startLocated(bystander, store);
    store.dispatch({ type: 'SET_SMARTPHONE', available: true }); // link open: nothing left to ask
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
    // On screen: what is missing and how to say it. Spoken: short, once.
    expect(emt.getSnapshot().hint).toBe("Didn't catch a vital — still need Airway, RR and SpO2. Try saying Airway clear, RR 28, or SpO2 94.");
    expect(last(store.getState().transcript)?.text).toBe("Didn't catch a number — still need Airway, RR and SpO2.");
    const spokenMisses = () => store.getState().transcript.filter((t) => t.text.startsWith("Didn't catch")).length;
    emt.handleUtterance('the traffic is bad here', 0.9); // a second miss in a row: hint only, not said again
    expect(spokenMisses()).toBe(1);
    expect(emt.getSnapshot().hint).toMatch(/^Didn't catch a vital/);
    expect(EMT_HINT).toBe("Didn't catch a vital — try saying Airway clear, RR 28, Heartbeat 90, or GCS E1 V2 M4.");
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

  it('manual pre-alert; the ETA follows live 108 telemetry (manual nudges only without it)', () => {
    const { store, bystander, emt } = setup();
    void startLocated(bystander, store);
    emt.sendErAlert();
    const a = store.getState().erAlert!;
    expect(a.mode).toBe('manual');
    expect(a.etaAt).toBe(a.sentAt + store.getState().ambulance!.toHospital.etaSeconds * 1000);
    emt.adjustEta(5);
    expect(store.getState().erAlert!.etaAt).toBe(a.etaAt); // live telemetry wins
    emt.sendErAlert(); // idempotent
    expect(store.getState().erAlert!.sentAt).toBe(a.sentAt);
    bystander.stopAll();

    // A case with no simulated unit keeps the manual estimate controls.
    const b = setup();
    b.store.dispatch({ type: 'START', caseId: 'GH-NOAMB' });
    b.emt.sendErAlert();
    const before = b.store.getState().erAlert!.etaAt;
    b.emt.adjustEta(5);
    expect(b.store.getState().erAlert!.etaAt).toBe(before + 5 * 60_000);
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

  it('"kya karu" reads the pinned card; "ab kya karu" after a step moves on (never a word-for-word repeat)', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('kaan se khoon aa raha hai', 0.9); // injury first: head (safety folded in)
    expect(store.getState().steps[store.getState().stepIndex].id).toBe('head');
    bystander.handleUtterance('main sun nahi paya', 0.9); // off-script ack in between
    bystander.handleUtterance('kya karu?', 0.9);
    expect(lastBot(store)).toBe(STEPS.head.roman);
    bystander.handleUtterance('ab kya karu?', 0.9);
    expect(store.getState().steps[store.getState().stepIndex].id).toBe('spine');
    expect(lastBot(store)).toBe(STEPS.spine.roman);
    bystander.stopAll();
  });
});

describe('AI on: every conversational turn goes to /api/chat (stubbed)', () => {
  type Req = { utterance: string; role: string; memoryContext: string };
  const r = (reply: string, extra: Partial<AiResult> = {}): AiResult => ({ reply, advanceStep: false, startSteps: false, ...extra });
  /** Stub dispatcher: answers from a queue (or a function), records every request. */
  const stub = (answer: AiResult | null | ((req: Req) => AiResult | null | Promise<AiResult | null>)) => {
    const calls: Req[] = [];
    const ai: AiReplier = {
      status: () => 'on',
      ask: async (req) => {
        calls.push(req);
        return typeof answer === 'function' ? answer(req) : answer;
      },
    };
    return { ai, calls };
  };
  const botTexts = (store: StoreCore) => store.getState().messages.filter((m) => m.from === 'bot').map((m) => m.text);
  const turn = async (bystander: BystanderEngine, text: string) => {
    bystander.handleUtterance(text, 0.9);
    await vi.advanceTimersByTimeAsync(0);
  };

  it('live-call scenario: hearing check → frustration → ear bleeding → "kar di, aage bataiye"', async () => {
    const replies = [
      r('हाँ जी, मैं आपको बिल्कुल साफ़ सुन और समझ रही हूँ। बताइए, उन्हें क्या हुआ है?'),
      r('माफ़ कीजिए, मैं आपकी ही बात सुन रही हूँ, घबराइए मत। बस इतना बताइए, क्या वो होश में हैं?'),
      r('जी, कान से खून को रोकिए मत और कुछ मत ठूँसिए, सिर-गर्दन बिल्कुल मत हिलाइए।', { startSteps: true }),
    ];
    const { ai, calls } = stub(() => replies.shift() ?? null);
    const { store, bystander } = setup(ai);
    void bystander.start({ demo: true });

    // Turn 1 - just checking the line: AI answers; NO scripted bleeding dump, NO step 1.
    await turn(bystander, 'क्या आपको मैं समझ आ रहा हूं');
    let s = store.getState();
    expect(last(s.messages)).toMatchObject({ from: 'bot', source: 'ai', text: expect.stringContaining('साफ़ सुन और समझ रही हूँ') });
    expect(botTexts(store)).not.toContain(LINES.askBleeding.roman);
    expect(botTexts(store)).not.toContain(STEPS.safety.roman);
    expect(s.phase).toBe('intake');
    expect(s.steps).toHaveLength(0);

    // Turn 2 - "answer me first": answered directly, still intake (no "Pehle traffic dekhiye").
    await turn(bystander, 'आप पहले मेरी बात का तो जवाब दो');
    s = store.getState();
    expect(last(s.messages)).toMatchObject({ source: 'ai', text: expect.stringContaining('घबराइए मत') });
    expect(s.phase).toBe('intake');
    expect(botTexts(store)).not.toContain(STEPS.safety.roman);

    // Turn 3 - injury report: flags and Step 1 apply locally BEFORE the AI answers; the AI's own
    // words (told the step as plannedInstruction) are what is said, not the scripted step line.
    bystander.handleUtterance('कान से खून निकल रहा है', 0.9);
    expect(store.getState().flags).toEqual(['suspected_head_injury']); // deterministic, synchronous
    expect(store.getState().erAlert).toMatchObject({ mode: 'auto' }); // ER pre-alert, also local
    expect(store.getState().phase).toBe('steps'); // state moved on at once
    await vi.advanceTimersByTimeAsync(0);
    s = store.getState();
    // Ear bleeding = head-injury sign; it must NEVER add the "press cloth on the bleeding" step.
    expect(s.flags).not.toContain('severe_bleeding');
    expect(s.steps.map((x) => x.id)).not.toContain('bleeding');
    expect(last(s.messages)).toMatchObject({ from: 'bot', source: 'ai' });
    expect(botTexts(store)).not.toContain(STEPS.safety.roman);
    // The AI talked about the head / ear bleeding: the pinned card follows the voice (it showed
    // "Pehle traffic dekhiye" while the voice said "सिर-गर्दन मत हिलाइए" in a live test).
    expect(s.steps[s.stepIndex].id).toBe('head');
    expect(s.steps.map((x) => x.id)).toContain('safety'); // folded into one clause, not dropped
    expect(s.stepsGiven.map((g) => g.id)).toContain('safety');
    expect(JSON.parse(calls[2].memoryContext).clinicalFactSheet.flags).toEqual([{ id: 'suspected_head_injury', label: 'Suspected head injury' }]);
    const planned = (calls[2] as unknown as { context: { plannedInstruction: string } }).context.plannedInstruction;
    expect(planned).toContain('सड़क से हटकर सुरक्षित रहिए।');
    expect(planned).toContain(STEPS.head.dev);
    expect(planned).not.toContain(STEPS.safety.dev); // no separate "traffic" card first

    // Turn 4 - "kar di, ab aage bataiye": a step completion is scripted (zero-LLM fast path) -
    // the step advances and the next one is spoken at once, the AI is not asked.
    await turn(bystander, 'कर दी अब आगे बताइए');
    s = store.getState();
    expect(s.steps[s.stepIndex].id).toBe('spine');
    expect(lastBotText(s.messages)).toBe(STEPS.spine.roman);
    expect(calls).toHaveLength(3);
    bystander.stopAll();
  });

  it('bare "haan" answers to the intake questions change state locally (Red Cross order: response, then bleeding); the AI words them', async () => {
    const words = ['जी, मैं सुन रही हूँ। क्या मरीज़ होश में है?', 'अच्छा। क्या कहीं से खून बह रहा है?', 'ठीक है, पहले ट्रैफ़िक से बचकर रहिए।'];
    let n = 0;
    // A different reply each turn: the same words twice in a row are rejected (never a loop).
    const { ai, calls } = stub(() => r(words[n++ % words.length]));
    const { store, bystander } = setup(ai);
    void bystander.start({ demo: true });
    store.dispatch({ type: 'SET_SMARTPHONE', available: true }); // link already open: no SMS line in between
    await turn(bystander, 'एक्सीडेंट हुआ है जल्दी आइए');
    await turn(bystander, 'haan'); // conscious -> the bleeding question
    expect(store.getState().pendingQuestion).toBe('bleeding');
    await turn(bystander, 'haan');
    const s = store.getState();
    expect(s.flags).toContain('severe_bleeding');
    expect(s.phase).toBe('steps');
    expect(calls).toHaveLength(3);
    expect(last(s.messages.filter((m) => m.from === 'bot'))).toMatchObject({ source: 'ai' });
    bystander.stopAll();
  });

  it('a long sentence containing "na" is not a NO to the bleeding question', async () => {
    const { ai } = stub(r('जी ज़रूर, मैं बता रही हूँ।'));
    const { store, bystander } = setup(ai);
    void bystander.start({ demo: true });
    await turn(bystander, 'sunai de raha hai?');
    await turn(bystander, 'aap mujhe pehle bataiye na ki main kya karun');
    expect(store.getState().phase).toBe('intake');
    bystander.stopAll();
  });

  it('startSteps from the AI begins first aid without any flag', async () => {
    const { ai } = stub(r('जी, मैं समझ गई। मैं एक-एक काम बताती हूँ।', { startSteps: true }));
    const { store, bystander } = setup(ai);
    void bystander.start({ demo: true });
    await turn(bystander, 'ek aadmi bike se gir gaya hai road pe pada hai');
    expect(store.getState().phase).toBe('steps');
    expect(store.getState().steps[0].id).toBe('safety');
    expect(lastBotText(store.getState().messages)).toBe('जी, मैं समझ गई। मैं एक-एक काम बताती हूँ।');
    bystander.stopAll();
  });

  it('answers questions during steps and can advance with advanceStep', async () => {
    const answers = [r('जी, घबराइए मत, मैं साथ हूँ।'), r('जी बिल्कुल, सही किया। अब अगला काम।', { advanceStep: true })];
    const { ai } = stub(() => answers.shift() ?? r('जी।'));
    const { store, bystander } = setup(ai);
    void bystander.start({ demo: true });
    bystander.handleUtterance('biker behosh hai', 0.9); // intake + flags -> AI reply, then steps
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().steps[store.getState().stepIndex].id).toBe('safety');
    await turn(bystander, 'maine gaadiyon ko side mein rukwa diya hai');
    const s = store.getState();
    expect(s.steps[s.stepIndex].id).toBe('spine');
    expect(lastBotText(s.messages)).toBe('जी बिल्कुल, सही किया। अब अगला काम।');
    bystander.stopAll();
  });

  it('CPR, step completion and breathing answers change state locally and at once; a reply that fails the checks is replaced by the script', async () => {
    const { ai, calls } = stub(r('x')); // Roman text: fails the Devanagari check every time
    const { store, bystander } = setup(ai);
    void bystander.start({ demo: true });
    await turn(bystander, 'biker behosh hai');
    bystander.handleUtterance('ho gaya', 0.9);
    expect(store.getState().stepIndex).toBe(1); // before any AI answer
    await vi.advanceTimersByTimeAsync(0);
    await turn(bystander, 'kar di');
    await turn(bystander, 'agla');
    expect(store.getState().steps[store.getState().stepIndex].id).toBe('breathing_check');
    bystander.handleUtterance('haan saans chal rahi hai', 0.9);
    expect(store.getState().phase).toBe('monitoring');
    await vi.advanceTimersByTimeAsync(0);
    bystander.handleUtterance('ab saans nahi chal rahi', 0.9);
    expect(store.getState().phase).toBe('cpr'); // 0 ms: metronome + count, no network wait
    expect(metronome.running).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    // Only the open intake description went to the AI: step completions, the breathing answer and
    // "saans nahi" are scripted turns (zero-LLM fast path).
    expect(calls).toHaveLength(1);
    expect(store.getState().messages.some((m) => m.text === 'x')).toBe(false); // never spoken or shown
    expect(lastBotText(store.getState().messages)).not.toBe('x');
    bystander.stopAll();
  });

  it('falls back to the deterministic answer when the AI fails (and still starts steps)', async () => {
    const { ai } = stub(async () => Promise.reject(new Error('down')));
    const { store, bystander } = setup(ai);
    void bystander.start({ demo: true });
    await turn(bystander, 'sunai de raha hai?');
    expect(lastBotText(store.getState().messages)).toBe(LINES.hearingOk.roman);
    await turn(bystander, 'biker behosh hai');
    expect(store.getState().steps[store.getState().stepIndex].id).toBe('safety');
    await turn(bystander, 'woh kuch bol raha hai shayad');
    // Scripted fallback: the step was read moments ago, so a short human nudge (never a dead end).
    expect(lastBotText(store.getState().messages)).toBe(LINES.keepGoing.roman);
    vi.setSystemTime(Date.now() + 21_000);
    await turn(bystander, 'woh kuch bol raha hai shayad');
    const texts = botTexts(store);
    expect(texts[texts.length - 2]).toBe(LINES.ackStep.roman);
    expect(lastBotText(store.getState().messages)).toBe(STEPS.safety.roman);
    expect(store.getState().messages.some((m) => m.source === 'ai')).toBe(false);
    bystander.stopAll();
  });

  it('drops a late AI reply once the bystander has spoken again, but keeps the step transition', async () => {
    const resolvers: Array<(v: AiResult) => void> = [];
    const { ai } = stub(() => new Promise<AiResult>((res) => resolvers.push(res)));
    const { store, bystander } = setup(ai);
    void bystander.start({ demo: true });
    bystander.handleUtterance('biker behosh hai', 0.9); // waiting on AI
    bystander.handleUtterance('jaldi bataiye', 0.9); // newer turn
    resolvers[0](r('late reply'));
    await vi.advanceTimersByTimeAsync(0);
    const s = store.getState();
    expect(s.messages.some((m) => m.text === 'late reply')).toBe(false);
    expect(s.phase).toBe('steps'); // injury flags still start first aid
    bystander.stopAll();
  });

  it('never lets advanceStep skip the breathing yes/no question', async () => {
    const { ai } = stub(r('जी, ध्यान से देखिए।', { advanceStep: true }));
    const { store, bystander } = setup(ai);
    void bystander.start({ demo: true });
    await turn(bystander, 'biker behosh hai');
    for (let i = 0; i < 3; i++) await turn(bystander, 'ho gaya'); // -> breathing_check
    await turn(bystander, 'main dekh raha hoon abhi');
    const s = store.getState();
    expect(s.steps[s.stepIndex].id).toBe('breathing_check');
    expect(s.pendingQuestion).toBe('breathing');
    bystander.stopAll();
  });
});

describe('step advancement phrases (live-test fix)', () => {
  it('zero-key (AI off): the same 4 live turns stay fully deterministic', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('क्या आपको मैं समझ आ रहा हूं', 0.9);
    expect(lastBotText(store.getState().messages)).toBe(LINES.hearingOk.roman);
    bystander.handleUtterance('आप पहले मेरी बात का तो जवाब दो', 0.9);
    expect(lastBotText(store.getState().messages)).toBe(LINES.askResponse.roman); // Red Cross: response first
    bystander.handleUtterance('कान से खून निकल रहा है', 0.9);
    let s = store.getState();
    expect(s.flags).toEqual(['suspected_head_injury']);
    expect(s.steps[s.stepIndex].id).toBe('head'); // the injury is coached first
    bystander.handleUtterance('कर दी अब आगे बताइए', 0.9);
    s = store.getState();
    expect(s.steps[s.stepIndex].id).toBe('spine');
    bystander.stopAll();
  });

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

describe('EMT voice fluency + ambulance photos', () => {
  it('after confirm, proactively says which ABCDE items are still missing', () => {
    const { store, bystander, emt } = setup();
    void bystander.start({ demo: true });
    emt.handleUtterance('SpO2 90, BP 95 by 60', 0.9);
    emt.handleUtterance('confirm', 0.9);
    expect(last(store.getState().transcript)?.text).toBe('Saved. Still need: Airway, RR, and GCS.');
    emt.handleUtterance('airway clear, heartbeat 96, RR 28, eyes open to pain', 0.9);
    emt.handleUtterance('haan', 0.9);
    expect(store.getState().vitals).toMatchObject({ hr: 96, rr: 28, gcsE: 2, airway: 'Airway patent' });
    expect(last(store.getState().transcript)?.text).toBe('Saved. Still need: GCS Verbal and Motor.');
    // GCS is saved at once (an observation, "undo" corrects it) - no read-back round-trip.
    emt.handleUtterance('karah raha hai, haath nahi chal raha', 0.9);
    expect(store.getState().vitals).toMatchObject({ gcsV: 2, gcsM: 1 });
    expect(last(store.getState().transcript)?.text).toBe('GCS V2 M1, total 5 — saved; 8 or below, protect the airway. Say undo to correct.');
    bystander.stopAll();
  });

  it('adds an EMT scene photo that syncs to the shared state but stays out of the WhatsApp chat', async () => {
    const { store, bystander, emt } = setup();
    void bystander.start({ demo: true });
    const before = store.getState().messages.length;
    expect(await emt.addScenePhoto(null)).toBe(true); // null -> demo image (no camera)
    const s = store.getState();
    expect(s.scenePhotos).toEqual([expect.objectContaining({ tag: 'scene', dataUrl: expect.stringMatching(/^data:image\//) })]);
    expect(s.messages).toHaveLength(before); // never in the companion feed
    expect(last(s.transcript)).toMatchObject({ speaker: 'emt', text: '[EMT scene photo]' });
    expect(lastBotText(s.messages)).not.toBeNull();
    bystander.stopAll();
  });

  it('ignores EMT photos before a case starts', async () => {
    const { store, emt } = setup();
    expect(await emt.addScenePhoto(null)).toBe(false);
    expect(store.getState().scenePhotos).toHaveLength(0);
  });
});

describe('CPR from monitoring + quiet reminders', () => {
  const toMonitoring = (bystander: BystanderEngine) => {
    void bystander.start({ demo: true });
    bystander.handleUtterance('haan, saans chal rahi hai', 0.9); // breathing known -> no breathing check
    for (let i = 0; i < 3; i++) bystander.handleUtterance('ho gaya', 0.9);
  };

  it('"saans nahi aa rahi" during monitoring restarts CPR (Roman + Devanagari)', () => {
    for (const phrase of ['saans nahi aa rahi', 'सांस नहीं आ रही']) {
      const { store, bystander } = setup();
      toMonitoring(bystander);
      expect(store.getState().phase).toBe('monitoring');
      bystander.handleUtterance(phrase, 0.9);
      expect(store.getState().phase).toBe('cpr');
      expect(store.getState().breathing).toBe('no');
      bystander.stopAll();
    }
  });

  it('restarts CPR even from a low-confidence (noisy) utterance', () => {
    const { store, bystander } = setup();
    toMonitoring(bystander);
    bystander.handleUtterance('saans nahi aa rahi', 0.4);
    expect(store.getState().phase).toBe('cpr');
    expect(store.getState().noiseFallback).toBe(false);
    bystander.stopAll();
  });

  it('with the AI on, CPR from monitoring never waits for the AI', async () => {
    const calls: unknown[] = [];
    const ai: AiReplier = { status: () => 'on', ask: async (req) => (calls.push(req), null) };
    const { store, bystander } = setup(ai);
    toMonitoring(bystander);
    await vi.advanceTimersByTimeAsync(0);
    bystander.handleUtterance('ab saans nahi aa rahi', 0.9);
    expect(store.getState().phase).toBe('cpr'); // synchronous, before the AI is even asked to word it
    expect(metronome.running).toBe(true);
    expect(bystander.cprCoaching).toBe(true);
    bystander.stopAll();
  });

  it('the monitoring reminder stays silent on the EMT view and when the mic is muted', async () => {
    const { store, bystander } = setup();
    toMonitoring(bystander);
    store.setLocal({ view: 'emt' });
    await vi.advanceTimersByTimeAsync(180_000);
    store.setLocal({ view: 'bystander' }); // mic is off in tests (no SpeechRecognition)
    await vi.advanceTimersByTimeAsync(180_000);
    expect(store.getState().phase).toBe('monitoring');
    expect(bystander.remindersSpoken).toBe(0);
    bystander.stopAll();
  });

  it('shouldSpeakReminder truth table', () => {
    expect(shouldSpeakReminder({ view: 'bystander', micOn: true })).toBe(true);
    expect(shouldSpeakReminder({ view: 'bystander', micOn: false })).toBe(false);
    expect(shouldSpeakReminder({ view: 'emt', micOn: true })).toBe(false);
    expect(shouldSpeakReminder({ view: 'er', micOn: true })).toBe(false);
  });
});


describe('screen ownership: strict bystander audio teardown', () => {
  it('switching to the EMT view mid-CPR stops the count, metronome and mic; returning resumes CPR', async () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('saans nahi chal rahi', 0.9);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().phase).toBe('cpr');
    expect(bystander.cprCoaching).toBe(true);
    expect(metronome.running).toBe(true);
    const released = audioReleaseCount();

    store.setLocal({ view: 'emt' });
    expect(audioReleaseCount()).toBe(released + 1);
    expect(metronome.running).toBe(false);
    expect(bystander.getSnapshot().on).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(bystander.cprCoaching).toBe(false);
    expect(store.getState().phase).toBe('cpr'); // clinical state is untouched

    store.setLocal({ view: 'bystander' });
    await vi.advanceTimersByTimeAsync(0);
    expect(bystander.cprCoaching).toBe(true);
    expect(metronome.running).toBe(true);
    bystander.stopAll();
  });

  it('a CPR start that happens while the ER screen is shown waits for the bystander screen', async () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    store.setLocal({ view: 'er' });
    bystander.startCpr();
    expect(store.getState().phase).toBe('cpr');
    expect(metronome.running).toBe(false);
    expect(bystander.cprCoaching).toBe(false);
    store.setLocal({ view: 'bystander' });
    await vi.advanceTimersByTimeAsync(0);
    expect(bystander.cprCoaching).toBe(true);
    bystander.stopAll();
  });
});

describe('terminal handoff', () => {
  const close = LINES.handoffClose.roman;

  for (const phrase of ['ambulance aa gayi', 'एम्बुलेंस आ गई', 'doctor aa gaye', 'handoff done', 'एम्बुलेंस आ गई है', 'आ गई एंबुलेंस', 'गाड़ी आ गई', 'ambulance is here', 'ambulance arrived']) {
    it(`"${phrase}" locks the case, says one closing line, then releases audio`, async () => {
      const { store, bystander } = setup();
      void bystander.start({ demo: true });
      bystander.handleUtterance('saans nahi chal rahi', 0.9);
      expect(store.getState().phase).toBe('cpr');
      const released = audioReleaseCount();

      bystander.handleUtterance(phrase, 0.9);
      const s = store.getState();
      expect(s.handoffAt).not.toBeNull();
      expect(s.handoffBy).toBe('bystander');
      expect(bystander.locked).toBe(true);
      expect(metronome.running).toBe(false);
      expect(bystander.cprCoaching).toBe(false);
      expect(s.messages.filter((m) => m.text === close)).toHaveLength(1);
      await bystander.whenHandoffDone();
      expect(audioReleaseCount()).toBe(released + 1);
      bystander.stopAll();
    });
  }

  it('also locks at low confidence (road noise), and "aa rahi hai" (on its way) does not', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('ambulance aa rahi hai', 0.9);
    expect(store.getState().handoffAt).toBeNull();
    bystander.handleUtterance('ambulance aa gayi', 0.3);
    expect(store.getState().handoffAt).not.toBeNull();
    expect(store.getState().noiseFallback).toBe(false);
    bystander.stopAll();
  });

  it('after handoff the bystander side is inert: no CPR, no mic, no reminders, no new bot lines', async () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('behosh hai', 0.9);
    bystander.quickReply(true); // breathing -> monitoring path
    bystander.handleUtterance('ambulance aa gayi', 0.9);
    const before = store.getState().messages.length;

    bystander.handleUtterance('saans nahi chal rahi', 0.9);
    bystander.startCpr();
    bystander.handleSilence();
    bystander.handleSilence();
    bystander.setMic(true);
    await vi.advanceTimersByTimeAsync(180_000);

    const s = store.getState();
    expect(s.phase).not.toBe('cpr');
    expect(s.noiseFallback).toBe(false);
    expect(bystander.getSnapshot().on).toBe(false);
    expect(bystander.remindersSpoken).toBe(0);
    expect(s.messages.length).toBe(before); // utterances after handoff are ignored entirely
    expect(shouldSpeakReminder({ view: 'bystander', micOn: true, locked: true })).toBe(false);
    bystander.stopAll();
  });

  it('arrival confirmed by the EMT (any tab) locks the bystander too, with a single closing line', async () => {
    const { store, bystander, emt } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('saans nahi chal rahi', 0.9);
    emt.markArrived();
    emt.markArrived();
    const s = store.getState();
    expect(s.handoffBy).toBe('emt');
    expect(s.arrivedAt).not.toBeNull();
    expect(bystander.locked).toBe(true);
    expect(bystander.cprCoaching).toBe(false);
    expect(s.messages.filter((m) => m.text === LINES.handoffClose.roman)).toHaveLength(1);
    await bystander.whenHandoffDone();
    bystander.stopAll();
  });

  it('a new case clears the lock', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('ambulance aa gayi', 0.9);
    void bystander.start({ demo: true });
    expect(store.getState().handoffAt).toBeNull();
    expect(bystander.locked).toBe(false);
    bystander.stopAll();
  });
});

describe('High-Noise Mode one-tap chips', () => {
  it('"साँस नहीं चल रही" starts CPR and is logged as the bystander line', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.chip('not_breathing');
    const s = store.getState();
    expect(s.phase).toBe('cpr');
    expect(s.flags).toContain('not_breathing');
    expect(s.messages.some((m) => m.from === 'bystander' && m.text === CHIP_TEXT.not_breathing)).toBe(true);
    bystander.stopAll();
  });

  it('"खून बह रहा है" flags bleeding and moves intake straight into steps (with the pressure step)', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.chip('bleeding');
    const s = store.getState();
    expect(s.flags).toContain('severe_bleeding');
    expect(s.phase).toBe('steps');
    expect(s.steps.map((x) => x.id)).toContain('bleeding');
    bystander.stopAll();
  });

  it('"खून बह रहा है" during monitoring says the pressure step; during CPR it only flags', async () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.quickReply(true);
    for (let i = 0; i < 8 && store.getState().phase === 'steps'; i++) bystander.advance('tap');
    expect(store.getState().phase).toBe('monitoring');
    bystander.chip('bleeding');
    expect(lastBotText(store.getState().messages)).toBe(STEPS.bleeding.roman);

    bystander.chip('not_breathing');
    const before = store.getState().messages.length;
    bystander.chip('bleeding');
    expect(store.getState().phase).toBe('cpr');
    expect(store.getState().messages.length).toBe(before + 1); // only the bystander's chip line
    bystander.stopAll();
  });

  it('"एम्बुलेंस आ गई" hands off', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.chip('arrived');
    expect(store.getState().handoffAt).not.toBeNull();
    bystander.chip('not_breathing'); // inert after handoff
    expect(store.getState().phase).not.toBe('cpr');
    bystander.stopAll();
  });

  it('High-Noise Mode shows for auto-detected noise or the Road Noise Test toggle', () => {
    expect(highNoiseActive({ highNoise: false, noiseTest: false })).toBe(false);
    expect(highNoiseActive({ highNoise: true, noiseTest: false })).toBe(true);
    expect(highNoiseActive({ highNoise: false, noiseTest: true })).toBe(true);
  });

  it('the noise guard starts with the mic and stops on mute, screen switch and handoff', async () => {
    const calls: string[] = [];
    const guard = {
      start: async () => void calls.push('start'),
      stop: () => void calls.push('stop'),
      vadSpeech: () => null,
    };
    const store = new StoreCore(() => undefined);
    const bystander = new BystanderEngine(store, { noiseGuard: guard });
    void bystander.start({ demo: true });
    // No SpeechRecognition in Node, so setMic(true) bails out before starting the guard.
    bystander.setMic(false);
    expect(calls).toEqual(['stop']);
    store.setLocal({ highNoise: true });
    store.setLocal({ view: 'emt' });
    expect(calls).toEqual(['stop', 'stop']);
    expect(store.getLocal().highNoise).toBe(false);
    bystander.stopAll();
  });
});

describe('visual guides pushed with the voice', () => {
  const guides = (store: StoreCore) => store.getState().messages.filter((m) => m.kind === 'guide').map((m) => m.guide);

  it('CPR: the guide card is pushed once and its announcement opens the coaching', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('saans nahi chal rahi', 0.9);
    expect(guides(store)).toEqual(['cpr']);
    expect(lastBotText(store.getState().messages)).toBe(LINES.guideCpr.roman);
    bystander.reportBreathingReturned();
    bystander.handleUtterance('phir se saans nahi chal rahi', 0.9);
    expect(store.getState().phase).toBe('cpr');
    // Re-arrest: a new round of CPR, so the quick-visual card is posted again (once per round).
    expect(guides(store)).toEqual(['cpr', 'cpr']);
    expect(store.getState().flags).not.toContain('breathing_restored');
    expect(store.getState().erUpdates.some((u) => u.critical && /Re-arrest/.test(u.text))).toBe(true);
    bystander.stopAll();
  });

  it('BLEEDING: pushed with the pressure step, and from the monitoring chip - once', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('pair se khoon beh raha hai', 0.9);
    for (let i = 0; i < 8 && store.getState().steps[store.getState().stepIndex]?.id !== 'bleeding'; i++) bystander.advance('tap');
    expect(store.getState().steps[store.getState().stepIndex]?.id).toBe('bleeding');
    expect(guides(store)).toEqual(['bleeding']);
    bystander.chip('bleeding');
    expect(guides(store)).toEqual(['bleeding']);
    bystander.stopAll();
  });

  it('RECOVERY: unconscious + breathing (no trauma flags) on entering monitoring; never with a helmet / head injury', () => {
    const a = setup();
    void a.bystander.start({ demo: true });
    a.bystander.handleUtterance('woh behosh hai', 0.9);
    for (let i = 0; i < 8 && a.store.getState().phase === 'steps'; i++) {
      const id = a.store.getState().steps[a.store.getState().stepIndex]?.id;
      if (id === 'breathing_check') a.bystander.quickReply(true);
      else a.bystander.advance('tap');
    }
    expect(a.store.getState().phase).toBe('monitoring');
    expect(guides(a.store)).toEqual(['recovery']);
    a.bystander.stopAll();

    const b = setup();
    void b.bystander.start({ demo: true });
    b.bystander.handleUtterance('behosh hai, helmet pehna hai', 0.9);
    for (let i = 0; i < 10 && b.store.getState().phase === 'steps'; i++) {
      const id = b.store.getState().steps[b.store.getState().stepIndex]?.id;
      if (id === 'breathing_check') b.bystander.quickReply(true);
      else b.bystander.advance('tap');
    }
    expect(b.store.getState().phase).toBe('monitoring');
    expect(guides(b.store)).toEqual([]);
    b.bystander.stopAll();
  });

  it('guide cards appear in the companion feed as incoming GoldenHour Voice messages', async () => {
    const { companionView } = await import('../../companion/companionView');
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.chip('not_breathing');
    const card = companionView(store.getState().messages).find((e) => e.message.kind === 'guide');
    expect(card).toMatchObject({ incoming: true, sender: 'GoldenHour Voice', prefix: 'GoldenHour Voice:' });
    bystander.stopAll();
  });
});

describe('Bundeli dialect mode (zero keys)', () => {
  it('runs intake -> CPR -> handoff in Bundeli; shared state stays standard Hindi for EMT / ER', async () => {
    const { displayText } = await import('../../logic/firstAid');
    const { store, bystander } = setup();
    store.setLocal({ dialect: 'bun' });
    void bystander.start({ demo: true });
    bystander.handleUtterance('भैया, एक्सीडेंट भओ है, साँस नइयाँ चल रई', 0.9);
    let s = store.getState();
    expect(s.phase).toBe('cpr');
    const opening = [...s.messages].reverse().find((m) => m.from === 'bot')!;
    expect(opening.text).toBe(LINES.guideCpr.roman); // EMT / ER / PDF: standard Hindi
    expect(displayText(opening, 'bun')).toBe(LINES.guideCpr.bun); // bystander screen: Bundeli

    bystander.chip('arrived');
    s = store.getState();
    expect(s.handoffAt).not.toBeNull();
    const close = s.messages.find((m) => m.lineKey === 'LINES.handoffClose')!;
    expect(displayText(close, 'bun')).toBe(LINES.handoffClose.bun);
    bystander.stopAll();
  });

  it('High-Noise chips are logged in Bundeli', () => {
    const { store, bystander } = setup();
    store.setLocal({ dialect: 'bun' });
    void bystander.start({ demo: true });
    bystander.chip('not_breathing');
    expect(store.getState().messages.some((m) => m.from === 'bystander' && m.text === 'साँस नइयाँ चल रई')).toBe(true);
    bystander.stopAll();
  });

  it('the optional AI is asked for a Bundeli reply', async () => {
    const asked: Array<{ dialect?: string }> = [];
    const ai: AiReplier = {
      status: () => 'on',
      ask: async (req) => {
        asked.push(req);
        return { reply: 'हओ, हम सुन रए हैं। बताओ का भओ?', advanceStep: false, startSteps: false };
      },
    };
    const { store, bystander } = setup(ai);
    store.setLocal({ dialect: 'bun' });
    void bystander.start({ demo: true });
    bystander.handleUtterance('सुनाई दे रओ का?', 0.9);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked[0].dialect).toBe('bun');
    bystander.stopAll();
  });
});

describe('CPR patient triage', () => {
  it('is RED everywhere it is shown (live badge, MLC / handover report, ER briefing), even with normal confirmed vitals', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('saans nahi chal rahi', 0.9);
    expect(store.getState().phase).toBe('cpr');
    expect(triageForState(store.getState()).level).toBe('RED');
    bystander.handleUtterance('haan saans aa gayi', 0.9); // CPR stopped: the patient still needed CPR
    store.dispatch({ type: 'SAVE_VITALS', values: { spo2: 96, sbp: 120, rr: 16 } });
    const s = store.getState();
    expect(s.phase).not.toBe('cpr');
    expect(triageForState(s).level).toBe('RED');
    expect(buildHandoverReport(s).triage.level).toBe('RED');
    expect(erBriefing(s)).toMatch(/^Incoming critical trauma patient: breathing back after CPR at scene/);
    expect(s.flags).not.toContain('not_breathing'); // the badge matches "Breathing: YES"
    expect(triageForState(s).reasons).toContain('CPR given · breathing back');
    bystander.stopAll();
  });
});
