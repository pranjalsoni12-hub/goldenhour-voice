import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hospitalById } from '../../data/hospitals';
import { EmtEngine } from '../../engine/emtEngine';
import type { SharedAction, SharedActionBody } from '../../state/actions';
import { createInitialState, reducer } from '../../state/reducer';
import { StoreCore } from '../../state/storeCore';
import type { SharedState } from '../../types';
import { ambulanceEtaAnswer } from '../clinicalQa';
import { ACCIDENT_SITE } from '../geo';
import { routeLines, routeMapModel } from '../telemetry';

const T0 = 1_800_000_000_000;
const sec = (x: number) => T0 + x * 1000;
let n = 0;
const apply = (s: SharedState, body: SharedActionBody, t: number) => reducer(s, { ...body, id: `r${n++}`, at: t } as SharedAction);
const dispatched = () => apply(apply(createInitialState(), { type: 'START', caseId: 'GH-R' }, T0), { type: 'DISPATCH_AMBULANCE' }, T0);

describe('route lines (EMT / ER banners, tracker)', () => {
  it('before pickup: both stops, the hospital via the accident site, Maps to the accident site', () => {
    const l = routeLines(dispatched(), sec(60))!;
    expect(l.erStatus).toBe('108 En Route to Scene');
    expect(l.stop1).toMatch(/^Stop 1 · Accident Site: 3\.\d km · 6 min 1\d sec$/);
    expect(l.stop2).toMatch(/^Stop 2 · Hosur Road General Hospital: \d+\.\d km · 1[23] min \(via accident site\)$/);
    expect(l.navigate.href).toContain(`destination=${ACCIDENT_SITE.lat.toFixed(5)},${ACCIDENT_SITE.lng.toFixed(5)}`);
    expect(routeLines(dispatched(), sec(600))).toMatchObject({ erStatus: 'At Scene', stop1: 'Stop 1 · Accident Site: arrived' });
  });

  it('after pickup: "En Route to …", flipping to "REFERRED → …" with a new distance / ETA, Maps to the hospital', () => {
    let s = apply(dispatched(), { type: 'HANDOFF', by: 'bystander' }, sec(10));
    const before = routeLines(s, sec(40))!;
    expect(before.stop1).toBeNull();
    expect(before.stop2).toMatch(/^En Route to Hosur Road General Hospital: \d\.\d km · [56] min$/);
    expect(before.erStatus).toMatch(/^Inbound to ER · \d\.\d km · [56] min$/);
    const ecity = hospitalById('ecity-trauma')!;
    const general = hospitalById('hosur-road-general')!;
    expect(before.navigate.href).toContain(`destination=${general.lat.toFixed(5)},${general.lng.toFixed(5)}`);
    expect(before.navigate.href).toMatch(/^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&origin=/);
    s = apply(s, { type: 'DIVERT', to: 'ecity-trauma', reason: 'needs Neurosurgery' }, sec(40));
    const after = routeLines(s, sec(40))!;
    expect(after.stop2).toMatch(/^REFERRED → Electronic City Trauma Centre · \d+\.\d km · \d+ min$/);
    expect(after.badge).toBe('diverted');
    expect(after.navigate.href).toContain(`destination=${ecity.lat.toFixed(5)},${ecity.lng.toFixed(5)}`);
    expect(after.stop2).not.toBe(before.stop2);
    s = apply(s, { type: 'ACCEPT_PATIENT' }, sec(50));
    expect(routeLines(s, sec(50))).toMatchObject({ badge: 'confirmed', stop2: expect.stringMatching(/^En Route to Electronic City Trauma Centre/) });
    expect(routeLines(s, sec(5000))).toMatchObject({ erStatus: 'Arrived at ER', stop2: 'Arrived at Electronic City Trauma Centre' });
  });

  it('no unit, no lines', () => {
    expect(routeLines(createInitialState(), T0)).toBeNull();
    expect(routeMapModel(createInitialState(), T0)).toBeNull();
  });
});

describe('route mini-map model', () => {
  it('projects the unit, Stop 1 and Stop 2 inside the view box; live leg + onward leg before pickup', () => {
    const m = routeMapModel(dispatched(), sec(60))!;
    for (const p of [m.ambulance, m.scene, m.hospital]) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(m.width);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(m.height);
    }
    expect(m.paths.map((p) => [p.id, p.tone])).toEqual([
      ['toScene', 'live'],
      ['onward', 'onward'],
    ]);
    expect(m.scene.done).toBe(false);
    expect(m.hospital).toMatchObject({ id: 'hosur-road-general', label: 'Hosur Road General Hospital' });
  });

  it('a divert redraws Stop 2 at the new hospital, keeps the old one faint, and marks the route DIVERTED', () => {
    const s = apply(dispatched(), { type: 'DIVERT', to: 'ecity-trauma', reason: 'x' }, sec(30));
    const m = routeMapModel(s, sec(30))!;
    expect(m.hospital.id).toBe('ecity-trauma');
    expect(m.previous?.label).toBe('Hosur Road General Hospital');
    expect(m.paths.find((p) => p.id === 'onward')?.tone).toBe('diverted');
    expect(m.paths.find((p) => p.id === 'previous')?.tone).toBe('old');
    expect(m.badge).toBe('diverted');
  });

  it('after pickup: Stop 1 ticked, a direct leg; accept turns it green', () => {
    let s = apply(dispatched(), { type: 'HANDOFF', by: 'bystander' }, sec(10));
    s = apply(s, { type: 'ACCEPT_PATIENT' }, sec(20));
    const m = routeMapModel(s, sec(30))!;
    expect(m.scene.done).toBe(true);
    expect(m.paths).toEqual([expect.objectContaining({ id: 'onward', tone: 'confirmed' })]);
    expect(m.badge).toBe('confirmed');
  });
});

describe('EMT "What\'s our ETA?" / "How far are we?" from live telemetry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  function setup() {
    const store = new StoreCore(() => undefined, 'route-emt', { ephemeral: true });
    store.setLocal({ online: true, simulateOffline: false, view: 'er' });
    const emt = new EmtEngine(store);
    const lastBot = () => store.getState().transcript.filter((t) => t.speaker === 'bot').pop()?.text;
    store.dispatch({ type: 'START', caseId: 'GH-EMT-ETA' });
    store.dispatch({ type: 'DISPATCH_AMBULANCE' });
    return { store, emt, lastBot };
  }

  it('before pickup both legs, after pickup the hospital leg, after a divert the new hospital', async () => {
    const { store, emt, lastBot } = setup();
    await vi.advanceTimersByTimeAsync(60_000);
    emt.handleUtterance("What's our ETA?", 1);
    expect(lastBot()).toMatch(/^Accident site 3\.\d km, about 6 minutes\. Then Hosur Road General Hospital, about 1[23] minutes in total\.$/);
    store.dispatch({ type: 'HANDOFF', by: 'emt' });
    emt.handleUtterance('How far are we?', 1);
    expect(lastBot()).toMatch(/^Hosur Road General Hospital: 3\.5 km, about 6 minutes\.$/);
    store.dispatch({ type: 'DIVERT', to: 'ecity-trauma', reason: 'needs Neurosurgery' });
    emt.handleUtterance("what's the ETA?", 1);
    expect(lastBot()).toMatch(/^Diverted to Electronic City Trauma Centre: 6\.4 km, about 11 minutes\.$/);
    expect(ambulanceEtaAnswer(createInitialState(), T0)).toBeNull();
    emt.handleUtterance('ambulance is two minutes away', 1); // a statement, not a question
    expect(lastBot()).not.toMatch(/minutes\.$/);
  });

  it('manual ETA nudges get the live-GPS answer instead', () => {
    const { store, emt, lastBot } = setup();
    store.dispatch({ type: 'SEND_ER_ALERT' });
    const etaAt = store.getState().erAlert!.etaAt;
    emt.adjustEta(5);
    expect(store.getState().erAlert!.etaAt).toBe(etaAt);
    expect(lastBot()).toMatch(/^ETA is live from the ambulance GPS\. Accident site/);
  });
});
