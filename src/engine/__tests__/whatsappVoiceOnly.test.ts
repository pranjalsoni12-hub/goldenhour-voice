import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallCompanion, type CompanionApi } from '../../companion/callCompanion';
import { voiceCaptions } from '../../companion/companionView';
import { ambulancePeriodicEtaLine, currentCardLine, LINES } from '../../logic/firstAid';
import { GUIDE_CARDS } from '../../logic/guides';
import { whatsappReply } from '../../logic/keywords';
import { StoreCore } from '../../state/storeCore';
import type { ChatMessage, ScriptLine } from '../../types';
import { drainSandboxSpeech, withAudioSandbox } from '../../voice/audioSandbox';
import { metronome } from '../../voice/metronome';
import { BystanderEngine, ETA_EVERY_TURNS } from '../bystanderEngine';

const T0 = new Date('2026-12-08T10:00:00Z').getTime();
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

function fakeApi() {
  const sent: string[] = [];
  const api: CompanionApi = {
    probe: async () => undefined,
    callEnabled: () => false,
    whatsappEnabled: () => true,
    triggerCall: async () => true,
    sendWhatsApp: async (text) => {
      sent.push(text);
      return true;
    },
  };
  return { api, sent };
}

function setup() {
  const store = new StoreCore(() => undefined, 'wa-test', { ephemeral: true });
  store.setLocal({ online: true, simulateOffline: false, view: 'bystander' });
  const bystander = new BystanderEngine(store, { noiseGuard: null });
  const { api, sent } = fakeApi();
  new CallCompanion(store, api, () => bystander.ownsCase);
  return { store, bystander, sent };
}
const spokenTexts = () => drainSandboxSpeech().map((x) => x.text);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const PERIODIC = /^एम्बुलेंस की खबर:/;
const isPeriodic = (t: string) => PERIODIC.test(t);
const guides = (messages: ChatMessage[]) => messages.filter((m) => m.kind === 'guide');
type Internals = { voiceLine(line: ScriptLine): Promise<void>; turnsSinceEta: number; cprAsides: ScriptLine[] };
const internals = (b: BystanderEngine) => b as unknown as Internals;

async function started() {
  const w = setup();
  await w.bystander.start({ demo: true });
  await advance(3_000);
  return w;
}

describe('the WhatsApp question', () => {
  it('is asked once, right after the greeting and the 108 dispatch ETA', async () => {
    await withAudioSandbox(async () => {
      const { store, bystander } = setup();
      drainSandboxSpeech();
      await bystander.start({ demo: true });
      await advance(3_000);
      const spoken = spokenTexts();
      const greet = spoken.findIndex((t) => t.startsWith(LINES.greeting.dev.slice(0, 12)));
      const dispatch = spoken.findIndex((t) => t.startsWith('108 एम्बुलेंस निकल चुकी है'));
      const ask = spoken.indexOf(LINES.askWhatsapp.dev);
      expect(greet).toBeGreaterThanOrEqual(0);
      expect(dispatch).toBeGreaterThan(greet);
      expect(ask).toBeGreaterThan(dispatch);
      expect(spoken.filter((t) => t === LINES.askWhatsapp.dev)).toHaveLength(1);
      expect(LINES.greeting.dev).not.toMatch(/व्हाट्सऐप/); // a basic-phone caller is never told to use WhatsApp
      expect(store.getState().whatsappAvailable).toBeNull();
      bystander.dispose();
    });
  });

  it('a spoken "नहीं" switches to voice-only, then asks whether the patient is conscious', async () => {
    await withAudioSandbox(async () => {
      const { store, bystander } = await started();
      drainSandboxSpeech();
      bystander.handleUtterance('नहीं', 0.9);
      await advance(3_000);
      expect(store.getState().whatsappAvailable).toBe(false);
      expect(store.getState().transcript.some((t) => t.text === 'Bystander has no WhatsApp (voice-only call)')).toBe(true);
      const spoken = spokenTexts();
      expect(spoken.indexOf(LINES.whatsappBackToStep.dev)).toBeGreaterThan(spoken.indexOf(LINES.whatsappNo.dev));
      // The next bare "नहीं" answers the consciousness question: unconscious -> steps start.
      bystander.handleUtterance('नहीं', 0.9);
      expect(store.getState().flags).toContain('unconscious');
      expect(store.getState().phase).toBe('steps');
      bystander.dispose();
    });
  });

  it('a bare "हाँ" to the consciousness re-prompt carries on with the intake (bleeding question)', async () => {
    const { store, bystander } = await started();
    bystander.setWhatsapp(true);
    bystander.handleUtterance('हाँ', 0.9);
    expect(store.getState().flags).not.toContain('unconscious');
    expect(store.getState().pendingQuestion).toBe('bleeding');
    bystander.dispose();
  });

  it('the No pill does the same as saying it; answering is once only', async () => {
    const { store, bystander } = await started();
    bystander.setWhatsapp(false);
    expect(store.getState().whatsappAvailable).toBe(false);
    const n = store.getState().messages.length;
    bystander.setWhatsapp(false); // a second tap changes nothing
    expect(store.getState().messages).toHaveLength(n);
    bystander.dispose();
  });

  it('after the answer mid-steps, the current step is spoken again (both answers)', async () => {
    for (const answer of [true, false]) {
      await withAudioSandbox(async () => {
        const { store, bystander } = await started();
        bystander.handleUtterance('biker behosh hai, khoon beh raha hai', 0.9); // not an answer -> normal flow
        expect(store.getState().whatsappAvailable).toBeNull();
        expect(store.getState().phase).toBe('steps');
        await advance(5_000);
        const step = currentCardLine(store.getState()).line;
        drainSandboxSpeech();
        bystander.setWhatsapp(answer);
        await advance(5_000);
        const spoken = spokenTexts();
        const ack = (answer ? LINES.whatsappYes : LINES.whatsappNo).dev;
        expect(spoken.indexOf(step.dev)).toBeGreaterThan(spoken.indexOf(ack));
        bystander.dispose();
      });
    }
  });

  it('only a bare yes / no counts; scene reports keep their meaning', () => {
    for (const [text, want] of [
      ['नहीं', false],
      ['नहीं है', false],
      ['WhatsApp नहीं है', false],
      ['No I don’t have WhatsApp', false],
      ["no, i don't have whatsapp", false],
      ['मेरे पास फोन में WhatsApp नहीं है', false],
      ['nahi', false],
      ['हाँ', true],
      ['हाँ है', true],
      ['हाँ, मेरे फ़ोन में WhatsApp है', true],
      ['yes I have WhatsApp', true],
      ['जी', true],
      ['का तुमाए पास', null],
      ['हाँ नहीं', null],
      ['साँस नहीं ले रहा', null],
      ['होश नहीं', null],
      ['khoon nahi ruk raha', null],
      ['पता नहीं', null],
      ['biker behosh hai', null],
      ['एम्बुलेंस आ गई', null],
    ] as const) {
      expect(whatsappReply(text), text).toBe(want);
    }
  });

  it('no golden eval or demo utterance can be swallowed as a WhatsApp answer', () => {
    const said = new Set<string>();
    for (const file of ['src/evals/scenarios.ts', 'src/engine/demoRunner.ts']) {
      // Lines marked "// (answer)" answer a question on purpose (WhatsApp yes / no, breathing no).
      const src = readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => !line.includes('// (answer)'))
        .join('\n');
      for (const m of src.matchAll(/handleUtterance\(\s*'([^']+)'/g)) said.add(m[1]);
      for (const m of src.matchAll(/utterances = \[([^\]]+)\]/g)) for (const u of m[1].matchAll(/'([^']+)'/g)) said.add(u[1]);
    }
    expect(said.size).toBeGreaterThan(10);
    for (const u of said) expect(whatsappReply(u), u).toBeNull();
  });

  it('"साँस नहीं ले रहा" right after the question still starts CPR', async () => {
    const { store, bystander } = await started();
    bystander.handleUtterance('साँस नहीं ले रहा', 0.9);
    expect(store.getState().phase).toBe('cpr');
    expect(store.getState().whatsappAvailable).toBeNull();
    bystander.dispose();
  });
});

describe('WhatsApp available: the companion flow is unchanged', () => {
  it('guide cards, the "sent on WhatsApp" announcement and the mirror all stay', async () => {
    await withAudioSandbox(async () => {
      const { store, bystander, sent } = await started();
      bystander.handleUtterance('हाँ है', 0.9);
      expect(store.getState().whatsappAvailable).toBe(true);
      drainSandboxSpeech();
      bystander.handleUtterance('saans nahi chal rahi', 0.9);
      await advance(3_000);
      expect(guides(store.getState().messages).map((m) => m.guide)).toEqual(['cpr']);
      expect(spokenTexts()).toContain(GUIDE_CARDS.cpr.announce.dev);
      expect(sent.some((t) => t.includes('सीपीआर गाइड'))).toBe(true);
      expect(sent.some((t) => t.includes('?view=track'))).toBe(true);
      bystander.dispose();
    });
  });
});

describe('voice-only call (no WhatsApp)', () => {
  it('nothing spoken mentions WhatsApp, no guide cards are sent, nothing is mirrored', async () => {
    await withAudioSandbox(async () => {
      const { store, bystander, sent } = await started();
      bystander.handleUtterance('नहीं', 0.9);
      await advance(1_000); // mirror sends already queued before the answer land first
      const mirrored = sent.length;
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
      expect(sent).toHaveLength(mirrored);
      expect(currentCardLine({ ...store.getState(), phase: 'intake' }).line).toBe(LINES.intakeCardVoice);
      bystander.dispose();
    });
  });

  it(`speaks a live ETA every ${ETA_EVERY_TURNS}-4 turns, never right after the caller asked for it`, async () => {
    await withAudioSandbox(async () => {
      const { store, bystander } = await started();
      bystander.handleUtterance('नहीं', 0.9);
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
      bystander.setWhatsapp(false);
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
      bystander.handleUtterance('नहीं', 0.9);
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
      a.bystander.handleUtterance('नहीं', 0.9);
      a.bystander.handleUtterance('एम्बुलेंस आ गई', 0.9);
      await advance(5_000);
      drainSandboxSpeech();
      internals(a.bystander).turnsSinceEta = 10;
      a.bystander.handleUtterance('bhai jaldi karo', 0.9); // ignored after the terminal handoff
      await advance(65_000);
      expect(spokenTexts().filter(isPeriodic)).toEqual([]);
      a.bystander.dispose();

      const b = await started();
      b.bystander.handleUtterance('नहीं', 0.9);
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
  it('keep spoken lines in order and drop WhatsApp items (cards, photos, GPS, 108 card)', () => {
    const base = { ts: 1 } as const;
    const msgs: ChatMessage[] = [
      { ...base, id: 'a', from: 'bot', kind: 'text', text: 'Namaste' },
      { ...base, id: 'b', from: 'system', kind: 'ambulance', text: '🚑 108' },
      { ...base, id: 'c', from: 'bystander', kind: 'text', text: 'नहीं' },
      { ...base, id: 'd', from: 'system', kind: 'guide', guide: 'cpr', text: 'guide' },
      { ...base, id: 'e', from: 'bystander', kind: 'photo', imageUrl: 'data:x' },
      { ...base, id: 'f', from: 'bot', kind: 'gps', lat: 1, lng: 2 },
      { ...base, id: 'g', from: 'bot', kind: 'text', text: LINES.whatsappNo.roman, lineKey: 'LINES.whatsappNo' },
    ];
    expect(voiceCaptions(msgs).map((c) => [c.id, c.speaker])).toEqual([
      ['a', 'bot'],
      ['c', 'bystander'],
      ['g', 'bot'],
    ]);
    expect(voiceCaptions(msgs, 'bun').pop()?.text).toBe(LINES.whatsappNo.bun);
  });
});
