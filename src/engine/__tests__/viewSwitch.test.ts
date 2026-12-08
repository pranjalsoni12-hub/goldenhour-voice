import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LINES } from '../../logic/firstAid';
import { StoreCore } from '../../state/storeCore';
import { BystanderEngine } from '../bystanderEngine';
import { EmtEngine } from '../emtEngine';
import { ErEngine } from '../erEngine';

/** Every speak / cancel in call order (the real voice module is replaced only in this file). */
const log = vi.hoisted(() => [] as string[]);
vi.mock('../../voice/tts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../voice/tts')>();
  return {
    ...actual,
    speakLine: (line: { roman: string }) => {
      log.push(`speak:${line.roman}`);
      return Promise.resolve();
    },
    speak: (text: string) => {
      log.push(`speak:${text}`);
      return Promise.resolve();
    },
    cancelSpeech: () => {
      log.push('cancel');
    },
  };
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup() {
  const store = new StoreCore(() => undefined);
  store.setLocal({ online: true, simulateOffline: false, view: 'bystander' });
  // Same construction order as the app (useEngines): bystander first, then EMT, then ER.
  const bystander = new BystanderEngine(store, { noiseGuard: null });
  const emt = new EmtEngine(store);
  const er = new ErEngine(store);
  return { store, bystander, emt, er };
}

describe('switching back to the bystander screen mid-CPR', () => {
  for (const from of ['er', 'emt'] as const) {
    it(`from ${from.toUpperCase()}: the dashboard's teardown never cuts off the resumed CPR line`, async () => {
      const { store, bystander } = setup();
      void bystander.start({ demo: true });
      bystander.handleUtterance('saans nahi chal rahi', 0.9);
      expect(store.getState().phase).toBe('cpr');
      store.setLocal({ view: from });
      log.length = 0;
      store.setLocal({ view: 'bystander' });
      await vi.advanceTimersByTimeAsync(0);

      const resumed = log.indexOf(`speak:${LINES.cprIntro.roman}`);
      expect(resumed, log.join(' | ')).toBeGreaterThan(-1);
      expect(log.lastIndexOf('cancel'), log.join(' | ')).toBeLessThan(resumed); // teardown first, then speech
      expect(bystander.cprCoaching).toBe(true);
      store.dispatch({ type: 'RESET' });
    });
  }

  it('a switch away again before the resume line starts leaves nothing spoken', async () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('saans nahi chal rahi', 0.9);
    store.setLocal({ view: 'er' });
    log.length = 0;
    store.setLocal({ view: 'bystander' });
    store.setLocal({ view: 'emt' }); // same tick
    await vi.advanceTimersByTimeAsync(0);
    expect(log.filter((l) => l.startsWith('speak:') && l.includes(LINES.cprIntro.roman))).toEqual([]);
    expect(bystander.cprCoaching).toBe(false);
    store.dispatch({ type: 'RESET' });
  });
});
