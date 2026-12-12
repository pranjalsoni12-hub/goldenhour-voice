import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { voiceCaptions } from '../../companion/companionView';
import { ambulancePeriodicEtaLine, currentCardLine, LINES } from '../../logic/firstAid';
import { StoreCore } from '../../state/storeCore';
import type { ChatMessage, ScriptLine } from '../../types';
import { drainSandboxSpeech, withAudioSandbox } from '../../voice/audioSandbox';
import { metronome } from '../../voice/metronome';
import { BystanderEngine, ETA_EVERY_TURNS } from '../bystanderEngine';
import { startLocated } from './callHelpers';

const T0 = new Date('2026-12-08T10:00:00Z').getTime();
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

function setup() {
  const store = new StoreCore(() => undefined, 'basic-phone-test', { ephemeral: true });
  store.setLocal({ online: true, simulateOffline: false, view: 'bystander' });
  const bystander = new BystanderEngine(store, { noiseGuard: null });
  return { store, bystander };
}
const spokenTexts = () => drainSandboxSpeech().map((x) => x.text);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const PERIODIC = /^एम्बुलेंस की खबर:/;
const isPeriodic = (t: string) => PERIODIC.test(t);
const guides = (messages: ChatMessage[]) => messages.filter((m) => m.kind === 'guide');
type Internals = { voiceLine(line: ScriptLine): Promise<void>; turnsSinceEta: number; cprAsides: ScriptLine[] };
const internals = (b: BystanderEngine) => b as unknown as Internals;

/** A located call (the unit is on its way) from a caller on a basic / keypad phone. */
async function started() {
  const w = setup();
  await startLocated(w.bystander, w.store);
  await advance(3_000);
  return w;
}
const basicPhone = (b: BystanderEngine) => b.handleUtterance('मेरे पास कीपैड फ़ोन है', 0.9);

describe('the caller\'s phone: SMS live link or basic phone (never a WhatsApp question)', () => {
  it('the call never asks about WhatsApp; "कीपैड फ़ोन है" switches to voice-only at once', async () => {
    await withAudioSandbox(async () => {
      const { store, bystander } = setup();
      drainSandboxSpeech();
      await bystander.start({ demo: true });
      await advance(3_000);
      expect(spokenTexts().some((t) => /व्हाट्सऐप|WhatsApp/i.test(t))).toBe(false);
      expect(store.getState().smartphone).toBeNull();
      basicPhone(bystander);
      await advance(3_000);
      expect(store.getState().smartphone).toBe(false);
      const spoken = spokenTexts();
      expect(spoken).toContain(LINES.basicPhoneOk.dev);
      expect(spoken).toContain(LINES.askLandmark.dev); // still no place: asked for it
      bystander.dispose();
    });
  });

  it('"लिंक नहीं खुल रहा" / "स्मार्टफोन नहीं है" count too; Open Link (smartphone) is once only', async () => {
    for (const said of ['लिंक नहीं खुल रहा', 'मेरे पास स्मार्टफोन नहीं है']) {
      const { store, bystander } = await started();
      bystander.handleUtterance(said, 0.9);
      expect(store.getState().smartphone, said).toBe(false);
      bystander.dispose();
    }
    const { store, bystander } = await started();
    bystander.openLink();
    expect(store.getState().smartphone).toBe(true);
    const n = store.getState().messages.length;
    bystander.openLink(); // a second tap changes nothing
    expect(store.getState().messages).toHaveLength(n);
    bystander.dispose();
  });

  it('"साँस नहीं ले रहा" with the phone still unknown starts CPR at once', async () => {
    const { store, bystander } = await started();
    bystander.handleUtterance('साँस नहीं ले रहा', 0.9);
    expect(store.getState().phase).toBe('cpr');
    expect(store.getState().smartphone).toBeNull();
    bystander.dispose();
  });
});

describe('smartphone (live link open): the guides go to the link', () => {
  it('the CPR guide card is pushed and announced as "on the link" - never WhatsApp', async () => {
    await withAudioSandbox(async () => {
      const { store, bystander } = await started();
      bystander.openLink();
      drainSandboxSpeech();
      bystander.handleUtterance('saans nahi chal rahi', 0.9);
      await advance(3_000);
      expect(guides(store.getState().messages).map((m) => m.guide)).toEqual(['cpr']);
      const spoken = spokenTexts();
      expect(spoken).toContain(LINES.guideCpr.dev);
      expect(spoken.some((t) => /व्हाट्सऐप|WhatsApp/i.test(t))).toBe(false);
      bystander.dispose();
    });
  });
});

describe('voice-only call (basic phone)', () => {
  it('nothing spoken mentions WhatsApp or the link, no guide cards are sent', async () => {
    await withAudioSandbox(async () => {
      const { store, bystander } = await started();
      basicPhone(bystander);
      await advance(1_000);
      drainSandboxSpeech();
      bystander.handleUtterance('biker behosh hai, khoon beh raha hai', 0.9);
      for (let i = 0; i < 8 && store.getState().phase === 'steps'; i++) {
        await advance(4_000);
        bystander.handleUtterance('ho gaya', 0.9);
      }
      bystander.handleUtterance('photo bheju?', 0.9);
      await advance(4_000);
      const spoken = spokenTexts();
      expect(spoken.length).toBeGreaterThan(8);
      expect(spoken.filter((t) => /व्हाट्सऐप|WhatsApp/.test(t))).toEqual([]);
      expect(spoken).toContain(LINES.guideBleedingVoice.dev);
      expect(spoken).toContain(LINES.photoAnswerVoice.dev);
      expect(guides(store.getState().messages)).toEqual([]);
      expect(spoken.filter((t) => /लिंक/.test(t))).toEqual([]);
      expect(currentCardLine({ ...store.getState(), phase: 'intake' }).line).toBe(LINES.intakeCardVoice);
      bystander.dispose();
    });
  });

  it(`speaks a live ETA every ${ETA_EVERY_TURNS}-4 turns, never right after the caller asked for it`, async () => {
    await withAudioSandbox(async () => {
      const { store, bystander } = await started();
      basicPhone(bystander);
      bystander.handleUtterance('biker behosh hai, helmet pehna hai', 0.9);
      for (let i = 0; i < 6 && store.getState().phase === 'steps'; i++) {
        await advance(4_000);
        bystander.handleUtterance('ho gaya', 0.9);
      }
      await advance(4_000);
      const spoken = spokenTexts();
      const at = spoken.map((t, i) => (isPeriodic(t) ? i : -1)).filter((i) => i >= 0);
      expect(at.length).toBeGreaterThanOrEqual(2);
      for (let k = 1; k < at.length; k++) expect(at[k] - at[k - 1] - 1).toBeGreaterThanOrEqual(ETA_EVERY_TURNS);
      for (const i of at) expect(spoken[i].length).toBeLessThanOrEqual(140);
      // Each periodic ETA comes from the live position and is posted for the captions.
      const posted = store.getState().messages.filter((m) => m.from === 'bot' && m.text?.startsWith('Ambulance ki khabar'));
      expect(posted.length).toBe(at.length);

      // An explicit "कितनी दूर है?" answer resets the count: no periodic ETA in the next turns.
      drainSandboxSpeech();
      bystander.handleUtterance('कितनी दूर है?', 0.9);
      await advance(4_000);
      bystander.handleUtterance('भीड़ बहुत है', 0.9);
      await advance(4_000);
      const after = spokenTexts();
      expect(after.some((t) => t.startsWith('108 एम्बुलेंस अभी'))).toBe(true);
      expect(after.filter(isPeriodic)).toEqual([]);
      bystander.dispose();
    });
  });

  it('a due ETA is held back once for a question, and then said before the next question', async () => {
    await withAudioSandbox(async () => {
      const { bystander } = await started();
      bystander.setSmartphone(false);
      await advance(4_000);
      drainSandboxSpeech();
      const b = internals(bystander);
      b.turnsSinceEta = ETA_EVERY_TURNS - 1;
      void b.voiceLine(LINES.askBleeding); // due now, but a question: deferred
      void b.voiceLine(LINES.askBreathingYesNo); // still a question: the ETA goes first
      await advance(4_000);
      const spoken = spokenTexts();
      expect(spoken).toHaveLength(3);
      expect(spoken[0]).toBe(LINES.askBleeding.dev);
      expect(isPeriodic(spoken[1])).toBe(true);
      expect(spoken[2]).toBe(LINES.askBreathingYesNo.dev);
      bystander.dispose();
    });
  });

  it('mid-CPR the ETA waits for the gap between counts; CPR and the metronome keep going', async () => {
    await withAudioSandbox(async () => {
      const { store, bystander } = await started();
      basicPhone(bystander);
      bystander.handleUtterance('saans nahi chal rahi', 0.9);
      expect(store.getState().phase).toBe('cpr');
      drainSandboxSpeech();
      let queued = false;
      for (let i = 0; i < 120 && !queued; i++) {
        await advance(500);
        queued = internals(bystander).cprAsides.some((l) => PERIODIC.test(l.dev));
      }
      expect(queued).toBe(true);
      await advance(15_000);
      const spoken = spokenTexts();
      const eta = spoken.findIndex(isPeriodic);
      expect(eta).toBeGreaterThan(0);
      expect(spoken[eta - 1]).toBe(LINES.cprCount.dev); // between counts
      expect(spoken.slice(eta + 1)).toContain(LINES.cprCount.dev); // the count resumes
      expect(spoken.filter((t) => /व्हाट्सऐप/.test(t))).toEqual([]);
      expect(store.getState().phase).toBe('cpr');
      expect(metronome.running).toBe(true);
      bystander.dispose();
    });
  });

  it('stops at handoff, and once the ambulance is at the scene', async () => {
    await withAudioSandbox(async () => {
      const a = await started();
      basicPhone(a.bystander);
      a.bystander.handleUtterance('एम्बुलेंस आ गई', 0.9);
      await advance(5_000);
      drainSandboxSpeech();
      internals(a.bystander).turnsSinceEta = 10;
      a.bystander.handleUtterance('bhai jaldi karo', 0.9); // ignored after the terminal handoff
      await advance(65_000);
      expect(spokenTexts().filter(isPeriodic)).toEqual([]);
      a.bystander.dispose();

      const b = await started();
      basicPhone(b.bystander);
      b.store.dispatch({ type: 'SET_AMBULANCE_RATE', rate: 10 });
      await advance(60_000);
      b.store.dispatch({ type: 'UPDATE_AMBULANCE_POS' });
      expect(b.store.getState().ambulance?.status).toBe('at_scene');
      drainSandboxSpeech();
      internals(b.bystander).turnsSinceEta = 10;
      b.bystander.handleUtterance('biker behosh hai', 0.9);
      await advance(5_000);
      expect(spokenTexts().filter(isPeriodic)).toEqual([]);
      expect(ambulancePeriodicEtaLine(null)).toBeNull();
      b.bystander.dispose();
    });
  });
});

describe('voice-only screen captions', () => {
  it('keep spoken lines in order and drop link items (cards, photos, GPS, 108 card)', () => {
    const base = { ts: 1 } as const;
    const msgs: ChatMessage[] = [
      { ...base, id: 'a', from: 'bot', kind: 'text', text: 'Namaste' },
      { ...base, id: 'b', from: 'system', kind: 'ambulance', text: '🚑 108' },
      { ...base, id: 'c', from: 'bystander', kind: 'text', text: 'नहीं' },
      { ...base, id: 'd', from: 'system', kind: 'guide', guide: 'cpr', text: 'guide' },
      { ...base, id: 'e', from: 'bystander', kind: 'photo', imageUrl: 'data:x' },
      { ...base, id: 'f', from: 'bot', kind: 'gps', lat: 1, lng: 2 },
      { ...base, id: 'g', from: 'bot', kind: 'text', text: LINES.basicPhoneOk.roman, lineKey: 'LINES.basicPhoneOk' },
    ];
    expect(voiceCaptions(msgs).map((c) => [c.id, c.speaker])).toEqual([
      ['a', 'bot'],
      ['c', 'bystander'],
      ['g', 'bot'],
    ]);
    expect(voiceCaptions(msgs, 'bun').pop()?.text).toBe(LINES.basicPhoneOk.bun);
  });
});
