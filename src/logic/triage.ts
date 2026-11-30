import type { SharedState, TriageLevel, VitalsValues } from '../types';
import { gcsTotal } from './gcs';

export interface TriageInput {
  rr?: number;
  gcs?: number | null;
  sbp?: number;
  walking: boolean;
}

export interface TriageResult {
  level: TriageLevel;
  reasons: string[];
}

/**
 * Plain-code triage (never an LLM):
 *   RED    if RR > 30, GCS <= 8, or SBP < 90
 *   GREEN  else if the patient is walking
 *   YELLOW otherwise
 */
export function computeTriage({ rr, gcs, sbp, walking }: TriageInput): TriageResult {
  const reasons: string[] = [];
  if (rr !== undefined && rr > 30) reasons.push(`RR ${rr} > 30`);
  if (gcs !== undefined && gcs !== null && gcs <= 8) reasons.push(`GCS ${gcs} ≤ 8`);
  if (sbp !== undefined && sbp < 90) reasons.push(`SBP ${sbp} < 90`);
  if (reasons.length) return { level: 'RED', reasons };
  if (walking) return { level: 'GREEN', reasons: ['Walking'] };
  return { level: 'YELLOW', reasons: ['Not walking · no RED criteria'] };
}

/** Triage uses CONFIRMED vitals only - grey (unconfirmed) values never change it. */
export function triageForState(s: Pick<SharedState, 'vitals' | 'walking'>): TriageResult {
  const v = s.vitals;
  return computeTriage({ rr: v.rr, sbp: v.sbp, gcs: gcsTotal(v.gcsE, v.gcsV, v.gcsM), walking: s.walking });
}

export type DisplayTriage = TriageLevel | 'STANDBY';

/** Badge level for the UI: grey STANDBY when no case is active. */
export function displayTriage(s: Pick<SharedState, 'started' | 'vitals' | 'walking'>): DisplayTriage {
  return s.started ? triageForState(s).level : 'STANDBY';
}

/** Why the trauma bay should be pre-alerted (empty = no auto criteria met). */
export function erAlertReasons(s: Pick<SharedState, 'vitals' | 'walking' | 'flags'>): string[] {
  const reasons: string[] = [];
  const t = triageForState(s);
  if (t.level === 'RED') reasons.push(...t.reasons.map((r) => `Triage RED: ${r}`));
  if (s.flags.includes('suspected_head_injury')) reasons.push('Suspected head injury');
  if (s.flags.includes('not_breathing')) reasons.push('Not breathing - CPR in progress');
  return reasons;
}

export const shouldAutoAlert = (s: Pick<SharedState, 'vitals' | 'walking' | 'flags'>) => erAlertReasons(s).length > 0;

export interface AlertChip {
  id: 'gcs' | 'spo2' | 'sbp';
  label: string;
  active: boolean;
  detail: string;
}

export function computeAlerts(v: VitalsValues): AlertChip[] {
  const gcs = gcsTotal(v.gcsE, v.gcsV, v.gcsM);
  return [
    { id: 'gcs', label: 'GCS ≤ 8', active: gcs !== null && gcs <= 8, detail: gcs !== null ? `GCS ${gcs}` : 'awaiting GCS' },
    { id: 'spo2', label: 'SpO2 < 94', active: v.spo2 !== undefined && v.spo2 < 94, detail: v.spo2 !== undefined ? `SpO2 ${v.spo2}` : 'awaiting SpO2' },
    { id: 'sbp', label: 'SBP < 90', active: v.sbp !== undefined && v.sbp < 90, detail: v.sbp !== undefined ? `SBP ${v.sbp}` : 'awaiting BP' },
  ];
}
