import { describe, expect, it } from 'vitest';
import type { SharedAction, SharedActionBody } from '../../state/actions';
import { createInitialState, reducer } from '../../state/reducer';
import { buildHandoverReport } from '../handoverReport';
import { buildMlcPdf } from '../mlcReport';

let n = 0;
const run = (bodies: SharedActionBody[]) =>
  bodies.reduce((s, b) => reducer(s, { ...b, id: `x${n++}`, at: 1_764_400_000_000 + n * 1000 } as SharedAction), createInitialState());

describe('MLC report', () => {
  it('renders a multi-section PDF with Hindi transcript transliterated', () => {
    const state = run([
      { type: 'START', caseId: 'GH-TEST-001' },
      { type: 'SET_GPS', messageId: 'g1', gps: { lat: 23.2599, lng: 77.4126, accuracy: null, source: 'fallback' } },
      { type: 'ADD_MESSAGE', message: { id: 'm1', from: 'bystander', kind: 'text', text: 'खून बह रहा है, biker behosh hai' } },
      { type: 'ADD_FLAGS', flags: ['severe_bleeding', 'unconscious'] },
      { type: 'STEP_GIVEN', step: { id: 'safety', roman: 'Pehle traffic dekhiye.', en: 'Watch traffic first.' } },
      { type: 'SET_PENDING_VITALS', values: { spo2: 90, sbp: 95, dbp: 60, rr: 28, gcsE: 2, gcsV: 2, gcsM: 4 }, readback: 'x' },
      { type: 'CONFIRM_VITALS' },
      { type: 'SET_ARRIVED' },
    ]);
    const doc = buildMlcPdf(state, 1_764_400_100_000);
    const out = doc.output();
    expect(out.startsWith('%PDF-')).toBe(true);
    expect(out).toContain('MEDICO-LEGAL CASE');
    expect(out).toContain('TRIAGE RED');
    expect(out).toContain('GCS 8/15');
    expect(out).toContain('GH-TEST-001');
    expect(out).toContain('23.25990, 77.41260');
    expect(out).toContain('khoon bah rahaa hai');
    expect(out).toContain('PRE-ARRIVAL BRIEF & RECOMMENDED NEXT STEPS');
    expect(out).toContain('Control hemorrhage');
    expect(out).toContain('ER pre-alert');
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(1);
  });

  it('renders spoken trends, ABCDE observations, handoff and destination from the handover model', () => {
    const state = run([
      { type: 'START', caseId: 'GH-TEST-002' },
      { type: 'ADD_FLAGS', flags: ['suspected_head_injury'] },
      { type: 'SAVE_VITALS', values: { spo2: 80 }, trend: { key: 'spo2', trend: 'dropping' } },
      { type: 'SET_ABCDE_NOTES', notes: { C: 'Bleeding controlled', D: 'GCS 9 (total)' } },
      { type: 'SET_PENDING_VITALS', values: { hr: 130 }, readback: 'HR 130, confirm?' },
      { type: 'ADD_TRANSCRIPT', entry: { speaker: 'er', text: 'Why divert?' } },
      { type: 'HANDOFF', by: 'emt' },
    ]);
    const report = buildHandoverReport(state);
    expect(report.confirmedVitals.map((v) => v.key)).toEqual(['spo2']); // HR 130 is unconfirmed
    expect(report.unconfirmed).toBe('hr 130');
    expect(report.trends).toEqual([{ key: 'spo2', label: 'SpO2', trend: 'dropping' }]);
    const out = buildMlcPdf(state, 1_764_400_100_000).output();
    expect(out).toContain('SpO2 dropping');
    expect(out).toContain('ABCDE OBSERVATIONS');
    expect(out).toContain('Bleeding controlled');
    expect(out).toContain('Handed over to the ambulance crew');
    expect(out).toContain('ER Doctor: Why divert?');
  });
});
