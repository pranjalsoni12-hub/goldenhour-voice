import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiReplier, AiResult } from '../../ai/chatClient';
import { QUICK_ORDERS } from '../../data/specialists';
import { emtOrderAnnouncement, isHubRequest } from '../../logic/hub';
import { groundAiLines, mergeOrders, parseSpecialistNote } from '../../logic/orders';
import { buildHandoverReport } from '../../report/handoverReport';
import { buildReferralEmail } from '../../report/referralEmail';
import { StoreCore } from '../../state/storeCore';
import { EmtEngine } from '../emtEngine';
import { ErEngine } from '../erEngine';
import { HubEngine } from '../hubEngine';
import { handleChat, HUB_PROMPT } from '../../../api/chat';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const NAIR_NOTE = 'Start Mannitol 20% IV drip at 20 to 30 drops per minute, keep head elevated 30 degrees, and strictly avoid hypotonic fluids like D5W or nasal intubation.';

function setup(ai?: AiReplier) {
  const store = new StoreCore(() => undefined);
  store.dispatch({ type: 'START', caseId: 'GH-HUB' });
  store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury', 'unconscious'] });
  store.dispatch({ type: 'SAVE_VITALS', values: { spo2: 90, sbp: 100, dbp: 80, gcsE: 1, gcsV: 1, gcsM: 1 } });
  const emt = new EmtEngine(store);
  const er = new ErEngine(store);
  const hub = new HubEngine(store, { ai });
  const bot = () => store.getState().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);
  return { store, emt, er, hub, bot, lastBot: () => bot()[bot().length - 1] };
}

describe('specialist orders: exact, number-safe extraction', () => {
  it('Dr. Nair\'s voice note -> orders + do-not-give, numbers exactly as said', () => {
    expect(parseSpecialistNote(NAIR_NOTE)).toEqual({
      orders: [
        { key: 'mannitol', text: 'Mannitol 20% IV drip — 20–30 drops/min' },
        { key: 'head_elevation', text: 'Elevate head 30°' },
      ],
      dont: [
        { key: 'hypotonic', text: 'NO hypotonic fluids (D5W)' },
        { key: 'nasal_intubation', text: 'NO nasal intubation' },
      ],
      needsRepeat: [],
    });
  });

  it('Hinglish note with Hindi numbers; "1 g over 10 minutes" is 1 g (never the last number)', () => {
    expect(parseSpecialistNote('Mannitol bees percent IV drip chalu karo, bees se tees drops per minute, D5W mat dijiye').orders[0].text).toBe('Mannitol 20% IV drip — 20–30 drops/min');
    expect(parseSpecialistNote('Give TXA 1 g IV over 10 minutes').orders[0].text).toBe('Tranexamic acid (TXA) IV — 1 g over 10 min');
  });

  it('a missing or implausible rate is HELD and asked again, never sent', () => {
    expect(parseSpecialistNote('Start mannitol at 200 drops per minute')).toMatchObject({ orders: [], needsRepeat: ['the Mannitol rate'] });
    expect(parseSpecialistNote('Start mannitol drip')).toMatchObject({ orders: [], needsRepeat: ['the Mannitol dose or rate'] });
  });

  it('an AI line with a number nobody said is rejected', () => {
    const r = groundAiLines('Start Mannitol 20% IV drip at 20 to 30 drops per minute', ['Mannitol 20% IV drip - 20-30 drops/min', 'Mannitol 25% IV - 40 drops/min']);
    expect(r.kept.map((k) => k.text)).toEqual(['Mannitol 20% IV drip — 20–30 drops/min']);
    expect(r.rejected).toEqual(['Mannitol 25% IV - 40 drops/min']);
  });

  it('same specialist re-orders -> supersede; a colleague orders differently -> CONFLICT; D5W vs "no hypotonic" -> CONFLICT', () => {
    const base = { by: 'Dr. Arvind Nair · Neurosurgery', specialistId: 'nair', at: 1 };
    let m = mergeOrders([], [], { ...base, noteId: 'n1', orders: [{ id: 'a', key: 'mannitol', text: 'Mannitol 20% IV drip — 20–30 drops/min' }], dont: [{ id: 'x', key: 'hypotonic', text: 'NO hypotonic fluids (D5W)' }] });
    m = mergeOrders(m.orders, m.dont, { ...base, noteId: 'n2', orders: [{ id: 'b', key: 'mannitol', text: 'Mannitol 20% IV drip — 30–40 drops/min' }], dont: [] });
    expect(m.orders.map((o) => [o.id, o.status])).toEqual([['a', 'superseded'], ['b', 'new']]);
    m = mergeOrders(m.orders, m.dont, { by: 'Dr. Vikram Rao · Trauma Surgery', specialistId: 'rao', at: 2, noteId: 'n3', orders: [{ id: 'c', key: 'mannitol', text: 'Mannitol 20% IV — 10–20 drops/min' }], dont: [] });
    expect(m.orders.find((o) => o.id === 'b')?.status).toBe('conflict');
    expect(m.orders.find((o) => o.id === 'c')?.status).toBe('conflict');
    m = mergeOrders(m.orders, m.dont, { by: 'Dr. Vikram Rao · Trauma Surgery', specialistId: 'rao', at: 3, noteId: 'n4', orders: [{ id: 'd', key: 'd5w', text: 'D5W (5% dextrose) IV — 500 ml' }], dont: [] });
    expect(m.orders.find((o) => o.id === 'd')).toMatchObject({ status: 'conflict', conflictWith: 'x' });
  });
});

describe('ER -> Doctor\'s Hub -> EMT -> ER', () => {
  it('"Send report to Doctor\'s Hub" (voice) posts the case card + a 1-2 sentence brief', () => {
    expect(isHubRequest("Send report to Doctor's Hub")).toBe(true);
    expect(isHubRequest('escalate to specialists')).toBe(true);
    expect(isHubRequest('alert Doctors Hub')).toBe(true);
    const { store, er, lastBot } = setup();
    er.handleUtterance("Send report to Doctor's Hub", 1);
    const s = store.getState();
    expect(s.hubReport).toMatchObject({ caseId: 'GH-HUB', triage: 'RED', gcs: 3 });
    expect(s.hubReport!.brief).toMatch(/^Incoming RED trauma(, \d+ minutes? out)? — suspected head injury.*GCS 3, SpO2 90, BP 100\/80\. Need pre-hospital treatment orders and contraindications for the EMT\.$/);
    expect(s.hubMessages.map((m) => m.kind)).toEqual(['report', 'text']);
    expect(lastBot()).toMatch(/^Report sent to the Doctor's Hub/);
  });

  it('a specialist voice note becomes orders on the EMT (read out, acknowledged, started) and in the ER report + PDF', async () => {
    const { store, er, hub, emt, bot } = setup();
    er.sendHubReport();
    store.setLocal({ view: 'emt' });
    store.setLocal({ hubSpecialist: 'nair' });
    await hub.specialistNote(NAIR_NOTE, 'voice');
    await vi.advanceTimersByTimeAsync(300);
    let s = store.getState();
    expect(s.specialistOrders.map((o) => o.text)).toEqual(['Mannitol 20% IV drip — 20–30 drops/min', 'Elevate head 30°']);
    expect(s.doNotGive.map((d) => d.text)).toEqual(['NO hypotonic fluids (D5W)', 'NO nasal intubation']);
    const confirm = s.hubMessages.find((m) => m.kind === 'orders');
    expect(confirm?.text).toBe('Got it, Dr. Nair — sent to the EMT and ER: Mannitol 20% IV drip, 20 to 30 drops a minute, elevate head 30 degrees; no hypotonic fluids, no nasal intubation.');
    // EMT screen: the order and the contraindication read out in two sentences.
    expect(bot()).toContain(
      'New order from Dr. Arvind Nair: Mannitol 20% IV drip, 20 to 30 drops a minute; elevate head 30 degrees. Do not give hypotonic fluids or nasal intubation — say started when it is running.',
    );
    emt.handleUtterance('ऑर्डर मिल गया', 1);
    emt.handleUtterance('Mannitol started', 1);
    s = store.getState();
    expect(s.specialistOrders[0]).toMatchObject({ status: 'started' });
    expect(s.specialistOrders[0].ackAt).toBeGreaterThan(0);
    expect(s.specialistOrders[1]).toMatchObject({ status: 'acknowledged' });
    const report = buildHandoverReport(s);
    expect(report.specialistOrders.map((o) => o.status)).toEqual(['started', 'acknowledged']);
    expect(report.doNotGive).toHaveLength(2);
    er.handleUtterance('refer to Electronic City', 1);
    expect(buildReferralEmail(store.getState()).fields.find((f) => f.label === 'Do NOT give')?.value).toBe('NO hypotonic fluids (D5W); NO nasal intubation');
  });

  it('an unclear dose is held: nothing goes to the ambulance, the Hub asks again', async () => {
    const { store, hub } = setup();
    await hub.specialistNote('start mannitol drip', 'voice', 'nair');
    const s = store.getState();
    expect(s.specialistOrders).toHaveLength(0);
    expect(s.hubMessages[s.hubMessages.length - 1].text).toBe('Dr. Nair, I need the Mannitol dose or rate — say it once more? Nothing has gone to the ambulance yet.');
  });

  it('the AI\'s extra order with an invented number never reaches the EMT', async () => {
    const ai: AiReplier = {
      status: () => 'on',
      ask: vi.fn(async () => ({ reply: 'Sending Mannitol 25% at 40 drops a minute to the EMT.', orders: ['Mannitol 25% IV - 40 drops/min', 'Elevate head 30 degrees'], advanceStep: false, startSteps: false }) as AiResult),
    };
    const { store, hub } = setup(ai);
    await hub.specialistNote('keep head elevated 30 degrees', 'voice', 'nair');
    const s = store.getState();
    expect(s.specialistOrders.map((o) => o.text)).toEqual(['Elevate head 30°']);
    expect(s.hubMessages[s.hubMessages.length - 1].text).not.toContain('25%'); // the AI's ungrounded line is not spoken
  });

  it('quick protocol chips parse like a voice note; conflicting orders tell the EMT to hold', () => {
    for (const q of QUICK_ORDERS) expect(parseSpecialistNote(q.text).orders.length, q.id).toBeGreaterThan(0);
    const line = emtOrderAnnouncement([{ id: 'c', noteId: 'n', by: 'x', specialistId: 'rao', at: 1, text: 'Mannitol 20% IV — 10–20 drops/min', key: 'mannitol', status: 'conflict' }], []);
    expect(line).toBe('Conflicting orders on Mannitol 20% IV — hold it, the Hub is confirming.');
  });
});

describe('/api/chat hub role', () => {
  it('returns orders / contraindications / needsRepeat lists; drug words are allowed for the hub only', async () => {
    const content = JSON.stringify({ reply: 'Got it, Dr. Nair - sending Mannitol 20-30 drops a minute to the EMT and ER now.', orders: ['Mannitol 20% IV drip - 20-30 drops/min'], contraindications: ['NO hypotonic fluids (D5W)'], needsRepeat: [] });
    const f = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 }));
    const r = await handleChat({ utterance: NAIR_NOTE, role: 'hub', context: { specialist: 'Dr. Arvind Nair' } }, { GROQ_API_KEY: 'g' }, f);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ orders: ['Mannitol 20% IV drip - 20-30 drops/min'], contraindications: ['NO hypotonic fluids (D5W)'] });
    expect(HUB_PROMPT).toContain('NEVER add a drug, dose, rate, route or number that was not said');
  });
});
