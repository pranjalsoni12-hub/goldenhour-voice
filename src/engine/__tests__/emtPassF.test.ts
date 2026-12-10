import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildAbcdeRows } from '../../logic/abcde';
import { parseGearApplied } from '../../logic/gear';
import { parseVitals } from '../../logic/vitals';
import { StoreCore } from '../../state/storeCore';
import { EmtEngine } from '../emtEngine';

/**
 * Fixes from the 9:46 PM live recording (EMT screen):
 *  4:05 "Airway clear नहीं है" was read back as "Airway patent, confirm?" and saved;
 *  3:55 "हाँ, ये सारी चीज़ें available हैं। इनको mark कर दीजिए" got "Nothing pending to confirm."
 *       (gear stayed 0/7 while 9 items were listed);
 * 11:20 IV fluids were marked APPLIED from drip talk; GCS "सब में 2-2 marks" had no rule.
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup() {
  const store = new StoreCore(() => undefined);
  store.dispatch({ type: 'START', caseId: 'GH-EMT-F' });
  store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury'] });
  const emt = new EmtEngine(store);
  const bot = () => store.getState().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);
  return { store, emt, bot, lastBot: () => bot()[bot().length - 1] };
}

describe('airway: negation first, never inverted', () => {
  it('"Airway clear नहीं है" and every negative form mean compromised; only a plain "airway clear" is patent', () => {
    for (const t of ['Airway clear नहीं है।', 'airway clear nahi hai', 'airway नहीं है', 'airway is not working', 'airway blocked', 'there is no airway working']) {
      expect(parseVitals(t).airway, t).toBe('Airway obstructed');
    }
    expect(parseVitals('airway clear').airway).toBe('Airway patent');
  });

  it('on the EMT screen: saved at once as compromised, red alert, urgent ER update - no "patent" read-back', () => {
    const { store, emt, lastBot } = setup();
    emt.handleUtterance('Airway clear नहीं है।', 1);
    const s = store.getState();
    expect(s.vitals.airway).toContain('Airway obstructed');
    expect(s.vitals.airway).not.toContain('patent');
    expect(s.pendingVitals.airway).toBeUndefined();
    expect(s.erUpdates.some((u) => u.critical && /Airway compromised/.test(u.text))).toBe(true);
    expect(lastBot()).toMatch(/^Airway compromised/);
  });

  it('GCS <= 8 shows the airway "at risk" even when recorded patent', () => {
    const { store } = setup();
    store.dispatch({ type: 'SAVE_VITALS', values: { airway: 'Airway patent', gcsE: 2, gcsV: 1, gcsM: 2 } });
    const a = buildAbcdeRows(store.getState()).find((r) => r.letter === 'A')!;
    expect(a.findings.some((f) => f.value === 'At risk — GCS 5 (≤ 8)' && f.abnormal)).toBe(true);
  });
});

describe('gear: Hindi bulk check, real IV starts only', () => {
  it('"हाँ, ये सारी चीज़ें available हैं। इनको mark कर दीजिए" marks the whole kit ready (9/9) - never "Nothing pending"', () => {
    const { store, emt, lastBot } = setup();
    emt.handleUtterance('हाँ, ये सारी चीज़ें available हैं। इनको mark कर दीजिए।', 1);
    expect(store.getState().gearReady).toHaveLength(9);
    expect(lastBot()).toBe('All gear marked ready. 9/9 ready.');
    for (const t of ['ये सारे अवेलेबल हैं, मार्क कर दीजिए', 'सब रेडी है', 'all gear available', 'mark all ready']) {
      const w = setup();
      w.emt.handleUtterance(t, 1);
      expect(w.store.getState().gearReady, t).toHaveLength(9);
    }
  });

  it('"ये सारे available हैं?" is a question: the status, nothing ticked', () => {
    const { store, emt, lastBot } = setup();
    emt.handleUtterance('ये सारे available हैं?', 1);
    expect(store.getState().gearReady).toEqual([]);
    expect(lastBot()).toBe('All 9 kit items are on board — 0/9 ready. Say "mark all ready" to tick them.');
  });

  it('"Nothing pending to confirm" only for a bare confirm', () => {
    const { emt, lastBot } = setup();
    emt.handleUtterance('confirm', 1);
    expect(lastBot()).toBe('Nothing pending to confirm.');
  });

  it('IV fluids Applied only on a real start - never on drip talk', () => {
    for (const t of ['IV fluids started', 'IV chalu', 'NS lagaya', 'started the drip', 'drip chalu kar diya']) expect(parseGearApplied(t)?.items, t).toEqual(['IV fluids']);
    for (const t of ["Dr. Nair's drip given", 'drip rate 30 drops per minute started', 'should we start the drip?', 'metoprolol drip started']) expect(parseGearApplied(t), t).toBeNull();
    const { store, emt } = setup();
    emt.handleUtterance('Dr. Nair ka drip rate kitna hai', 1);
    expect(store.getState().gearApplied).toEqual([]);
  });
});

describe('GCS in natural Hindi / Hinglish', () => {
  it('"सब में 2-2 marks", "sab mein do do marks", "teeno mein 2" -> E2 V2 M2; "eyes 2 verbal 1 motor 2" exact', () => {
    expect(parseVitals('ये eyes भी काम नहीं कर रहे हैं properly, motor function भी गिर जा रहे हैं तो हम सब में 2-2 marks दे दीजिए।')).toMatchObject({ gcsE: 2, gcsV: 2, gcsM: 2 });
    expect(parseVitals('sab mein do do marks de dijiye')).toMatchObject({ gcsE: 2, gcsV: 2, gcsM: 2 });
    expect(parseVitals('teeno mein 2')).toMatchObject({ gcsE: 2, gcsV: 2, gcsM: 2 });
    expect(parseVitals('eyes 2 verbal 1 motor 2')).toMatchObject({ gcsE: 2, gcsV: 1, gcsM: 2 });
  });

  it('"motor gir raha hai" without a number: E and V saved, the motor score asked - never guessed', () => {
    const { store, emt, lastBot } = setup();
    emt.handleUtterance('eye movement nahi hai, verbal zero hai, motor gir raha hai', 1);
    expect(store.getState().vitals).toMatchObject({ gcsE: 1, gcsV: 1 });
    expect(store.getState().vitals.gcsM).toBeUndefined();
    expect(lastBot()).toMatch(/^Motor score — what number\?/);
  });
});

describe('the ER sees critical confirmed readings; the transcript keeps the bystander call apart', () => {
  it('a confirmed SpO2 89 posts an urgent ER update', () => {
    const { store, emt } = setup();
    emt.handleUtterance('SpO2 89', 1);
    emt.handleUtterance('हाँ', 1);
    expect(store.getState().vitals.spo2).toBe(89);
    expect(store.getState().erUpdates.some((u) => u.critical && u.text === 'SpO2 89 (crew, confirmed)')).toBe(true);
  });

  it('bystander-call lines are tagged in the shared transcript', () => {
    const { store } = setup();
    store.dispatch({ type: 'ADD_MESSAGE', message: { id: 'm', from: 'bot', kind: 'text', text: '108 एम्बुलेंस करीब 2 मिनट में पहुँच रही है।' } });
    const last = store.getState().transcript[store.getState().transcript.length - 1];
    expect(last).toMatchObject({ speaker: 'bot', call: true });
  });
});
