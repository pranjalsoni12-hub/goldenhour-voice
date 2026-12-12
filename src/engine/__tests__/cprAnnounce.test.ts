import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiReplier, AiResult } from '../../ai/chatClient';
import { LINES } from '../../logic/firstAid';
import { StoreCore } from '../../state/storeCore';
import { drainSandboxSpeech, withAudioSandbox } from '../../voice/audioSandbox';
import { BystanderEngine } from '../bystanderEngine';

/**
 * Live report: "LINES.guideCpr speaks twice back-to-back at CPR start". Every way CPR can begin
 * must speak the CPR announcement (or its voice-only form) exactly once before the counting.
 */
const T0 = new Date('2026-12-08T10:00:00Z').getTime();
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

const ANNOUNCE = new Set([LINES.guideCpr.dev, LINES.guideCprVoice.dev, LINES.cprIntro.dev]);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function aiReturning(result: AiResult | null): AiReplier {
  return { status: () => 'on', ask: async () => result };
}

async function started(opts: { ai?: AiReplier } = {}) {
  const store = new StoreCore(() => undefined, `cpr-${Math.random()}`, { ephemeral: true });
  store.setLocal({ online: true, simulateOffline: false, view: 'bystander' });
  const bystander = new BystanderEngine(store, { noiseGuard: null, ...(opts.ai ? { ai: opts.ai } : {}) });
  await bystander.start({ demo: true });
  await advance(3_000);
  return { store, bystander };
}

/**
 * CPR announcements spoken in the first 6 s of CPR. Offline the announcement opens the
 * coaching; with the AI on the count starts at once and the announcement (or the AI's
 * coaching) follows as the first aside - either way, once.
 */
async function announcementsBeforeCount(run: () => void | Promise<void>): Promise<string[]> {
  drainSandboxSpeech();
  await run();
  await advance(6_000);
  return drainSandboxSpeech()
    .map((x) => x.text)
    .filter((t) => ANNOUNCE.has(t));
}

describe('the CPR announcement is spoken exactly once', () => {
  it('"साँस नहीं चल रही" (clear speech)', async () => {
    await withAudioSandbox(async () => {
      const { store, bystander } = await started();
      const said = await announcementsBeforeCount(() => bystander.handleUtterance('साँस नहीं चल रही', 0.9));
      expect(store.getState().phase).toBe('cpr');
      expect(said).toEqual([LINES.guideCpr.dev]);
    });
  });

  it('a noisy, low-confidence "saans nahi"', async () => {
    await withAudioSandbox(async () => {
      const { store, bystander } = await started();
      const said = await announcementsBeforeCount(() => bystander.handleUtterance('saans nahi aa rahi', 0.2));
      expect(store.getState().phase).toBe('cpr');
      expect(said).toHaveLength(1);
    });
  });

  it('the breathing question answered "नहीं"', async () => {
    await withAudioSandbox(async () => {
      const { store, bystander } = await started();
      bystander.handleUtterance('मेरे पास कीपैड फ़ोन है', 0.9); // basic phone: the voice-only form
      bystander.handleUtterance('बाइक वाला बेहोश है', 0.9);
      for (let i = 0; i < 8 && store.getState().pendingQuestion !== 'breathing'; i++) bystander.handleUtterance('हो गया', 0.9);
      expect(store.getState().pendingQuestion).toBe('breathing');
      const said = await announcementsBeforeCount(() => bystander.handleUtterance('नहीं', 0.9));
      expect(store.getState().phase).toBe('cpr');
      expect(said).toEqual([LINES.guideCprVoice.dev]);
    });
  });

  it('AI on: a timeout or an unusable reply still gives one announcement', async () => {
    for (const ai of [aiReturning(null), aiReturning({ reply: 'Ghabraiye mat, chest dabaiye.', advanceStep: false, startSteps: false })]) {
      await withAudioSandbox(async () => {
        const { store, bystander } = await started({ ai });
        const said = await announcementsBeforeCount(() => bystander.handleUtterance('साँस नहीं चल रही', 0.9));
        expect(store.getState().phase).toBe('cpr');
        expect(said).toHaveLength(1);
      });
    }
  });

  it('leaving the bystander screen and coming back resumes with the short intro, not the announcement again', async () => {
    await withAudioSandbox(async () => {
      const { store, bystander } = await started();
      bystander.handleUtterance('साँस नहीं चल रही', 0.9);
      await advance(6_000);
      drainSandboxSpeech();
      store.setLocal({ view: 'emt' });
      await advance(100);
      store.setLocal({ view: 'bystander' });
      await advance(6_000);
      const spoken = drainSandboxSpeech().map((x) => x.text);
      expect(spoken.filter((t) => t === LINES.guideCpr.dev)).toEqual([]);
      expect(spoken.filter((t) => t === LINES.cprIntro.dev)).toHaveLength(1);
    });
  });
});
