import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiReplier, AiRequest, AiResult } from '../../ai/chatClient';
import { liveAmbulance } from '../../logic/telemetry';
import { LINES, STEPS } from '../../logic/firstAid';
import { GUIDE_CARDS } from '../../logic/guides';
import { whatsappReply } from '../../logic/keywords';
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
async function asked(ai?: AiReplier) {
  const w = setup(ai);
  await w.bystander.start({ demo: true });
  await vi.advanceTimersByTimeAsync(3_000);
  drainSandboxSpeech();
  return w;
}

describe('WhatsApp answer in natural words', () => {
  it('"मेरे पास छोटा कीपैड फ़ोन है" -> no WhatsApp, offline', async () => {
    expect(whatsappReply('मेरे पास छोटा कीपैड फ़ोन है')).toBe(false);
    expect(whatsappReply('हाँ स्मार्टफ़ोन है')).toBe(true);
    const { store, bystander } = await asked();
    bystander.handleUtterance('मेरे पास छोटा कीपैड फ़ोन है', 0.9);
    expect(store.getState().whatsappAvailable).toBe(false);
    expect(lastBot(store)?.text).toBe(LINES.whatsappBackToStep.roman); // scripted (no AI)
    bystander.dispose();
  });

  it('with the AI on, the AI\'s own words are spoken and shown - not LINES.whatsappNo', async () => {
    await withAudioSandbox(async () => {
      const reply = 'ठीक है, कोई बात नहीं, मैं फ़ोन पर ही सब बताती रहूँगी। बताइए, क्या मरीज़ होश में है?';
      const { ai, calls } = fakeAi(r(reply, { whatsappAnswer: false }));
      const { store, bystander } = await asked(ai);
      bystander.handleUtterance('मेरे पास छोटा कीपैड फ़ोन है', 0.9);
      expect(store.getState().whatsappAvailable).toBe(false); // state at once (deterministic)
      await flush();
      const said = spoken();
      expect(said).toContain(reply);
      expect(said).not.toContain(LINES.whatsappNo.dev);
      expect(lastBot(store)).toMatchObject({ text: reply, source: 'ai' });
      expect(calls[0].context).toMatchObject({ whatsappAvailable: false, plannedInstruction: expect.stringContaining(LINES.whatsappNo.dev) });
      bystander.dispose();
    });
  });

  it('a quiet (low-confidence) "नहीं" while the question is awaited is the answer, not road noise', async () => {
    const { store, bystander } = await asked();
    bystander.handleUtterance('नहीं', 0.4);
    expect(store.getState().whatsappAvailable).toBe(false);
    expect(store.getState().noiseFallback).toBe(false);
    bystander.dispose();
  });

  it('the AI resolves a phrase no keyword covers; the awaited question is then closed', async () => {
    const { ai } = fakeAi(r('जी समझ गई, मैं बोलकर ही बताती रहूँगी। क्या वो होश में हैं?', { whatsappAnswer: false }), r('जी।'));
    const { store, bystander } = await asked(ai);
    bystander.handleUtterance('वो वाला ऐप तो मैं चलाता ही नहीं', 0.9);
    expect(store.getState().whatsappAvailable).toBeNull(); // no keyword matched
    await flush();
    expect(store.getState().whatsappAvailable).toBe(false);
    bystander.handleUtterance('नहीं', 0.9); // now answers the consciousness question, never WhatsApp again
    expect(store.getState().flags).toContain('unconscious');
    expect(store.getState().transcript.filter((t) => t.text.startsWith('Bystander has'))).toHaveLength(1);
    bystander.dispose();
  });

  it('one turn: WhatsApp answer + bleeding + a question, all applied, one AI reply', async () => {
    await withAudioSandbox(async () => {
      const reply = 'ठीक है, मैं फ़ोन पर ही बताती हूँ। साफ़ कपड़े से घाव को ज़ोर से दबाइए, एम्बुलेंस आ रही है।';
      const { ai } = fakeAi(r(reply, { whatsappAnswer: false, flags: ['severe_bleeding'], intent: 'qa' }));
      const { store, bystander } = await asked(ai);
      bystander.handleUtterance('फ़ोन तो साधारण वाला है, और बहुत खून बह रहा है, क्या करूँ?', 0.9);
      expect(store.getState().flags).toContain('severe_bleeding'); // local keyword, instant
      await flush();
      const s = store.getState();
      expect(s.whatsappAvailable).toBe(false);
      expect(s.phase).toBe('steps');
      expect(s.messages.filter((m) => m.kind === 'guide')).toEqual([]); // voice-only: no cards
      expect(spoken()).toEqual([reply]);
      bystander.dispose();
    });
  });

  it('a superseded turn still keeps a late WhatsApp answer (same case, no handoff), silently', async () => {
    const resolvers: Array<(v: AiResult) => void> = [];
    const { ai } = fakeAi(() => new Promise<AiResult>((res) => resolvers.push(res)));
    const { store, bystander } = await asked(ai);
    bystander.handleUtterance('वो वाला ऐप मेरे पास नहीं चलता', 0.9);
    bystander.handleUtterance('जल्दी बताइए', 0.9); // newer turn
    const n = bots(store).length;
    resolvers[0](r('late', { whatsappAnswer: false }));
    await flush();
    expect(store.getState().whatsappAvailable).toBe(false);
    expect(bots(store).length).toBe(n); // nothing said
    bystander.dispose();
  });
});

describe('AI words for every turn, state from the deterministic pass', () => {
  it('advanceStep never doubles a step the deterministic pass already advanced', async () => {
    const { ai } = fakeAi(r('जी, बढ़िया।', { advanceStep: true }));
    const { store, bystander } = await asked(ai);
    bystander.setWhatsapp(true);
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
        bystander.setWhatsapp(false);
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
      bystander.setWhatsapp(true);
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
      bystander.setWhatsapp(true);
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
  it('CPR starts before the AI answers; the AI reply is the first aside between counts; no scripted announcement', async () => {
    await withAudioSandbox(async () => {
      const coaching = 'घबराइए मत, दोनों हाथ छाती के बीच रखिए और मेरी गिनती के साथ तेज़ दबाते रहिए।';
      let release!: (v: AiResult) => void;
      const { ai } = fakeAi(() => new Promise<AiResult>((res) => (release = res)));
      const { store, bystander } = await asked(ai);
      bystander.setWhatsapp(true);
      await vi.advanceTimersByTimeAsync(3_000);
      drainSandboxSpeech();
      bystander.handleUtterance('saans nahi chal rahi', 0.9);
      expect(store.getState().phase).toBe('cpr');
      expect(metronome.running).toBe(true);
      await vi.advanceTimersByTimeAsync(2_000); // counting already, AI still thinking
      const early = spoken();
      expect(early).toContain(LINES.cprCount.dev);
      release(r(coaching));
      await flush();
      const queue = (bystander as unknown as { cprAsides: Array<{ dev: string }> }).cprAsides.map((l) => l.dev);
      expect(queue).toEqual([coaching]);
      await vi.advanceTimersByTimeAsync(30_000);
      const said = [...early, ...spoken()];
      const at = said.indexOf(coaching);
      expect(at).toBeGreaterThan(0);
      expect(said[at - 1]).toBe(LINES.cprCount.dev);
      expect(said).not.toContain(GUIDE_CARDS.cpr.announce.dev);
      expect(store.getState().phase).toBe('cpr');
      bystander.dispose();
    });
  });
});

describe('runtime guards', () => {
  it('R1: the 2-minute milestone during a pending AI call is spoken at once, not held back', async () => {
    await withAudioSandbox(async () => {
      const { ai } = fakeAi(() => new Promise<AiResult>(() => undefined)); // never answers
      const { store, bystander } = await asked(ai);
      bystander.setWhatsapp(true);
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
      const { store, bystander } = await asked(ai);
      bystander.setWhatsapp(false);
      bystander.handleUtterance('biker behosh hai', 0.9);
      await flush();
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
