import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildAiContext } from '../../ai/aiContext';
import { AMBULANCE_KIT, gearBrief, gearForState, parseGearCommand } from '../../logic/gear';
import { isConfirm } from '../../logic/keywords';
import { buildReadiness, parseReadinessCommand } from '../../logic/readiness';
import { triageForState } from '../../logic/triage';
import { parseVitals } from '../../logic/vitals';
import { StoreCore } from '../../state/storeCore';
import { FLAG_META } from '../../types';
import { EmtEngine } from '../emtEngine';
import { ErEngine } from '../erEngine';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(view: 'emt' | 'er' = 'emt') {
  const store = new StoreCore(() => undefined, `emt-${Math.random()}`, { ephemeral: true });
  store.dispatch({ type: 'START', caseId: 'GH-EMT' });
  const emt = new EmtEngine(store);
  const er = new ErEngine(store);
  const bots = () => store.getState().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);
  const lastBot = () => bots()[bots().length - 1];
  return { store, emt, er, bots, lastBot, show: () => store.setLocal({ view }) };
}

describe('gear prep: auto list, spoken brief, tap + voice ticks', () => {
  it('head injury + not breathing -> collar, board, dressings, suction, oxygen, BVM, AED', () => {
    const items = gearForState({ flags: ['suspected_head_injury', 'not_breathing'], vitals: {} }).map((g) => g.item);
    expect(items).toEqual(['Cervical collar', 'Spine board', 'Trauma dressings', 'Suction unit', 'Oxygen', 'BVM', 'AED']);
    expect(gearBrief({ flags: ['suspected_head_injury', 'severe_bleeding'], vitals: {} }, (f) => FLAG_META[f].label)).toBe(
      'Head injury and severe bleeding reported — prep the collar, spine board, trauma dressings, suction, oxygen, tourniquet and IV fluids.',
    );
    // Many findings: still one breath (<= 140 characters), never cut mid-word.
    const many = gearBrief({ flags: ['unconscious', 'severe_bleeding', 'suspected_head_injury', 'suspected_spine', 'suspected_fracture'], vitals: { spo2: 88 } }, (f) => FLAG_META[f].label)!;
    expect(many.length).toBeLessThanOrEqual(140);
    expect(many).toMatch(/^5 findings reported — prep the .+\.$/);
    const long = gearBrief({ flags: ['breathing_restored', 'severe_bleeding', 'suspected_head_injury', 'suspected_fracture'], vitals: {} }, (f) => FLAG_META[f].label, [
      'Cervical collar', 'Spine board', 'Trauma dressings', 'Suction unit', 'Oxygen', 'BVM', 'AED', 'Tourniquet', 'IV fluids', 'Air splint',
    ])!;
    expect(long.length).toBeLessThanOrEqual(140);
  });

  it('voice commands tick any kit item; "all gear ready" is the whole kit (9/9); "not ready" unticks; nothing else is a gear command', () => {
    const listed = ['Cervical collar', 'Suction unit', 'Oxygen', 'BVM'];
    expect(parseGearCommand('collar ready', listed)).toEqual({ items: ['Cervical collar'], ready: true });
    expect(parseGearCommand('oxygen and suction ready', listed)).toEqual({ items: ['Suction unit', 'Oxygen'], ready: true });
    expect(parseGearCommand('all gear ready', listed)).toEqual({ items: [...new Set([...listed, ...AMBULANCE_KIT])], ready: true });
    expect(parseGearCommand('all gear ready', listed)!.items).toHaveLength(9);
    expect(parseGearCommand('BVM not ready', listed)).toEqual({ items: ['BVM'], ready: false });
    expect(parseGearCommand('AED ready', listed)).toEqual({ items: ['AED'], ready: true }); // on board, though not recommended
    expect(parseGearCommand('oxygen saturation dropped to 82', listed)).toBeNull();
    expect(parseGearCommand('collar on', listed)).toBeNull(); // an airway finding, not gear prep
  });

  it('the EMT screen speaks ONE prep brief when the report arrives, then ticks by voice with a live count', async () => {
    const { store, emt, bots, lastBot, show } = setup();
    show();
    await vi.advanceTimersByTimeAsync(1);
    store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury'] });
    await vi.advanceTimersByTimeAsync(1);
    expect(lastBot()).toBe('Head injury reported — prep the collar, spine board, trauma dressings, suction and oxygen.');
    const briefs = () => bots().filter((t) => t.includes('— prep the')).length;
    store.dispatch({ type: 'ADD_SCENE_PHOTO', photo: { id: 'p', tag: 'scene', dataUrl: 'data:image/png;base64,AA' } });
    await vi.advanceTimersByTimeAsync(1);
    expect(briefs()).toBe(1); // nothing new to prep: no repeat
    emt.handleUtterance('collar ready', 1);
    expect(store.getState().gearReady).toEqual(['Cervical collar']);
    expect(lastBot()).toBe('Cervical collar ready — 1/9 ready.');
    emt.handleUtterance('all gear ready', 1);
    expect(lastBot()).toBe('All gear marked ready. 9/9 ready.');
    // The whole kit is already ready (BVM, AED included): a new finding needs no new prep brief.
    store.dispatch({ type: 'ADD_FLAGS', flags: ['not_breathing'] });
    await vi.advanceTimersByTimeAsync(1);
    expect(briefs()).toBe(1);
  });

  it('"SpO2 94, oxygen ready": the reading AND the tick', () => {
    const { store, emt } = setup();
    store.dispatch({ type: 'ADD_FLAGS', flags: ['not_breathing'] });
    emt.handleUtterance('SpO2 94, oxygen ready', 1);
    expect(store.getState().gearReady).toEqual(['Oxygen']);
    expect(store.getState().pendingVitals.spo2).toBe(94);
  });
});

describe('bilingual EMT cues', () => {
  for (const phrase of ['saans nahi aa rahi', 'साँस नहीं आ रही', 'patient is not breathing']) {
    it(`"${phrase}" -> not-breathing alert, urgent ER update, CPR + BVM prompt`, () => {
      const { store, emt, lastBot } = setup();
      emt.handleUtterance(phrase, 1);
      const s = store.getState();
      expect(s.flags).toContain('not_breathing');
      expect(s.erUpdates[s.erUpdates.length - 1]).toMatchObject({ critical: true });
      expect(lastBot()).toBe('No breathing — start CPR now and ventilate with the BVM. ER is alerted.');
      expect(triageForState(s).level).toBe('RED');
    });
  }

  it('"is he not breathing?" is a question, never an alert; "saans aa gayi" is not an alert', () => {
    const { store, emt } = setup();
    emt.handleUtterance('is he not breathing?', 1);
    emt.handleUtterance('saans aa gayi, breathing again', 1);
    expect(store.getState().flags).not.toContain('not_breathing');
  });

  it('"kuch bol nahi raha" -> Verbal 1; "होश में नहीं है" -> E1 V1 + unconscious', () => {
    const { store, emt } = setup();
    emt.handleUtterance('kuch bol nahi raha', 1);
    expect(store.getState().vitals.gcsV).toBe(1);
    emt.handleUtterance('होश में नहीं है', 1);
    expect(store.getState().vitals).toMatchObject({ gcsE: 1, gcsV: 1 });
    expect(store.getState().flags).toContain('unconscious');
  });
});

describe('GCS voice commands save at once and drive triage live', () => {
  for (const phrase of ['Eyes 2, Verbal 1, Motor 4', 'E2 V1 M4']) {
    it(`"${phrase}" -> E2 V1 M4 = 7, RED, undo restores`, () => {
      const { store, emt, lastBot } = setup();
      emt.handleUtterance(phrase, 1);
      expect(store.getState().vitals).toMatchObject({ gcsE: 2, gcsV: 1, gcsM: 4 });
      expect(store.getState().pendingVitals).toEqual({});
      expect(triageForState(store.getState()).reasons).toContain('GCS 7 ≤ 8');
      expect(lastBot()).toBe('GCS E2 V1 M4, total 7 — saved; 8 or below, protect the airway. Say undo to correct.');
      emt.handleUtterance('undo', 1);
      expect(store.getState().vitals.gcsE).toBeUndefined();
    });
  }

  it('"GCS 7" is a reported total: triage RED, ER updated; "eyes open to pain" -> E2', () => {
    const { store, emt, lastBot } = setup();
    emt.handleUtterance('GCS 7', 1);
    expect(store.getState().vitals.gcs).toBe(7);
    expect(triageForState(store.getState()).level).toBe('RED');
    expect(store.getState().erUpdates[0]).toMatchObject({ text: 'GCS 7 (crew)', critical: true });
    expect(lastBot()).toBe('GCS 7 saved — that is 8 or below, protect the airway. Give me eyes, verbal and motor when you can.');
    emt.handleUtterance('eyes open to pain', 1);
    expect(store.getState().vitals.gcsE).toBe(2);
    expect(parseVitals('GCS 20')).toEqual({});
    expect(parseVitals('GCS 9 and E2')).toEqual({ gcsE: 2 }); // components win over a total
  });

  it('a spoken read-back can be confirmed naturally, never by a negation', () => {
    expect(isConfirm('yes, save it')).toBe(true);
    expect(isConfirm('haan save karo')).toBe(true);
    expect(isConfirm("don't save it")).toBe(false);
    expect(isConfirm('nahi')).toBe(false);
  });
});

describe('ER readiness by voice + what the AI sees on screen', () => {
  it('"airway tray ready", "CT and blood ready", "we\'re ready" tick the shared checklist', () => {
    const { store, er, lastBot } = setup('er');
    store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury', 'severe_bleeding', 'unconscious'] });
    const items = buildReadiness(store.getState());
    expect(parseReadinessCommand('CT is down', items)).toBeNull(); // that is the "find" command, not a tick
    er.handleUtterance('airway tray ready', 1);
    expect(store.getState().erReady).toEqual(['airway']);
    expect(lastBot()).toMatch(/^The airway tray is ready — 1 of \d+ ready; still open: /);
    er.handleUtterance('CT and blood ready', 1);
    expect(store.getState().erReady).toEqual(expect.arrayContaining(['ct', 'blood']));
    er.handleUtterance("we're ready", 1);
    expect(store.getState().erReady.length).toBe(items.length);
    expect(lastBot()).toBe('Everything is ready — the bay is fully prepared.');
  });

  it('context.screen carries the gear checklist, GCS panel, read-back, alerts and readiness', () => {
    const { store } = setup();
    store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury'] });
    store.dispatch({ type: 'SET_GEAR_READY', items: ['Cervical collar'], ready: true });
    store.dispatch({ type: 'SAVE_VITALS', values: { gcsE: 2 } });
    store.dispatch({ type: 'SET_PENDING_VITALS', values: { spo2: 90 }, readback: 'SpO2 90, confirm?' });
    store.dispatch({ type: 'SET_ER_READY', ids: ['ct'], ready: true });
    const emtScreen = buildAiContext(store.getState(), { role: 'emt' }).screen as Record<string, any>;
    expect(emtScreen.gearChecklist).toMatchObject({ ready: 1, total: 5 });
    expect(emtScreen.gcsPanel.E).toEqual({ value: 2, status: 'confirmed' });
    expect(emtScreen.readbackAwaitingConfirm).toBe('SpO2 90, confirm?');
    const erScreen = buildAiContext(store.getState(), { role: 'er' }).screen as Record<string, any>;
    expect(erScreen.readinessChecklist.items.find((i: { id: string }) => i.id === 'ct')).toMatchObject({ ready: true });
    expect(buildAiContext(store.getState(), { role: 'bystander' }).screen).toBeUndefined();
    expect(JSON.stringify(buildAiContext(store.getState(), { role: 'er' })).length).toBeLessThanOrEqual(3500);
  });
});

describe('one ordered transcript in every tab', () => {
  it('an entry from another tab that arrives a few ms late is inserted in time order', async () => {
    const { createInitialState, reducer } = await import('../../state/reducer');
    let s = reducer(createInitialState(), { type: 'START', caseId: 'GH-T', id: 'a', at: 1000 } as never);
    s = reducer(s, { type: 'ADD_TRANSCRIPT', entry: { speaker: 'bot', text: 'gear brief (EMT tab)' }, id: 'b', at: 1023 } as never);
    s = reducer(s, { type: 'ADD_TRANSCRIPT', entry: { speaker: 'bot', text: 'step card (bystander tab)' }, id: 'c', at: 1019 } as never);
    expect(s.transcript.map((t) => t.ts)).toEqual([1019, 1023]);
  });
});

describe('post-CPR wording is consistent everywhere', () => {
  it('the dispatch alert and the pre-arrival brief say "breathing back after CPR", never "CPR not reported"', async () => {
    const { alertSummaryEn, alertSpeech } = await import('../../logic/dispatchAlert');
    const { buildNextSteps } = await import('../../logic/brief');
    const a = { flags: ['breathing_restored' as const], cpr: false };
    expect(alertSummaryEn(a)).toBe('Road crash. Breathing back after bystander CPR - critical.');
    expect(alertSpeech(a)).toContain('सीपीआर के बाद साँस लौट आई है');
    const { store } = setup();
    store.dispatch({ type: 'ADD_FLAGS', flags: ['breathing_restored'] });
    expect(buildNextSteps(store.getState()).map((x) => x.id)).toContain('rosc');
  });
});
