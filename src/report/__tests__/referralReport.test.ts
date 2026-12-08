import { describe, expect, it } from 'vitest';
import type { SharedAction, SharedActionBody } from '../../state/actions';
import { createInitialState, reducer } from '../../state/reducer';
import { buildReferralReport } from '../referralReport';

let n = 0;
const run = (bodies: SharedActionBody[]) =>
  bodies.reduce((s, b) => reducer(s, { ...b, id: `r${n++}`, at: 1_764_400_000_000 + n * 1000 } as SharedAction), createInitialState());

describe('ER referral report', () => {
  it('names every missing specialty, the capable target + ETA, and still explains it after the diversion', () => {
    const base: SharedActionBody[] = [
      { type: 'START', caseId: 'GH-REF' },
      { type: 'ADD_FLAGS', flags: ['suspected_head_injury', 'severe_bleeding'] },
      { type: 'SAVE_VITALS', values: { spo2: 80 }, trend: { key: 'spo2', trend: 'dropping' } },
    ];
    const before = buildReferralReport(run(base));
    expect(before.missingSpecialties).toEqual(['Neurosurgery', 'Level-1 Trauma']);
    expect(before.capableTarget).toEqual({ id: 'ecity-trauma', name: 'Electronic City Trauma Centre (demo)', etaMins: 11 });
    expect(before.latestVitals).toBe('SpO2 80% dropping');
    expect(before.decision).toBe('pending');

    const after = buildReferralReport(run([...base, { type: 'DIVERT', to: 'ecity-trauma', reason: 'needs Neurosurgery, Level-1 Trauma' }]));
    expect(after.origin.id).toBe('hosur-road-general');
    expect(after.missingSpecialties).toEqual(['Neurosurgery', 'Level-1 Trauma']);
    expect(after.destination).toMatchObject({ id: 'ecity-trauma', capable: true });
    expect(after.decision).toBe('diverted');
  });
});
