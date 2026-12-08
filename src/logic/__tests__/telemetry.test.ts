import { describe, expect, it } from 'vitest';
import { HOSPITALS, hospitalById } from '../../data/hospitals';
import { AmbulanceSim } from '../../engine/ambulanceSim';
import type { SharedAction, SharedActionBody } from '../../state/actions';
import { createInitialState, reducer } from '../../state/reducer';
import { StoreCore } from '../../state/storeCore';
import type { SharedState } from '../../types';
import { ACCIDENT_SITE, BASE, computeEta, haversineKm, ROAD_FACTOR, SPEED_KMH } from '../geo';
import { advanceAmbulance, formatEta, mapsLink, routeBadge } from '../telemetry';

const T0 = 1_800_000_000_000;
let n = 0;
const at = (s: SharedState, body: SharedActionBody, t: number) => reducer(s, { ...body, id: `t${n++}`, at: t } as SharedAction);

function dispatched(flags: SharedActionBody[] = []): SharedState {
  let s = at(createInitialState(), { type: 'START', caseId: 'GH-T' }, T0);
  for (const f of flags) s = at(s, f, T0);
  return at(s, { type: 'DISPATCH_AMBULANCE' }, T0);
}
const update = (s: SharedState, t: number) => at(s, { type: 'UPDATE_AMBULANCE_POS' }, t);
const sec = (x: number) => T0 + x * 1000;

describe('geo math', () => {
  it('Haversine distance and the road ETA formula (x1.35 at 35 km/h)', () => {
    expect(haversineKm(BASE, ACCIDENT_SITE)).toBeCloseTo(3.159, 2);
    expect(haversineKm(ACCIDENT_SITE, ACCIDENT_SITE)).toBe(0);
    const eta = computeEta(BASE, ACCIDENT_SITE);
    expect(eta.distanceKm).toBeCloseTo(haversineKm(BASE, ACCIDENT_SITE) * ROAD_FACTOR, 9);
    expect(eta.etaSeconds).toBe(Math.round((eta.distanceKm / SPEED_KMH) * 3600));
    expect(eta).toMatchObject({ etaSeconds: 439, etaMins: 7 });
    expect(formatEta(439)).toBe('7 min 19 sec');
    expect(formatEta(45)).toBe('45 sec');
  });

  it('hospital distance / ETA come from their coordinates with the same formula (minutes unchanged)', () => {
    expect(HOSPITALS.map((h) => h.etaMins)).toEqual([6, 11, 13, 15, 19]);
    for (const h of HOSPITALS) expect(h.etaMins).toBe(computeEta(ACCIDENT_SITE, h).etaMins);
    expect(hospitalById('ecity-trauma')?.distanceKm).toBe(6.4);
  });

  it('free Google Maps directions link', () => {
    expect(mapsLink(BASE, ACCIDENT_SITE)).toBe(
      'https://www.google.com/maps/dir/?api=1&origin=12.87100,77.64800&destination=12.84520,77.66020&travelmode=driving',
    );
  });
});

describe('two-stop 108 telemetry', () => {
  it('dispatch: at the base, both legs computed, hospital leg goes via the accident site', () => {
    const a = dispatched().ambulance!;
    expect(a).toMatchObject({ unitId: 'KA-01-G-108', status: 'dispatched', leg: 'scene', lat: BASE.lat, lng: BASE.lng, hospitalId: 'hosur-road-general' });
    expect(a.toScene.etaSeconds).toBe(439);
    expect(a.toHospital).toMatchObject({ viaScene: true, etaSeconds: 439 + 360 });
    expect(a.toHospital.distanceKm).toBeCloseTo(a.toScene.distanceKm + 3.5, 1);
  });

  it('counts down in real time, arrives at the scene and waits there for the crew', () => {
    let s = dispatched();
    s = update(s, sec(60));
    expect(s.ambulance).toMatchObject({ status: 'en_route_scene' });
    expect(Math.abs(s.ambulance!.toScene.etaSeconds - (439 - 60))).toBeLessThanOrEqual(1);
    s = update(s, sec(500));
    expect(s.ambulance).toMatchObject({ status: 'at_scene', lat: ACCIDENT_SITE.lat, lng: ACCIDENT_SITE.lng, toScene: { distanceKm: 0, etaSeconds: 0 } });
    s = update(s, sec(900));
    expect(s.ambulance?.status).toBe('at_scene'); // no pickup until handoff
  });

  it('pickup on handoff: direct to the hospital (snapped to the scene if early), then at the hospital', () => {
    let s = update(dispatched(), sec(100));
    s = at(s, { type: 'HANDOFF', by: 'bystander' }, sec(100));
    expect(s.ambulance).toMatchObject({ leg: 'hospital', status: 'en_route_hospital', lat: ACCIDENT_SITE.lat, toScene: { etaSeconds: 0 } });
    expect(s.ambulance?.toHospital).toMatchObject({ viaScene: false, etaSeconds: 360 });
    s = update(s, sec(500));
    expect(s.ambulance).toMatchObject({ status: 'at_hospital', toHospital: { etaSeconds: 0 } });
    // EMT "arrived" is a pickup too.
    const e = at(update(dispatched(), sec(10)), { type: 'SET_ARRIVED' }, sec(20));
    expect(e.ambulance?.leg).toBe('hospital');
  });

  it('pause / x10 continue from exactly where the unit is (no jump)', () => {
    let s = update(dispatched(), sec(120));
    const before = advanceAmbulance(s.ambulance!, sec(150));
    s = at(s, { type: 'SET_AMBULANCE_RATE', rate: 10 }, sec(150));
    expect(s.ambulance).toMatchObject({ rate: 10, lat: before.lat, lng: before.lng });
    expect(s.ambulance!.toScene.etaSeconds).toBe(before.toScene.etaSeconds);
    s = update(s, sec(160)); // 10 s at x10 = 100 s of driving
    expect(Math.abs(before.toScene.etaSeconds - s.ambulance!.toScene.etaSeconds - 100)).toBeLessThanOrEqual(1);
    const at160 = s.ambulance!;
    s = at(s, { type: 'SET_AMBULANCE_RATE', rate: 0 }, sec(160));
    s = update(s, sec(400));
    expect(s.ambulance).toMatchObject({ rate: 0, lat: at160.lat, lng: at160.lng });
  });

  it('DIVERT before pickup keeps Stop 1 and only changes the onward hospital', () => {
    let s = update(dispatched(), sec(60));
    const pos = advanceAmbulance(s.ambulance!, sec(90));
    s = at(s, { type: 'DIVERT', to: 'ecity-trauma', reason: 'needs Neurosurgery' }, sec(90));
    expect(s.destinationId).toBe('ecity-trauma');
    expect(s.ambulance).toMatchObject({ leg: 'scene', hospitalId: 'ecity-trauma', lat: pos.lat, lng: pos.lng });
    expect(s.ambulance!.toHospital).toMatchObject({ viaScene: true, etaSeconds: pos.toScene.etaSeconds + 660 });
    expect(routeBadge(s)).toBe('diverted');
  });

  it('DIVERT after pickup turns towards the new hospital from the current position', () => {
    let s = at(update(dispatched(), sec(10)), { type: 'HANDOFF', by: 'bystander' }, sec(10));
    s = update(s, sec(130));
    const pos = advanceAmbulance(s.ambulance!, sec(150));
    s = at(s, { type: 'DIVERT', to: 'ecity-trauma', reason: 'needs Neurosurgery' }, sec(150));
    expect(s.ambulance).toMatchObject({ leg: 'hospital', hospitalId: 'ecity-trauma', lat: pos.lat, lng: pos.lng });
    expect(s.ambulance!.toHospital.etaSeconds).toBe(computeEta(pos, hospitalById('ecity-trauma')!).etaSeconds);
    s = update(s, sec(150 + 2000));
    expect(s.ambulance).toMatchObject({ status: 'at_hospital', lat: hospitalById('ecity-trauma')!.lat });
  });

  it('ACCEPT keeps the route and shows the confirmed badge', () => {
    const s = at(update(dispatched(), sec(30)), { type: 'ACCEPT_PATIENT' }, sec(40));
    expect(routeBadge(s)).toBe('confirmed');
    expect(s.ambulance?.hospitalId).toBe('hosur-road-general');
  });

  it('stale or repeated updates are no-ops (several tabs may send them)', () => {
    const s = update(dispatched(), sec(60));
    expect(update(s, sec(60))).toBe(s);
    expect(update(s, sec(30))).toBe(s);
  });

  it('the trauma-bay ETA follows the live telemetry; manual ETA nudges are ignored while it is live', () => {
    // Alert first (default estimate), then dispatch: the alert switches to the telemetry ETA.
    let s = dispatched([{ type: 'ADD_FLAGS', flags: ['suspected_head_injury'] }]);
    expect(s.erAlert?.etaAt).toBe(T0 + s.ambulance!.toHospital.etaSeconds * 1000);
    s = at(createInitialState(), { type: 'START', caseId: 'GH-T2' }, T0);
    s = at(s, { type: 'DISPATCH_AMBULANCE' }, T0);
    s = at(s, { type: 'ADD_FLAGS', flags: ['suspected_head_injury'] }, sec(5));
    expect(s.erAlert?.etaAt).toBe(sec(5) + advanceAmbulance(s.ambulance!, sec(5)).toHospital.etaSeconds * 1000);
    s = at(s, { type: 'DIVERT', to: 'ecity-trauma', reason: 'x' }, sec(20));
    expect(s.erAlert?.etaAt).toBe(sec(20) + s.ambulance!.toHospital.etaSeconds * 1000);
    expect(at(s, { type: 'SET_ETA', deltaMs: 300_000 }, sec(25)).erAlert?.etaAt).toBe(s.erAlert?.etaAt);
  });

  it('RESET / START clear the unit; no dispatch before a case', () => {
    expect(at(createInitialState(), { type: 'DISPATCH_AMBULANCE' }, T0).ambulance).toBeNull();
    expect(at(dispatched(), { type: 'START', caseId: 'GH-NEW' }, sec(1)).ambulance).toBeNull();
    expect(at(dispatched(), { type: 'RESET' }, sec(1)).ambulance).toBeNull();
  });
});

describe('ambulance simulation driver', () => {
  /** Store handle on the same fake clock as the driver. */
  function fakeStore(clock: () => number) {
    let state = dispatched();
    const sent: string[] = [];
    const handle = {
      getState: () => state,
      dispatch: (b: SharedActionBody) => {
        sent.push(b.type);
        state = at(state, b, clock());
      },
    };
    return { handle: handle as unknown as StoreCore, sent, get state() { return state; } };
  }

  it('commits status changes from any tab and periodic snapshots only from the owner', () => {
    let now = T0 + 2000;
    const store = fakeStore(() => now);
    const viewer = new AmbulanceSim(store.handle, () => false, () => now);
    const owner = new AmbulanceSim(store.handle, () => true, () => now);
    expect(viewer.tick()).toBe(true); // dispatched -> en_route_scene is a status change
    expect(store.state.ambulance?.status).toBe('en_route_scene');
    now += 6000;
    expect(viewer.tick()).toBe(false); // nothing new for a non-owner
    expect(owner.tick()).toBe(true); // owner refreshes the snapshot
    now += 1000;
    expect(owner.tick()).toBe(false); // not again within 5 s
    now = T0 + 600_000;
    expect(viewer.tick()).toBe(true); // arrival at the scene is committed by anyone
    expect(store.state.ambulance?.status).toBe('at_scene');
    now += 60_000;
    expect(owner.tick()).toBe(false); // parked at the scene: nothing to refresh
  });
});
