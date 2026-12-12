import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiReplier, AiRequest, AiResult } from '../../ai/chatClient';
import { liveAmbulance } from '../../logic/telemetry';
import { LINES, STEPS } from '../../logic/firstAid';
import { StoreCore } from '../../state/storeCore';
import { drainSandboxSpeech, withAudioSandbox } from '../../voice/audioSandbox';
import { metronome } from '../../voice/metronome';
import { BystanderEngine, ETA_EVERY_TURNS } from '../bystanderEngine';

const T0 = new Date('2026-12-08T10:00:00Z').getTime();
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

const r = (reply: string, extra: Partial<AiResult> = {}): AiResult => ({ reply, advanceStep: false, startSteps: false, ...extra });
type Answer = AiResult | null | ((req: AiRequest) => AiResult | null | Promise<AiResult | null>);
/** Fake /api/chat: answers from a queue (or one fixed answer), records every request. */
function fakeAi(...answers: Answer[]) {
  const calls: AiRequest[] = [];
  let on = true;
  const ai: AiReplier = {
    status: () => (on ? 'on' : 'off'),
    ask: async (req) => {
      calls.push(req);
      const a = answers.length > 1 ? answers.shift()! : answers[0];
      return typeof a === 'function' ? a(req) : (a ?? null);
    },
  };
  return { ai, calls, off: () => (on = false) };
}
function setup(ai?: AiReplier) {
  const store = new StoreCore(() => undefined, 'ai-bys', { ephemeral: true });
  store.setLocal({ online: true, simulateOffline: false, view: 'bystander' });
  const bystander = new BystanderEngine(store, { noiseGuard: null, ...(ai ? { ai } : {}) });
  return { store, bystander };
}
const spoken = () => drainSandboxSpeech().map((x) => x.text);
const flush = () => vi.advanceTimersByTimeAsync(0);
const bots = (store: StoreCore) => store.getState().messages.filter((m) => m.from === 'bot');
const lastBot = (store: StoreCore) => bots(store).pop();
async function asked(ai?: AiReplier, opts: { located?: boolean } = {}) {
  const w = setup(ai);
  const started = w.bystander.start({ demo: true });
  // Located: the caller gave the place, so the 108 unit is on its way (nothing is dispatched before).
  if (opts.located) w.store.dispatch({ type: 'LOCK_LOCATION', source: 'spoken_landmark', text: 'Silk Board flyover' });
  await started;
  await vi.advanceTimersByTimeAsync(3_000);
  drainSandboxSpeech();
  return w;
}

describe('phone type and off-script questions (Pass J)', () => {
  it('"मेरे पास छोटा कीपैड फ़ोन है" -> basic phone at once, scripted, no AI call (0 ms)', async () => {
    await withAudioSandbox(async () => {
      const { ai, calls } = fakeAi(r('should not be used'));
      const { store, bystander } = await asked(ai);
      bystander.handleUtterance('मेरे पास छोटा कीपैड फ़ोन है', 0.9);
      expect(store.getState().smartphone).toBe(false);
      await flush();
      expect(calls).toHaveLength(0);
      expect(spoken()).not.toContain('should not be used');
      expect(bots(store).some((m) => m.text === LINES.basicPhoneOk.roman)).toBe(true);
      bystander.dispose();
    });
  });

  it('"लेकिन कहाँ आ रही है?" goes to the AI with the honest context (no location locked, no ambulance numbers)', async () => {
    await withAudioSandbox(async () => {
      const truth = 'अभी आपकी लोकेशन नहीं मिली है — कृपया जगह या लैंडमार्क बताइए या लिंक से लोकेशन भेजिए, तभी एम्बुलेंस भेज पाऊँगी।';
      const { ai, calls } = fakeAi(r(truth, { intent: 'eta' }));
      const { store, bystander } = await asked(ai);
      bystander.handleUtterance('लेकिन कहाँ आ रही है?', 0.9);
      await flush();
      expect(calls).toHaveLength(1);
      expect(calls[0].context).toMatchObject({ locationLocked: false, etaMin: null, ambulance: null, callerName: null, basicPhoneMode: false });
      expect(lastBot(store)?.text).toBe(truth);
      bystander.dispose();
    });
  });

  it('an AI reply claiming dispatch while nothing is locked is rejected; the scripted truth is spoken', async () => {
    await withAudioSandbox(async () => {
      const { ai } = fakeAi(r('एम्बुलेंस 7 मिनट में आ रही है।', { intent: 'eta' }));
      const { store, bystander } = await asked(ai);
      bystander.handleUtterance('एम्बुलेंस कब आएगी?', 0.9);
      await flush();
      expect(lastBot(store)?.source).not.toBe('ai');
      const said = spoken();
      expect(said).not.toContain('एम्बुलेंस 7 मिनट में आ रही है।');
      expect(said).toContain(LINES.locationUnknownTruth.dev);
      bystander.dispose();
    });
  });

  it('"location" in a Hindi AI reply is written for the voice ("लोकेशन"), and the laughing verb becomes "हिल रहा"', async () => {
    await withAudioSandbox(async () => {
      const { ai } = fakeAi(r('जी, अभी आपकी location नहीं मिली है, जगह बताइए। क्या मरीज़ बोल रहा है या \u0939\u0901\u0938 रहा है?'));
      const { store, bystander } = await asked(ai);
      bystander.handleUtterance('आपको मेरी location मालूम है क्या?', 0.9);
      await flush();
      const said = lastBot(store)?.text ?? '';
      expect(said).toContain('लोकेशन');
      expect(said).toContain('हिल रहा');
      expect(said).not.toMatch(/[A-Za-z]|\u0939\u0901\u0938|\u0939\u0902\u0938/);
      bystander.dispose();
    });
  });

  it('one turn: basic phone + bleeding + a question - all applied, then one AI reply', async () => {
    await withAudioSandbox(async () => {
      const reply = 'साफ़ कपड़े से घाव को ज़ोर से और लगातार दबाइए, कपड़ा मत हटाइए।';
      const { ai } = fakeAi(r(reply, { flags: ['severe_bleeding'], intent: 'qa' }));
      const { store, bystander } = await asked(ai);
      bystander.handleUtterance('फ़ोन तो कीपैड वाला है, और बहुत खून बह रहा है, क्या करूँ?', 0.9);
      expect(store.getState().flags).toContain('severe_bleeding'); // local keyword, instant
      await flush();
      const s = store.getState();
      expect(s.smartphone).toBe(false);
      expect(s.phase).toBe('steps');
      expect(s.messages.filter((m) => m.kind === 'guide')).toEqual([]); // voice-only: no cards
      expect(spoken()).toContain(reply);
      bystander.dispose();
    });
  });
});

describe('AI words for every turn, state from the deterministic pass', () => {
  it('advanceStep never doubles a step the deterministic pass already advanced', async () => {
    const { ai } = fakeAi(r('जी, बढ़िया।', { advanceStep: true }));
    const { store, bystander } = await asked(ai);
    bystander.openLink();
    bystander.handleUtterance('biker behosh hai', 0.9);
    await flush();
    const at = store.getState().stepIndex;
    bystander.handleUtterance('ho gaya', 0.9); // deterministic advance
    await flush();
    expect(store.getState().stepIndex).toBe(at + 1);
    bystander.handleUtterance('gaadiyan rok di hain maine', 0.9); // no keyword: the AI's advanceStep moves it
    await flush();
    expect(store.getState().stepIndex).toBe(at + 2);
    bystander.dispose();
  });

  it('unsafe, Roman, over-long, WhatsApp-on-basic-phone and wrong-ETA replies are replaced by the script', async () => {
    await withAudioSandbox(async () => {
      const bad = [
        'धीरे-धीरे छाती दबाइए।',
        'Ghabraiye mat, main hoon.',
        `${'घबराइए मत, मैं आपके साथ हूँ और सब ठीक होगा '.repeat(4)}।`,
        'मैंने व्हाट्सऐप पर तरीका भेज दिया है।',
        'एम्बुलेंस 25 मिनट में पहुँचेगी।',
      ];
      for (const reply of bad) {
        const { ai } = fakeAi(r(reply));
        const { store, bystander } = await asked(ai);
        bystander.setSmartphone(false);
        await vi.advanceTimersByTimeAsync(3_000);
        drainSandboxSpeech();
        bystander.handleUtterance('सुनाई दे रहा है?', 0.9);
        await flush();
        const said = spoken();
        expect(said, reply).not.toContain(reply);
        expect(said, reply).toContain(LINES.hearingOk.dev);
        expect(bots(store).some((m) => m.text === reply), reply).toBe(false);
        bystander.dispose();
      }
    });
  });

  it('timeout / AI unavailable: today\'s scripted lines exactly', async () => {
    await withAudioSandbox(async () => {
      const { ai } = fakeAi(null);
      const { store, bystander } = await asked(ai);
      bystander.openLink();
      await vi.advanceTimersByTimeAsync(3_000);
      drainSandboxSpeech();
      bystander.handleUtterance('biker behosh hai', 0.9);
      await flush();
      expect(spoken()).toContain(STEPS.safety.dev);
      expect(lastBot(store)?.text).toBe(STEPS.safety.roman);
      expect(store.getState().messages.some((m) => m.source === 'ai')).toBe(false);
      bystander.dispose();
    });
  });

  it('"not breathing" heard only by the AI asks the breathing check; a reply that already coaches CPR is replaced by the question', async () => {
    await withAudioSandbox(async () => {
      const { ai } = fakeAi(r('जी, मैं समझ गई।'), r('तुरंत छाती के बीच ज़ोर से और तेज़ दबाइए।', { flags: ['not_breathing'] }), r('जी।'));
      const { store, bystander } = await asked(ai);
      bystander.openLink();
      bystander.handleUtterance('biker behosh hai', 0.9);
      await flush();
      drainSandboxSpeech();
      bystander.handleUtterance('उसका सीना हिल ही नहीं रहा', 0.9);
      await flush();
      const s = store.getState();
      expect(s.phase).not.toBe('cpr');
      expect(s.pendingQuestion).toBe('breathing');
      expect(spoken()).toContain(LINES.askBreathingYesNo.dev);
      expect(s.flags).not.toContain('not_breathing');
      bystander.dispose();
    });
  });
});

describe('CPR with the AI on', () => {
  it('"saans nahi chal rahi" starts CPR at once with the scripted coaching and count - the AI is never asked', async () => {
    await withAudioSandbox(async () => {
      const { ai, calls } = fakeAi(r('should not be used'));
      const { store, bystander } = await asked(ai);
      bystander.openLink();
      await vi.advanceTimersByTimeAsync(3_000);
      drainSandboxSpeech();
      bystander.handleUtterance('saans nahi chal rahi', 0.9);
      expect(store.getState().phase).toBe('cpr');
      expect(metronome.running).toBe(true);
      await vi.advanceTimersByTimeAsync(5_000);
      const said = spoken();
      expect(said).toContain(LINES.cprCount.dev);
      expect(said).not.toContain('should not be used');
      expect(calls).toHaveLength(0);
      bystander.dispose();
    });
  });
});

describe('runtime guards', () => {
  it('R1: the 2-minute milestone during a pending AI call is spoken at once, not held back', async () => {
    await withAudioSandbox(async () => {
      const { ai } = fakeAi(() => new Promise<AiResult>(() => undefined)); // never answers
      const { store, bystander } = await asked(ai, { located: true });
      bystander.openLink();
      await vi.advanceTimersByTimeAsync(330_000 - 3_000);
      drainSandboxSpeech();
      bystander.handleUtterance('ठीक है', 0.9);
      store.dispatch({ type: 'UPDATE_AMBULANCE_POS' });
      await flush();
      expect(spoken()).toContain(LINES.ambulanceNear.dev);
      bystander.dispose();
    });
  });

  it('R1: a reset or a handoff during the wait drops the late reply', async () => {
    await withAudioSandbox(async () => {
      const resolvers: Array<(v: AiResult) => void> = [];
      const { ai } = fakeAi(() => new Promise<AiResult>((res) => resolvers.push(res)));
      const { store, bystander } = await asked(ai);
      bystander.handleUtterance('क्या करूँ?', 0.9);
      store.dispatch({ type: 'HANDOFF', by: 'emt' });
      await vi.advanceTimersByTimeAsync(5_000);
      drainSandboxSpeech();
      resolvers[0](r('देर वाला जवाब।'));
      await flush();
      expect(spoken()).not.toContain('देर वाला जवाब।');
      expect(bots(store).some((m) => m.text === 'देर वाला जवाब।')).toBe(false);
      bystander.dispose();
    });
  });

  it('R2 + R5: on a basic phone the captions show the AI words, one bot entry per turn, and the periodic ETA follows every 3rd spoken turn', async () => {
    await withAudioSandbox(async () => {
      const replies = ['जी, मैं सुन रही हूँ।', 'घबराइए मत, आप अच्छा कर रहे हैं।', 'जी, बस वैसे ही रहिए।', 'बहुत अच्छा।', 'जी।', 'ठीक है।'];
      let i = 0;
      const { ai } = fakeAi(() => r(replies[i++ % replies.length]));
      const { store, bystander } = await asked(ai, { located: true });
      bystander.setSmartphone(false);
      bystander.handleUtterance('biker behosh hai', 0.9);
      await flush();
      (bystander as unknown as { turnsSinceEta: number }).turnsSinceEta = 0; // count from here
      const internals = bystander as unknown as { turnsSinceEta: number };
      drainSandboxSpeech();
      const t0 = store.getState().transcript.filter((t) => t.speaker === 'bot').length;
      for (const u of ['मैं डर रहा हूँ', 'लोग आ रहे हैं', 'मैं यहीं हूँ']) {
        bystander.handleUtterance(u, 0.9);
        expect(internals.turnsSinceEta).toBeLessThan(ETA_EVERY_TURNS + 1); // nothing counted while held back
        await flush();
      }
      const said = spoken();
      const eta = said.filter((t) => t.startsWith('एम्बुलेंस की खबर:'));
      expect(eta).toHaveLength(1);
      const amb = liveAmbulance(store.getState(), Date.now())!;
      expect(eta[0]).toContain(`${Math.round(amb.toScene.etaSeconds / 60)} मिनट`);
      const botTurns = store.getState().transcript.filter((t) => t.speaker === 'bot').slice(t0);
      expect(botTurns.map((t) => t.text).filter((x) => !x.startsWith('Ambulance ki khabar'))).toEqual(said.filter((t) => !t.startsWith('एम्बुलेंस की खबर:')));
      expect(bots(store).slice(-4).some((m) => m.text === LINES.ackStep.roman)).toBe(false); // AI words, not the scripted ack
      bystander.dispose();
    });
  });
});
