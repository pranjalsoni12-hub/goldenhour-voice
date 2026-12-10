import type { SharedState } from '../types';
import { gcsOf } from './gcs';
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
  const gcs = gcsOf(v);
  const red = triageForState(s).level === 'RED';
  const items: ReadinessItem[] = [];
  const add = (id: string, item: string, because: string) => {
    if (!items.some((x) => x.id === id)) items.push({ id, item, because });
  };

  add('bay', 'Resus bay assigned · monitor, O2 and suction ready', 'Incoming trauma');
  if (red || s.erAlert) add('team', 'Trauma team activated · Trauma surgeon on standby', red ? 'Triage RED' : 'ER pre-alert');
  const cpr = has('not_breathing') || has('breathing_restored');
  const cprWhy = has('not_breathing') ? 'Not breathing' : 'CPR given at scene';
  if ((gcs !== null && gcs <= 8) || cpr || has('unconscious') || (v.spo2 !== undefined && v.spo2 < 94))
    add('airway', 'Airway / intubation tray ready (RSI drugs, video laryngoscope)', gcs !== null && gcs <= 8 ? `GCS ${gcs} ≤ 8` : cpr ? cprWhy : has('unconscious') ? 'Unconscious' : `SpO2 ${v.spo2} < 94`);
  if (cpr) add('resus', 'Defibrillator + mechanical CPR device at bedside', cprWhy);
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

/** Spoken names per readiness item ("bay ready", "airway tray ready", "CT ready", "blood ready"...). */
const READINESS_ALIASES: Record<string, RegExp> = {
  bay: /\b(?:resus(?:citation)? bay|bay|monitor)\b/,
  team: /\b(?:trauma team|team|surgeon)\b/,
  airway: /\b(?:airway(?: tray)?|intubation(?: tray)?|rsi|laryngoscope|tray)\b/,
  resus: /\b(?:defib(?:rillator)?|lucas|mechanical cpr|cpr device)\b/,
  blood: /\b(?:blood(?: bank)?|o ?neg(?:ative)?|transfusion|mtp)\b/,
  txa: /\b(?:txa|tranexamic)\b/,
  ct: /\b(?:ct(?: head)?|ct slot|scanner|neuro(?:surgery)?)\b/,
  cspine: /\b(?:c[- ]?spine|spinal board transfer|transfer team)\b/,
  xray: /\b(?:x[- ]?ray|ortho(?:paedics|pedics)?)\b/,
  ecg: /\b(?:ecg|ekg|troponin)\b/,
};
const R_READY = /\b(?:ready|done|set|prepped|cleared|activated|informed|standing by|on standby)\b|तैयार/;
const R_NOT = /\b(?:not ready|isn'?t ready|not done)\b|तैयार नहीं/;
const R_ALL = /\b(?:all (?:set|ready)|everything(?:'s| is)? ready|we(?:'re| are) ready|bay is all set)\b/;

/**
 * ER readiness by voice: "airway tray ready", "CT and blood ready", "team not ready", "we're ready".
 * Only items on the current list; null when it is not a readiness tick.
 */
export function parseReadinessCommand(text: string, items: readonly ReadinessItem[]): { ids: string[]; ready: boolean } | null {
  const t = text.toLowerCase();
  if (!R_READY.test(t) && !R_NOT.test(t)) return null;
  const ready = !R_NOT.test(t);
  const ids = items.filter((it) => READINESS_ALIASES[it.id]?.test(t)).map((it) => it.id);
  if (!ids.length && ready && R_ALL.test(t)) return items.length ? { ids: items.map((it) => it.id), ready: true } : null;
  return ids.length ? { ids, ready } : null;
}
