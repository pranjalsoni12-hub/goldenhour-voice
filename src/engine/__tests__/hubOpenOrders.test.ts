import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiReplier, AiResult } from '../../ai/chatClient';
import { groundAiLines, orderCaution, parseSpecialistNote } from '../../logic/orders';
import { buildHubReport } from '../../logic/hub';
import { StoreCore } from '../../state/storeCore';
import { EmtEngine } from '../emtEngine';
import { ErEngine } from '../erEngine';
import { HubEngine } from '../hubEngine';

/**
 * Live test: Dr. Nair said "give Metoprolol, 30 drops per minute and do not give any kind of
 * antibiotic yet". The Hub AI replied "sending Metoprolol 30 drops/min and the no antibiotics
 * warning to the EMT and ER now" - but neither was in the 6-drug list, nothing was committed,
 * and the EMT and ER never saw an order ("0 orders back").
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const LIVE_NOTE = 'Yeah, give Metoprolol, I think 30 drops per minute and do not give any kind of antibiotic yet because it can clot the blood.';
const r = (reply: string, extra: Partial<AiResult> = {}): AiResult => ({ reply, advanceStep: false, startSteps: false, ...extra });
const fakeAi = (res: AiResult | null): AiReplier & { calls: number } => {
  const ai = { calls: 0, status: () => 'on' as const, ask: async () => (ai.calls++, res) };
  return ai;
};

function setup(ai?: AiReplier) {
  const store = new StoreCore(() => undefined);
  store.dispatch({ type: 'START', caseId: 'GH-HUB-OPEN' });
  store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury', 'breathing_restored'] });
  store.dispatch({ type: 'SAVE_VITALS', values: { spo2: 89, sbp: 100, dbp: 70, gcsE: 2, gcsV: 1, gcsM: 2 } });
  const emt = new EmtEngine(store);
  const er = new ErEngine(store);
  const hub = new HubEngine(store, { ai });
  er.sendHubReport();
  const agent = () => store.getState().hubMessages.filter((m) => m.from === 'agent').map((m) => m.text);
  return { store, emt, er, hub, agent, lastAgent: () => agent()[agent().length - 1] };
}

describe('open drug + contraindication extraction (no 6-drug wall)', () => {
  it('the live note: Metoprolol 30 drops/min + NO antibiotics', () => {
    expect(parseSpecialistNote(LIVE_NOTE)).toEqual({
      orders: [{ key: 'metoprolol', text: 'Metoprolol — 30 drops/min' }],
      dont: [{ key: 'antibiotics', text: 'NO antibiotics' }],
      needsRepeat: [],
    });
  });

  it('any drug after give / start / dijiye, any thing after do not give / avoid / mat dena', () => {
    expect(parseSpecialistNote('give levetiracetam 1 g IV over 10 minutes, no steroids')).toEqual({
      orders: [{ key: 'levetiracetam', text: 'Levetiracetam IV — 1 g over 10 min' }],
      dont: [{ key: 'steroids', text: 'NO steroids' }],
      needsRepeat: [],
    });
    expect(parseSpecialistNote('start atropine 0.6 mg IV')).toMatchObject({ orders: [{ key: 'atropine', text: 'Atropine IV — 0.6 mg' }] });
    expect(parseSpecialistNote('hypertonic saline mat dena, ondansetron 4 mg IV dijiye')).toMatchObject({
      orders: [{ key: 'ondansetron', text: 'Ondansetron IV — 4 mg' }],
      dont: [{ key: 'hypertonic_saline', text: 'NO hypertonic saline' }],
    });
    // an unknown drug name is accepted too - it must come with its dose
    expect(parseSpecialistNote('give tramadol 50 mg IV')).toMatchObject({ orders: [{ key: 'tramadol', text: 'Tramadol IV — 50 mg' }] });
    expect(parseSpecialistNote('start phenytoin')).toMatchObject({ orders: [], needsRepeat: ['the Phenytoin dose or rate'] });
  });

  it('"do" (Hindi two) never turns "do not give" into "2 not give"; findings are never do-not-give', () => {
    expect(parseSpecialistNote("don't give antibiotics").dont).toEqual([{ key: 'antibiotics', text: 'NO antibiotics' }]);
    expect(parseSpecialistNote('no response to pain, pupils unequal')).toEqual({ orders: [], dont: [], needsRepeat: [] });
  });

  it('numbers still must be said: an AI dose that was not spoken is rejected; an AI drug that was not said too', () => {
    const g = groundAiLines('give Metoprolol, 30 drops per minute', ['Metoprolol - 30 drops/min', 'Metoprolol - 40 drops/min', 'Mannitol 20% IV - 30 drops/min']);
    expect(g.kept.map((k) => k.text)).toEqual(['Metoprolol — 30 drops/min']);
    expect(g.rejected).toEqual(['Metoprolol - 40 drops/min', 'Mannitol 20% IV - 30 drops/min']);
    expect(parseSpecialistNote('give metoprolol 200 drops per minute')).toMatchObject({ orders: [], needsRepeat: ['the Metoprolol rate'] });
  });

  it('caution (never blocks): beta-blocker with SBP < 110 or after CPR; sedation with GCS <= 8', () => {
    expect(orderCaution('metoprolol', { sbp: 100, dbp: 70, gcs: 5, afterCpr: true })).toBe('BP 100/70 after CPR — beta-blocker can drop pressure; confirm');
    expect(orderCaution('midazolam', { gcs: 5 })).toBe('GCS 5 — sedation risks the airway; confirm');
    expect(orderCaution('mannitol', { sbp: 100, gcs: 5 })).toBeNull();
  });
});

describe('the Hub agent only confirms what was committed', () => {
  it('the live note commits to the shared case, reaches the EMT card and ER strip, and is confirmed truthfully', async () => {
    const ai = fakeAi(r('Dr. Nair - sending Metoprolol 30 drops per minute and the no antibiotics warning to the EMT and ER now.', { orders: ['Metoprolol - 30 drops/min'], contraindications: ['NO antibiotics'] }));
    const { store, hub, lastAgent } = setup(ai);
    await hub.specialistNote(LIVE_NOTE, 'voice', 'nair');
    const s = store.getState();
    expect(s.specialistOrders).toHaveLength(1);
    expect(s.specialistOrders[0]).toMatchObject({ text: 'Metoprolol — 30 drops/min', status: 'new', caution: 'BP 100/70 after CPR — beta-blocker can drop pressure; confirm' });
    expect(s.doNotGive.map((d) => d.text)).toEqual(['NO antibiotics']);
    // scripted from the committed items - not the AI's "sending ... now" line
    expect(lastAgent()).toBe('Got it, Dr. Nair — sent to the EMT and ER: Metoprolol, 30 drops a minute; no antibiotics. Caution: BP 100/70 after CPR — beta-blocker can drop pressure; confirm.');
    const card = s.hubMessages.find((m) => m.kind === 'orders');
    expect(card?.orderIds).toEqual([s.specialistOrders[0].id]);
  });

  it('nothing committed -> never "sending": the AI claim is replaced by a request for the order', async () => {
    const ai = fakeAi(r('Sending the orders to the EMT and ER now.', { orders: ['Furosemide 40 mg IV'] }));
    const { store, hub, lastAgent } = setup(ai);
    await hub.specialistNote('give it slowly, you know, the usual', 'voice', 'nair');
    expect(store.getState().specialistOrders).toEqual([]);
    expect(lastAgent()).not.toMatch(/\bsent\b|sending/i);
    expect(lastAgent()).toMatch(/say the drug, dose and route/);
  });

  it('"what can we give / avoid?" -> the case facts and a prompt; the agent never prescribes or asks to repeat an unsaid drip', async () => {
    const ai = fakeAi(r('The patient can receive oxygen via non-rebreather mask, IV fluids with isotonic crystalloids, and RSI.', { needsRepeat: ['the drip type and rate'] }));
    const { store, hub, lastAgent } = setup(ai);
    await hub.specialistNote('What are the drugs that we can give to the patient and what are the things that we should avoid?', 'voice', 'nair');
    expect(store.getState().specialistOrders).toEqual([]);
    expect(lastAgent()).toMatch(/^Dr\. Nair, the case: .*GCS 5, SpO2 89, BP 100\/70\. The orders are yours/);
    expect(lastAgent()).not.toMatch(/crystalloid|again/i);
  });

  it('a factual question gets the AI answer when grounded', async () => {
    const ai = fakeAi(r('GCS is 5 — E2 V1 M2.'));
    const { hub, lastAgent } = setup(ai);
    await hub.specialistNote('What is the GCS now?', 'voice', 'nair');
    expect(lastAgent()).toBe('GCS is 5 — E2 V1 M2.');
  });

  it('the case card counts the caller live-link photo too', () => {
    const { store } = setup();
    store.dispatch({ type: 'ADD_MESSAGE', message: { id: 'p1', from: 'bystander', kind: 'photo', imageUrl: 'data:image/png;base64,AA' } });
    expect(buildHubReport(store.getState()).photos).toBe(1);
  });
});
