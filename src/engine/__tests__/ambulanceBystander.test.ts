import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { companionView, whatsappText } from '../../companion/companionView';
import { ambulanceEtaLine, displayText, LINES, locationLockedLine } from '../../logic/firstAid';
import { isAmbulanceArrived, offScriptIntent } from '../../logic/keywords';
import { liveAmbulance, sceneProgress } from '../../logic/telemetry';
import { StoreCore } from '../../state/storeCore';
import { drainSandboxSpeech, withAudioSandbox } from '../../voice/audioSandbox';
import { metronome } from '../../voice/metronome';
import { BystanderEngine } from '../bystanderEngine';
import { startLocated } from './callHelpers';

const T0 = new Date('2026-12-08T10:00:00Z').getTime();
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

function setup() {
  const store = new StoreCore(() => undefined, 'amb-test', { ephemeral: true });
  store.setLocal({ online: true, simulateOffline: false, view: 'bystander' });
  const bystander = new BystanderEngine(store, { noiseGuard: null });
  return { store, bystander };
}
const spokenTexts = () => drainSandboxSpeech().map((x) => x.text);
const advance = async (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('108 dispatch on the bystander side', () => {
  it('nothing is dispatched at START; the spoken landmark locks it: one tracking card, a transcript line, the dispatch line with the live ETA', async () => {
    await withAudioSandbox(async () => {
      const { store, bystander } = setup();
      drainSandboxSpeech();
      await bystander.start({ demo: true });
      expect(store.getState().ambulance).toBeNull();
      expect(store.getState().messages.some((m) => m.kind === 'ambulance')).toBe(false);
      expect(spokenTexts().some((t) => /निकल चुकी|रवाना/.test(t))).toBe(false); // never "on its way" blind
      bystander.handleUtterance('सिल्क बोर्ड के पास', 0.9);
      await advance(10);
      const s = store.getState();
      const cards = s.messages.filter((m) => m.kind === 'ambulance');
      expect(cards).toHaveLength(1);
      expect(cards[0]).toMatchObject({ from: 'system', id: `amb-${s.caseId}` });
      expect(s.transcript.some((t) => t.speaker === 'system' && t.text === '108 ambulance dispatched (108 · KA-01-G-108)')).toBe(true);
      expect(s.ambulance!.dispatchedAt).toBe(s.locationLockedAt);
      const feed = companionView(s.messages);
      expect(feed.every((e) => e.incoming && e.sender === 'GoldenHour Voice')).toBe(true);
      const card = feed.find((e) => e.message.kind === 'ambulance')!;
      expect(whatsappText(card)).toMatch(/^GoldenHour Voice: 🚑 108 एम्बुलेंस रवाना · 108 · KA-01-G-108 · लाइव ट्रैक करें: .*\/\?view=track$/);
      const lockLine = locationLockedLine('Silk Board', 7).dev;
      expect(lockLine).toBe('लोकेशन Silk Board लॉक हो गई है — 108 एम्बुलेंस निकल चुकी है, करीब 7 मिनट में पहुँचेगी। तब तक खुद ट्रैफ़िक से सुरक्षित रहें और मरीज़ को बिल्कुल मत हिलाइए।');
      expect(spokenTexts()).toContain(lockLine);
      bystander.dispose();
    });
  });

  it('the tab that started the case keeps owning it on the EMT / ER screens (the simulation keeps ticking)', async () => {
    const { store, bystander } = setup();
    await bystander.start({ demo: true });
    store.setLocal({ view: 'emt' });
    expect(bystander.ownsCase).toBe(true);
    store.setLocal({ view: 'er' });
    expect(bystander.ownsCase).toBe(true);
    bystander.dispose();
  });
});

describe('"एम्बुलेंस कब आएगी?" - answered from the live position', () => {
  it('ETA questions in Hindi, Hinglish, Bundeli and English; arrival never counts as a question', () => {
    for (const q of ['एम्बुलेंस कब आएगी?', 'कितनी दूर है?', 'ambulance kab aayegi', 'how far is the ambulance?', 'एम्बुलेंस कब लौं आहे']) expect(offScriptIntent(q), q).toBe('eta');
    for (const q of ['एम्बुलेंस आ गई', 'ambulance aa gayi']) {
      expect(offScriptIntent(q)).toBeNull();
      expect(isAmbulanceArrived(q)).toBe(true);
    }
    expect(offScriptIntent('कितनी देर दबाना है?')).toBeNull(); // a CPR question, not the ambulance
  });

  it('answers with the current distance / minutes - the answer alone, no step card re-read on top', async () => {
    await withAudioSandbox(async () => {
      const { store, bystander } = setup();
      await startLocated(bystander, store);
      bystander.handleUtterance('biker behosh hai, khoon beh raha hai', 0.9);
      await advance(120_000); // two minutes of driving
      bystander.handleUtterance('एम्बुलेंस कब आएगी?', 0.9);
      const live = liveAmbulance(store.getState(), Date.now())!;
      const expected = ambulanceEtaLine(live);
      expect(expected.dev).toBe('108 एम्बुलेंस अभी करीब 3 किलोमीटर दूर है, करीब 5 मिनट में पहुँच जाएगी। आप साथ बने रहिए।');
      const bots = store.getState().messages.filter((m) => m.from === 'bot');
      expect(bots[bots.length - 1]).toMatchObject({ text: expected.roman, bun: expected.bun });
      expect(displayText(bots[bots.length - 1], 'bun')).toBe(expected.bun);
      bystander.dispose();
    });
  });

  it('mid-CPR the answer waits for the gap between counts; CPR and the metronome keep going', async () => {
    await withAudioSandbox(async () => {
      const { store, bystander } = setup();
      await startLocated(bystander, store);
      bystander.handleUtterance('saans nahi chal rahi', 0.9);
      bystander.handleUtterance('एम्बुलेंस कब आएगी?', 0.9);
      const queue = () => (bystander as unknown as { cprAsides: Array<{ dev: string }> }).cprAsides.map((l) => l.dev);
      expect(queue()).toEqual([expect.stringMatching(/^108 एम्बुलेंस अभी करीब 4 किलोमीटर दूर है, करीब 7 मिनट में/)]);
      bystander.handleUtterance('एम्बुलेंस कब आएगी?', 0.9); // asked again before it was spoken: queued once
      expect(queue()).toHaveLength(1);
      expect(store.getState().phase).toBe('cpr');
      expect(metronome.running).toBe(true);
      await advance(2_000);
      expect(queue()).toEqual([]);
      expect(store.getState().phase).toBe('cpr');
      bystander.dispose();
    });
  });
});

describe('"108 about 2 minutes away" milestone', () => {
  it('posted once and spoken by the owner tab while the unit is still on its way; Bundeli on the screen', async () => {
    await withAudioSandbox(async () => {
      const { store, bystander } = setup();
      await startLocated(bystander, store);
      drainSandboxSpeech();
      await advance(330_000); // ~110 s left to the scene
      store.dispatch({ type: 'UPDATE_AMBULANCE_POS' });
      store.dispatch({ type: 'UPDATE_AMBULANCE_POS' }); // repeated: still one
      const near = store.getState().messages.filter((m) => m.lineKey === 'LINES.ambulanceNear');
      expect(near).toHaveLength(1);
      expect(displayText(near[0], 'bun')).toBe(LINES.ambulanceNear.bun);
      expect(spokenTexts()).toContain(LINES.ambulanceNear.dev);
      await advance(10_000);
      store.dispatch({ type: 'UPDATE_AMBULANCE_POS' });
      expect(store.getState().messages.filter((m) => m.lineKey === 'LINES.ambulanceNear')).toHaveLength(1);
      bystander.dispose();
    });
  });

  it('never after handoff, and not when fast-forward jumps straight to the scene', async () => {
    const a = setup();
    await startLocated(a.bystander, a.store);
    a.store.dispatch({ type: 'HANDOFF', by: 'bystander' });
    await advance(330_000);
    a.store.dispatch({ type: 'UPDATE_AMBULANCE_POS' });
    expect(a.store.getState().messages.some((m) => m.lineKey === 'LINES.ambulanceNear')).toBe(false);
    a.bystander.dispose();

    const b = setup();
    await startLocated(b.bystander, b.store);
    b.store.dispatch({ type: 'SET_AMBULANCE_RATE', rate: 10 });
    await advance(60_000); // 10 min of driving in one step
    b.store.dispatch({ type: 'UPDATE_AMBULANCE_POS' });
    expect(b.store.getState().ambulance?.status).toBe('at_scene');
    expect(b.store.getState().messages.some((m) => m.lineKey === 'LINES.ambulanceNear')).toBe(false);
    b.bystander.dispose();
  });
});

describe('live-link tracker progress bar', () => {
  it('uses the fixed base -> scene distance, so pause / x10 never reset it', async () => {
    const { store, bystander } = setup();
    await startLocated(bystander, store);
    await advance(200_000);
    const before = sceneProgress(liveAmbulance(store.getState(), Date.now())!);
    expect(before).toBeGreaterThan(0.4);
    store.dispatch({ type: 'SET_AMBULANCE_RATE', rate: 10 });
    expect(sceneProgress(liveAmbulance(store.getState(), Date.now())!)).toBeCloseTo(before, 6);
    store.dispatch({ type: 'SET_AMBULANCE_RATE', rate: 0 });
    expect(sceneProgress(liveAmbulance(store.getState(), Date.now())!)).toBeCloseTo(before, 6);
    bystander.dispose();
  });
});
