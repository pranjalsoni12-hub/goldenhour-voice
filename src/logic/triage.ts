import type { SharedState, TriageLevel, VitalsValues } from '../types';
import { gcsOf } from './gcs';

export interface TriageInput {
  rr?: number;
  gcs?: number | null;
  sbp?: number;
  /** Confirmed SpO2 (EMT-saved). */
  spo2?: number;
  /** Not breathing at the scene / CPR started (bystander flag or CPR phase). */
  notBreathing?: boolean;
  /** Breathing came back after CPR: no longer "not breathing", still critical. */
  breathingRestored?: boolean;
  walking: boolean;
}

/** Triage reason for a patient who needed CPR (the ER alert states it in its own words). */
export const CPR_TRIAGE_REASON = 'Not breathing / CPR';
/** Triage reason once breathing is back after CPR (the patient stays RED). */
export const ROSC_TRIAGE_REASON = 'CPR given · breathing back';

export interface TriageResult {
  level: TriageLevel;
  reasons: string[];
}

/**
 * Plain-code triage (never an LLM):
 *   RED    if not breathing / CPR, RR > 30, GCS <= 8, SBP < 90, or SpO2 < 90
 *   GREEN  else if the patient is walking
 *   YELLOW otherwise
 */
export function computeTriage({ rr, gcs, sbp, spo2, notBreathing, breathingRestored, walking }: TriageInput): TriageResult {
  const reasons: string[] = [];
  if (notBreathing) reasons.push(CPR_TRIAGE_REASON);
  else if (breathingRestored) reasons.push(ROSC_TRIAGE_REASON);
  if (rr !== undefined && rr > 30) reasons.push(`RR ${rr} > 30`);
  if (gcs !== undefined && gcs !== null && gcs <= 8) reasons.push(`GCS ${gcs} ≤ 8`);
  if (sbp !== undefined && sbp < 90) reasons.push(`SBP ${sbp} < 90`);
  if (spo2 !== undefined && spo2 < 90) reasons.push(`SpO2 ${spo2} < 90`);
  if (reasons.length) return { level: 'RED', reasons };
  if (walking) return { level: 'GREEN', reasons: ['Walking'] };
  return { level: 'YELLOW', reasons: ['Not walking · no RED criteria'] };
}

/** Shared-state fields triage reads. */
export type TriageState = Pick<SharedState, 'vitals' | 'walking' | 'flags'> & Partial<Pick<SharedState, 'phase'>>;

/**
 * Triage uses CONFIRMED vitals only - grey (unconfirmed) values never change it - plus the
 * not-breathing flag / CPR phase: a patient who needed CPR is always RED.
 */
export function triageForState(s: TriageState): TriageResult {
  const v = s.vitals;
  return computeTriage({
    rr: v.rr,
    sbp: v.sbp,
    spo2: v.spo2,
    gcs: gcsOf(v),
    notBreathing: s.flags.includes('not_breathing') || s.phase === 'cpr',
    breathingRestored: s.flags.includes('breathing_restored'),
    walking: s.walking,
  });
}

export type DisplayTriage = TriageLevel | 'STANDBY';

/** Badge level for the UI: grey STANDBY when no case is active. */
export function displayTriage(s: TriageState & Pick<SharedState, 'started'>): DisplayTriage {
  return s.started ? triageForState(s).level : 'STANDBY';
}

/** Why the trauma bay should be pre-alerted (empty = no auto criteria met). */
export function erAlertReasons(s: TriageState): string[] {
  const reasons: string[] = [];
  const t = triageForState(s);
  // CPR is listed once, in its own words below.
  if (t.level === 'RED') reasons.push(...t.reasons.filter((r) => r !== CPR_TRIAGE_REASON && r !== ROSC_TRIAGE_REASON).map((r) => `Triage RED: ${r}`));
  if (s.flags.includes('suspected_head_injury')) reasons.push('Suspected head injury');
  if (s.flags.includes('not_breathing')) reasons.push('Not breathing - CPR in progress');
  else if (s.flags.includes('breathing_restored')) reasons.push('Breathing back after CPR');
  return reasons;
}

export const shouldAutoAlert = (s: TriageState) => erAlertReasons(s).length > 0;

export interface AlertChip {
  id: 'gcs' | 'spo2' | 'sbp';
  label: string;
  active: boolean;
  detail: string;
}

export function computeAlerts(v: VitalsValues): AlertChip[] {
  const gcs = gcsOf(v);
  return [
    { id: 'gcs', label: 'GCS ≤ 8', active: gcs !== null && gcs <= 8, detail: gcs !== null ? `GCS ${gcs}` : 'awaiting GCS' },
    { id: 'spo2', label: 'SpO2 < 94', active: v.spo2 !== undefined && v.spo2 < 94, detail: v.spo2 !== undefined ? `SpO2 ${v.spo2}` : 'awaiting SpO2' },
    { id: 'sbp', label: 'SBP < 90', active: v.sbp !== undefined && v.sbp < 90, detail: v.sbp !== undefined ? `SBP ${v.sbp}` : 'awaiting BP' },
  ];
}
