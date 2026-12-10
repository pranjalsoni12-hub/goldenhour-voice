import { describe, expect, it } from 'vitest';
import { HOSPITALS, hospitalById, NEAREST_HOSPITAL_ID } from '../../data/hospitals';
import { createInitialState, reducer } from '../../state/reducer';
import type { SharedAction, SharedActionBody } from '../../state/actions';
import { capabilityGaps, cprStartedAt, destinationOf, rankDiversions, requiredSpecialties } from '../referral';

let n = 0;
const act = (body: SharedActionBody, at = 1000 + n): SharedAction => ({ ...body, id: `a${++n}`, at }) as SharedAction;
const run = (...bodies: SharedActionBody[]) => bodies.reduce((s, b) => reducer(s, act(b)), createInitialState());

describe('hospital data (fictional corridor)', () => {
  it('has 5 corridor hospitals with the full field set', () => {
    expect(HOSPITALS).toHaveLength(5);
    for (const h of HOSPITALS) {
      expect(h).toEqual(
        expect.objectContaining({ id: expect.any(String), name: expect.not.stringContaining('(demo)'), distanceKm: expect.any(Number), etaMins: expect.any(Number), icuBedsAvailable: expect.any(Number), onDutyDoctor: expect.any(String) }),
      );
      expect(h.specialties.length).toBeGreaterThan(0);
    }
    expect(NEAREST_HOSPITAL_ID).toBe('hosur-road-general');
  });
});

describe('capability mismatch', () => {
  it('maps injuries to specialties', () => {
    expect(requiredSpecialties(['suspected_head_injury', 'severe_bleeding']).map((r) => r.specialty)).toEqual(['Neurosurgery', 'Level-1 Trauma']);
    expect(requiredSpecialties(['unconscious', 'suspected_head_injury'])).toHaveLength(1); // merged reasons
    expect(requiredSpecialties(['chest_pain'])[0].specialty).toBe('Cardiac Cath Lab');
    expect(requiredSpecialties([])).toEqual([]);
  });

  it('severe head trauma at a hospital without Neurosurgery is a mismatch', () => {
    const nearest = hospitalById('hosur-road-general')!;
    expect(capabilityGaps(nearest, ['suspected_head_injury']).map((g) => g.specialty)).toEqual(['Neurosurgery']);
    expect(capabilityGaps(hospitalById('ecity-trauma')!, ['suspected_head_injury', 'severe_bleeding'])).toEqual([]);
  });

  it('ranks capable hospitals with a free ICU bed first, nearest first; a full ICU never wins', () => {
    const ranked = rankDiversions(['suspected_head_injury', 'severe_bleeding'], 'hosur-road-general');
    expect(ranked[0]).toMatchObject({ capable: true, hospital: { id: 'ecity-trauma' } });
    const neuro = ranked.find((r) => r.hospital.id === 'silk-board-neuro')!;
    expect(neuro.capable).toBe(false); // has Neurosurgery + Level-1 but ICU is full
    expect(ranked.some((r) => r.hospital.id === 'hosur-road-general')).toBe(false);
  });
});

describe('accept + 1-tap divert (shared state)', () => {
  it('Accept locks the bay at the current destination and logs it', () => {
    const s = run({ type: 'START', caseId: 'C1' }, { type: 'ACCEPT_PATIENT' });
    expect(s.erDecision).toMatchObject({ acceptedHospitalId: 'hosur-road-general' });
    expect(s.erDecision.acceptedAt).not.toBeNull();
    expect(s.transcript[s.transcript.length - 1]?.text).toMatch(/^ER accepted at Hosur Road General Hospital/);
  });

  it('Divert moves the destination, resets acceptance, updates the ETA and logs the diversion', () => {
    let s = run(
      { type: 'START', caseId: 'C1' },
      { type: 'ADD_FLAGS', flags: ['suspected_head_injury'] }, // auto ER pre-alert
      { type: 'ACCEPT_PATIENT' },
    );
    expect(s.erAlert).not.toBeNull();
    s = reducer(s, act({ type: 'DIVERT', to: 'ecity-trauma', reason: 'needs Neurosurgery' }, 50_000));
    expect(destinationOf(s).id).toBe('ecity-trauma');
    expect(s.erDecision.acceptedHospitalId).toBeNull();
    expect(s.erDecision.diversions).toEqual([{ from: 'hosur-road-general', to: 'ecity-trauma', at: 50_000, reason: 'needs Neurosurgery' }]);
    expect(s.erAlert?.etaAt).toBe(50_000 + 11 * 60_000);
    expect(s.transcript[s.transcript.length - 1]?.text).toBe('Diverted Hosur Road General Hospital -> Electronic City Trauma Centre: needs Neurosurgery');
    // The referred hospital can now accept.
    s = reducer(s, act({ type: 'ACCEPT_PATIENT' }));
    expect(s.erDecision.acceptedHospitalId).toBe('ecity-trauma');
  });

  it('ignores unknown hospitals and diverting to the current destination', () => {
    const s0 = run({ type: 'START', caseId: 'C1' });
    expect(reducer(s0, act({ type: 'DIVERT', to: 'nowhere', reason: 'x' }))).toBe(s0);
    expect(reducer(s0, act({ type: 'DIVERT', to: 'hosur-road-general', reason: 'x' }))).toBe(s0);
  });

  it('CPR start time comes from the first-aid step log', () => {
    expect(cprStartedAt({ stepsGiven: [{ id: 'safety', roman: '', en: '', ts: 1 }, { id: 'cpr', roman: '', en: '', ts: 42 }] })).toBe(42);
    expect(cprStartedAt({ stepsGiven: [] })).toBeNull();
  });
});
