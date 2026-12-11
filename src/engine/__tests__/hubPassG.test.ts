import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiReplier, AiResult } from '../../ai/chatClient';
import { rosterSummary, SPECIALISTS } from '../../data/specialists';
import { normalizeOrderText, parseSpecialistNote } from '../../logic/orders';
import { StoreCore } from '../../state/storeCore';
import { orderStatusLabel } from '../../components/hub/HubView';
import { EmtEngine } from '../emtEngine';
import { ErEngine } from '../erEngine';
import { HubEngine } from '../hubEngine';

/**
 * Pass G - the airport recording, Doctor's Hub 9:38-12:15: "give them metoprolol basically 30
 * drops per minute something like that" was saved as "Metabolo"; "leg perpendicular to the
 * ground" got "Leg elevation noted" with nothing sent; "do not move …" got "I didn't capture an
 * order … Nothing has gone to the ambulance yet" (false - two items were already with the EMT);
 * "Dose is 30 drops per minute" after "I need the Metabolo dose" got "I didn't capture an order".
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const noted = (reply: string): AiReplier & { calls: number } => {
  const ai = { calls: 0, status: () => 'on' as const, ask: async (): Promise<AiResult> => (ai.calls++, { reply, advanceStep: false, startSteps: false }) };
  return ai;
};

function setup(ai?: AiReplier) {
  const store = new StoreCore(() => undefined);
  store.dispatch({ type: 'START', caseId: 'GH-HUB-G' });
  store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury', 'not_breathing'] });
  store.dispatch({ type: 'SAVE_VITALS', values: { spo2: 90, sbp: 100, dbp: 60 } });
  const emt = new EmtEngine(store);
  const er = new ErEngine(store);
  const hub = new HubEngine(store, ai ? { ai } : {});
  er.sendHubReport();
  const agent = () => store.getState().hubMessages.filter((m) => m.from === 'agent').map((m) => m.text);
  const active = () => store.getState().specialistOrders.filter((o) => o.status !== 'superseded');
  return { store, emt, hub, agent, active, last: () => agent()[agent().length - 1] };
}

describe('fuzzy drug names, hedges and non-drug orders', () => {
  it('"metaprolol" / "meta prolol" / "metabolo" -> Metoprolol; hedges stripped', () => {
    for (const t of ['metaprolol 30 drops per minute', 'meta prolol 30 drops per minute', 'give them a metabolo basically maybe like 30 drops per minute something like that', 'manitol 20% IV 20 drops per minute'])
      expect(parseSpecialistNote(t).orders[0]?.text, t).toMatch(/^(?:Metoprolol — 30 drops\/min|Mannitol 20% IV — 20 drops\/min)$/);
    expect(normalizeOrderText('basically around 30 drops per minute something like that')).toBe('30 drops per minute');
  });

  it('leg raise and spinal immobilisation are ORDERS - never "NO leg perpendicular"', () => {
    const p = parseSpecialistNote('give them metaprolol basically 30 drops per minute, no antibiotics, leg perpendicular');
    expect(p.orders.map((o) => o.text)).toEqual(['Metoprolol — 30 drops/min', 'Elevate legs (passive leg raise)']);
    expect(p.dont.map((d) => d.text)).toEqual(['NO antibiotics']);
    expect(parseSpecialistNote('do not move spinal').orders[0].text).toBe('Strict spinal immobilisation — log-roll only');
    expect(parseSpecialistNote('Ensure the EMT do not move the body in any way').orders[0].key).toBe('spinal_immobilisation');
    expect(parseSpecialistNote("make sure that the patient's leg is perpendicular to the ground").orders[0].key).toBe('leg_raise');
  });
});

describe('the recorded consult commits on try 1 - no dose loop', () => {
  it('every recorded line lands on the first try, with cautions, and no "say it again"', async () => {
    const ai = noted('Leg elevation noted.');
    const { store, hub, active, agent, last } = setup(ai);
    await hub.specialistNote('give them metaprolol basically 30 drops per minute something like that', 'voice');
    expect(ai.calls).toBe(0); // zero-LLM: a clear order is committed at once
    const meto = active().find((o) => o.key === 'metoprolol')!;
    expect(meto.text).toBe('Metoprolol — 30 drops/min');
    expect(meto.caution).toMatch(/BP 100\/60.*beta-blocker/);
    await hub.specialistNote("Can you also make sure that the patient's leg is perpendicular to the ground", 'voice');
    const leg = active().find((o) => o.key === 'leg_raise')!;
    expect(leg.caution).toMatch(/Head injury — leg raise/);
    await hub.specialistNote('Ensure the EMT do not move the body in any way', 'voice');
    expect(active().map((o) => o.key)).toEqual(['metoprolol', 'leg_raise', 'spinal_immobilisation']);
    expect(agent().some((t) => /again|once more|didn't capture/i.test(t))).toBe(false);
    // Re-stating an order already with the EMT: its live status, never a re-send or a loop.
    store.dispatch({ type: 'ORDER_STATUS', ids: null, status: 'acknowledged' });
    await hub.specialistNote("I've already told the ambulance give them a metabolo basically maybe like 30 drops per minute", 'voice');
    expect(last()).toMatch(/^Dr\. Nair, already with the EMT: Metoprolol — 30 drops\/min · acknowledged \d\d:\d\d\.$/);
    expect(active().filter((o) => o.key === 'metoprolol')).toHaveLength(1);
  });

  it('a missing dose is asked ONCE; "dose is 30 drops per minute" completes that drug', async () => {
    const { hub, active, agent, last } = setup();
    await hub.specialistNote('give metoprolol', 'voice');
    expect(last()).toMatch(/I need the Metoprolol dose or rate — say it once more\? Nothing has gone to the ambulance yet\./);
    await hub.specialistNote('Dose is 30 drops per minute', 'voice');
    expect(active().map((o) => o.text)).toEqual(['Metoprolol — 30 drops/min']);
    expect(agent().filter((t) => /once more/.test(t))).toHaveLength(1);
  });

  it('a second miss for the same drug never asks again: sent flagged "dose to confirm by phone"', async () => {
    const { hub, active, agent, last } = setup();
    await hub.specialistNote('give metoprolol', 'voice');
    await hub.specialistNote('give metoprolol', 'voice');
    expect(agent().filter((t) => /once more/.test(t))).toHaveLength(1);
    expect(last()).toBe("Dr. Nair, I've sent Metoprolol to the EMT with the dose to confirm by phone — I won't ask again.");
    expect(active()[0]).toMatchObject({ text: 'Metoprolol — dose to confirm by phone' });
  });

  it('"Nothing has gone to the ambulance yet" only when nothing has; an AI "noted" is never spoken for nothing committed', async () => {
    const { hub, last } = setup(noted('Spinal precautions noted.'));
    await hub.specialistNote('give them metoprolol 30 drops per minute and do not give antibiotics', 'voice');
    await hub.specialistNote('give the patient something strong', 'voice');
    expect(last()).not.toMatch(/Nothing has gone|Strong/);
    expect(last()).toMatch(/^Dr\. Nair, I didn't capture an order — say the drug, dose and route\. Nothing new sent — the EMT already has Metoprolol — 30 drops\/min · sent \d\d:\d\d; NO antibiotics\./);
    await hub.specialistNote('Can you please send it to the ambulance', 'voice');
    expect(last()).toMatch(/^Dr\. Nair, the EMT has: Metoprolol/);
    expect(last()).not.toMatch(/noted/i);
  });
});

describe('roster + acknowledgement sync', () => {
  it('"6 doctors notified · 4 online": Nair, Rao, Menon, Verma online; Kulkarni in OT; Deshmukh notified', () => {
    expect(rosterSummary()).toBe('6 doctors notified · 4 online');
    expect(SPECIALISTS.filter((s) => s.status === 'Online').map((s) => s.id)).toEqual(['nair', 'rao', 'menon', 'verma']);
    expect(SPECIALISTS.find((s) => s.id === 'kulkarni')?.status).toBe('In OT');
    expect(SPECIALISTS.find((s) => s.id === 'deshmukh')?.status).toBe('Notified');
  });

  it('EMT "orders acknowledged" by voice stamps every order AND do-not-give - shown on the Hub and ER as "✓ Acknowledged by EMT · HH:MM"', async () => {
    const { store, emt, hub, active } = setup();
    await hub.specialistNote('give metoprolol 30 drops per minute, do not give antibiotics', 'voice');
    emt.handleUtterance('orders acknowledged', 1);
    const o = active()[0];
    expect(o.status).toBe('acknowledged');
    expect(orderStatusLabel(o)).toMatch(/^✓ Acknowledged by EMT · \d\d:\d\d$/);
    expect(store.getState().doNotGive[0].ackAt).toBeTypeOf('number');
    emt.handleUtterance('metoprolol started', 1);
    expect(orderStatusLabel(active()[0])).toMatch(/^Started · \d\d:\d\d$/);
  });
});
