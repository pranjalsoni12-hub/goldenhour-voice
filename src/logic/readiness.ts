import type { SharedState } from '../types';
import { gcsTotal } from './gcs';
import { triageForState } from './triage';

export interface ReadinessItem {
  id: string;
  item: string;
  because: string;
}

/** Hospital readiness checklist for the ER trauma bay - deterministic rules over flags + confirmed vitals. */
export function buildReadiness(s: SharedState): ReadinessItem[] {
  if (!s.started) return [];
  const has = (f: (typeof s.flags)[number]) => s.flags.includes(f);
  const v = s.vitals;
  const gcs = gcsTotal(v.gcsE, v.gcsV, v.gcsM);
  const red = triageForState(s).level === 'RED';
  const items: ReadinessItem[] = [];
  const add = (id: string, item: string, because: string) => {
    if (!items.some((x) => x.id === id)) items.push({ id, item, because });
  };

  add('bay', 'Resus bay assigned · monitor, O2 and suction ready', 'Incoming trauma');
  if (red || s.erAlert) add('team', 'Trauma team activated · Trauma surgeon on standby', red ? 'Triage RED' : 'ER pre-alert');
  if ((gcs !== null && gcs <= 8) || has('not_breathing') || has('unconscious') || (v.spo2 !== undefined && v.spo2 < 94))
    add('airway', 'Airway / intubation tray ready (RSI drugs, video laryngoscope)', gcs !== null && gcs <= 8 ? `GCS ${gcs} ≤ 8` : has('not_breathing') ? 'Not breathing' : has('unconscious') ? 'Unconscious' : `SpO2 ${v.spo2} < 94`);
  if (has('not_breathing')) add('resus', 'Defibrillator + mechanical CPR device at bedside', 'Not breathing');
  if (has('severe_bleeding') || (v.sbp !== undefined && v.sbp < 90))
    add('blood', 'Blood Bank: O-neg release · massive transfusion protocol on standby', has('severe_bleeding') ? 'Severe bleeding' : `SBP ${v.sbp} < 90`);
  if (has('severe_bleeding')) add('txa', 'TXA 1 g drawn up (within 3h of crash)', 'Severe bleeding');
  if (has('suspected_head_injury') || has('unconscious') || (gcs !== null && gcs <= 8))
    add('ct', 'CT Head slot cleared · Neurosurgery informed', has('suspected_head_injury') ? 'Suspected head injury' : 'Altered consciousness');
  if (has('suspected_spine') || has('suspected_head_injury')) add('cspine', 'CT C-spine · spinal board transfer team', 'Spine / head injury');
  if (has('suspected_fracture')) add('xray', 'Portable X-ray · Orthopaedics on call', 'Suspected fracture');
  if (has('chest_pain')) add('ecg', '12-lead ECG + troponin at the door', 'Chest pain');
  return items;
}
