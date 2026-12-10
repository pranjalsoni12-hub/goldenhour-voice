import { gcsOf } from './gcs';
import type { SharedState, VitalsValues } from '../types';
import { gcsTotal } from './gcs';

export type FindingStatus = 'confirmed' | 'pending' | 'reported';

export interface AbcdeFinding {
  label: string;
  value: string;
  status: FindingStatus;
  abnormal?: boolean;
}

export interface AbcdeRow {
  letter: 'A' | 'B' | 'C' | 'D' | 'E';
  name: string;
  findings: AbcdeFinding[];
}

type Picked<T> = { value: T; status: 'confirmed' | 'pending' } | null;

/** Pending (grey) values shadow confirmed ones for display only. */
function pick<K extends keyof VitalsValues>(s: SharedState, key: K): Picked<NonNullable<VitalsValues[K]>> {
  const pending = s.pendingVitals[key];
  if (pending !== undefined) return { value: pending as NonNullable<VitalsValues[K]>, status: 'pending' };
  const confirmed = s.vitals[key];
  if (confirmed !== undefined) return { value: confirmed as NonNullable<VitalsValues[K]>, status: 'confirmed' };
  return null;
}

export function displayValue<K extends keyof VitalsValues>(s: SharedState, key: K) {
  return pick(s, key);
}

/** The five fixed WHO ABCDE rows. `confirmedOnly` hides grey (unconfirmed) EMT values - used by the ER view. */
export function buildAbcdeRows(input: SharedState, opts: { confirmedOnly?: boolean } = {}): AbcdeRow[] {
  const s = opts.confirmedOnly ? { ...input, pendingVitals: {} } : input;
  const has = (f: (typeof s.flags)[number]) => s.flags.includes(f);

  const A: AbcdeFinding[] = [];
  const airway = pick(s, 'airway');
  if (airway) A.push({ label: 'Airway', value: airway.value, status: airway.status, abnormal: /obstructed|compromised/i.test(airway.value) });
  // GCS <= 8 cannot protect its own airway: a "patent" airway is still at risk.
  const gcsNow = gcsOf(s.vitals);
  if (gcsNow !== null && gcsNow <= 8 && !/obstructed|compromised/i.test(airway?.value ?? ''))
    A.push({ label: 'Risk', value: `At risk — GCS ${gcsNow} (≤ 8)`, status: 'confirmed', abnormal: true });
  if (has('suspected_spine')) A.push({ label: 'C-spine', value: 'Suspected spine injury', status: 'reported', abnormal: true });
  if (has('helmet_on')) A.push({ label: 'Helmet', value: 'Helmet on at scene', status: 'reported' });

  const B: AbcdeFinding[] = [];
  const rr = pick(s, 'rr');
  if (rr) B.push({ label: 'RR', value: `${rr.value} /min`, status: rr.status, abnormal: rr.value > 30 });
  const spo2 = pick(s, 'spo2');
  const arrow = (k: 'spo2' | 'sbp' | 'hr') => (s.trends?.[k] === 'dropping' ? ' ↓ dropping' : s.trends?.[k] === 'rising' ? ' ↑ rising' : '');
  if (spo2)
    B.push({
      label: 'SpO2',
      value: `${spo2.value}%${spo2.status === 'confirmed' ? arrow('spo2') : ''}`,
      status: spo2.status,
      abnormal: spo2.value < 94 || (spo2.status === 'confirmed' && s.trends?.spo2 === 'dropping'),
    });
  if (s.breathing === 'no' || has('not_breathing'))
    B.push({ label: 'Scene', value: 'Not breathing - CPR coached', status: 'reported', abnormal: true });
  else if (has('breathing_restored')) B.push({ label: 'Scene', value: 'Breathing back after CPR', status: 'reported', abnormal: true });
  else if (s.breathing === 'yes') B.push({ label: 'Scene', value: 'Breathing (bystander)', status: 'reported' });

  const C: AbcdeFinding[] = [];
  const sbp = pick(s, 'sbp');
  const dbp = pick(s, 'dbp');
  if (sbp) {
    const status = sbp.status === 'pending' || dbp?.status === 'pending' ? 'pending' : 'confirmed';
    C.push({ label: 'BP', value: `${sbp.value}/${dbp?.value ?? '-'} mmHg${status === 'confirmed' ? arrow('sbp') : ''}`, status, abnormal: sbp.value < 90 });
  }
  const hr = pick(s, 'hr');
  if (hr) C.push({ label: 'HR', value: `${hr.value} /min${hr.status === 'confirmed' ? arrow('hr') : ''}`, status: hr.status, abnormal: hr.value > 120 || hr.value < 50 });
  if (has('severe_bleeding')) C.push({ label: 'Bleeding', value: 'Severe bleeding reported', status: 'reported', abnormal: true });
  if (has('chest_pain')) C.push({ label: 'Chest', value: 'Chest pain reported', status: 'reported' });

  const D: AbcdeFinding[] = [];
  const e = pick(s, 'gcsE');
  const v = pick(s, 'gcsV');
  const m = pick(s, 'gcsM');
  if (e || v || m) {
    const total = gcsTotal(e?.value, v?.value, m?.value);
    const anyPending = [e, v, m].some((x) => x?.status === 'pending');
    D.push({
      label: 'GCS',
      value: `E${e?.value ?? '?'} V${v?.value ?? '?'} M${m?.value ?? '?'}${total !== null ? ` = ${total}/15` : ''}`,
      status: anyPending ? 'pending' : 'confirmed',
      abnormal: total !== null && total <= 8,
    });
  }
  const reported = pick(s, 'gcs');
  if (reported && !(e && v && m)) D.push({ label: 'GCS', value: `${reported.value}/15 (total)`, status: reported.status, abnormal: Number(reported.value) <= 8 });
  if (has('unconscious')) D.push({ label: 'Scene', value: 'Unresponsive (bystander)', status: 'reported', abnormal: true });
  if (has('suspected_head_injury'))
    D.push({ label: 'Head', value: 'Suspected head injury (bystander)', status: 'reported', abnormal: true });

  const E: AbcdeFinding[] = [];
  if (has('suspected_fracture')) E.push({ label: 'Limb', value: 'Suspected fracture / deformity', status: 'reported' });
  const photos = s.messages.filter((msg) => msg.kind === 'photo');
  if (photos.length) {
    const blurry = photos.filter((p) => p.blurry).length;
    E.push({ label: 'Photos', value: `${photos.length} received${blurry ? ` (${blurry} blurry)` : ''}`, status: 'reported' });
  }

  // Spoken ABCDE observations ("bleeding controlled", "pupils equal", "GCS 9").
  const notes = s.abcdeNotes ?? {};
  const noteFor = (letter: keyof typeof notes, into: AbcdeFinding[]) => {
    const n = notes[letter];
    if (n) into.push({ label: 'Note', value: n, status: 'confirmed', abnormal: /laboured|absent|reduced|ongoing|continuing|unequal|fixed|dilated|GCS [1-8] /.test(n) });
  };
  noteFor('A', A);
  noteFor('B', B);
  noteFor('C', C);
  noteFor('D', D);
  noteFor('E', E);

  return [
    { letter: 'A', name: 'Airway', findings: A },
    { letter: 'B', name: 'Breathing', findings: B },
    { letter: 'C', name: 'Circulation', findings: C },
    { letter: 'D', name: 'Disability', findings: D },
    { letter: 'E', name: 'Exposure', findings: E },
  ];
}
