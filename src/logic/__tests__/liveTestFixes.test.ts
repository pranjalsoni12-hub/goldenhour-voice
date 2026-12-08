import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BystanderEngine } from '../../engine/bystanderEngine';
import { EmtEngine } from '../../engine/emtEngine';
import { StoreCore } from '../../state/storeCore';
import { isAmbulanceArrived, isAmbulanceEtaQuestion, offScriptIntent } from '../keywords';
import { normalizeEmtText, parseTrend, parseVitals, rejoinSpo2 } from '../vitals';

/** Regressions from a live Chrome mic / speaker test of the deployed app. */

describe('Chrome glues the "2" of SpO2 onto the reading ("SpO2 90" -> "Spo 290")', () => {
  it('splits it back when the rest is a saturation (50-100)', () => {
    expect(parseVitals('Spo 290')).toEqual({ spo2: 90 });
    expect(parseVitals('SPO 294')).toEqual({ spo2: 94 });
    expect(parseVitals('spo2 94')).toEqual({ spo2: 94 });
    expect(parseVitals('sp o 2 88')).toEqual({ spo2: 88 });
    expect(parseVitals('SpO 2100')).toEqual({ spo2: 100 });
    expect(parseVitals('spo two ninety')).toEqual({ spo2: 90 });
    expect(parseVitals('spo 294 BP 120 by 80')).toEqual({ spo2: 94, sbp: 120, dbp: 80 });
  });

  it('never invents a reading', () => {
    expect(parseVitals('spo 2')).toEqual({});
    expect(rejoinSpo2('spo 2900')).toBe('spo 2900'); // 900 is not a saturation
    expect(rejoinSpo2('spo 249')).toBe('spo 249'); // 49 is below the range
    expect(normalizeEmtText('BP 120 by 80')).toBe('bp 120 by 80');
    // "now 280" has no SpO2 before it: only the 90 is read, and no trend to 280 is saved.
    expect(parseVitals('spo 290 now 280')).toEqual({ spo2: 90 });
    expect(parseTrend('spo 290 now 280')).toBeNull();
  });

  it('the EMT screen saves "Spo 290" instead of answering "Didn\'t catch a vital"', () => {
    vi.useFakeTimers();
    const store = new StoreCore(() => undefined, 'spo-split', { ephemeral: true });
    store.dispatch({ type: 'START', caseId: 'GH-SPO' });
    const emt = new EmtEngine(store);
    emt.handleUtterance('Spo 290', 1);
    const s = store.getState();
    expect(s.pendingVitals.spo2 ?? s.vitals.spo2).toBe(90);
    expect(s.transcript.filter((t) => t.speaker === 'bot').some((t) => t.text.startsWith("Didn't catch"))).toBe(false);
    vi.useRealTimers();
  });
});

describe('Hindi / Hinglish "how long?" without the word ambulance', () => {
  const ETA = ['कितनी देर में आ रही है', 'कितनी देर में आ रही है टाइम बताइए', 'कितना टाइम लगेगा', 'टाइम बताइए', 'कब तक आ जाएगी', 'कब तक पहुँचेगी', 'kitni der lagegi', 'time bataiye', 'kab tak pahunchegi'];

  it('is an ETA question', () => {
    for (const t of ETA) {
      expect(isAmbulanceEtaQuestion(t), t).toBe(true);
      expect(offScriptIntent(t), t).toBe('eta');
    }
  });

  it('arrival stays arrival; "how long do I press" stays first aid', () => {
    for (const t of ['एम्बुलेंस आ गई', 'आ गई है एम्बुलेंस', 'ambulance aa gayi']) {
      expect(isAmbulanceArrived(t), t).toBe(true);
      expect(isAmbulanceEtaQuestion(t), t).toBe(false);
    }
    for (const t of ['खून कितनी देर तक दबाऊँ', 'कितना टाइम दबाना है', 'कितनी देर में दबाना बंद करूँ']) expect(isAmbulanceEtaQuestion(t), t).toBe(false);
  });
});

describe('bystander: "कितनी देर में आ रही है" gets the live ETA, not "Samajh gayi, note kar liya hai"', () => {
  const T0 = new Date('2026-12-08T10:00:00Z').getTime();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  it('in monitoring', async () => {
    const store = new StoreCore(() => undefined, 'eta-hi', { ephemeral: true });
    store.setLocal({ online: true, simulateOffline: false, view: 'bystander' });
    const b = new BystanderEngine(store, { noiseGuard: null });
    await b.start({ demo: true });
    await vi.advanceTimersByTimeAsync(3_000);
    b.handleUtterance('हाँ', 0.9); // WhatsApp yes
    b.handleUtterance('साँस चल रही है, बस बेहोश है', 0.9);
    for (let i = 0; i < 8 && store.getState().phase === 'steps'; i++) b.handleUtterance('हो गया', 0.9);
    expect(store.getState().phase).toBe('monitoring');
    b.handleUtterance('कितनी देर में आ रही है', 0.9);
    const bots = store.getState().messages.filter((m) => m.from === 'bot');
    const last = bots[bots.length - 1].text ?? '';
    expect(last).toMatch(/minute|मिनट|km|किलोमीटर|Ambulance/i);
    expect(last).not.toMatch(/^Samajh gayi/);
    b.dispose();
  });
});
