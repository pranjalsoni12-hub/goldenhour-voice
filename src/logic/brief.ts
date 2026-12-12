import { FLAG_META, type SharedState } from '../types';
import { formatAgo, formatClock, formatTime } from '../utils/time';
import { gcsOf } from './gcs';

/**
 * Pre-arrival brief + recommended next steps for the EMT / ER.
 * Deterministic templates over flags and CONFIRMED vitals - never an LLM.
 */
const TXA_WINDOW_MS = 3 * 3600_000;

export function buildBrief(s: SharedState, now = Date.now()): string[] {
  if (!s.started) return [];
  const out: string[] = [];
  const ago = s.crashTime ? `${formatAgo(now - s.crashTime)} ago` : 'just now';

  // Only a LOCKED place is a scene location (spoken landmark or the live-link pin).
  if (s.locationLockedAt != null && s.locationLockSource === 'spoken_landmark' && s.spokenLocation) {
    out.push(`Road crash reported ${ago} near ${s.spokenLocation.text} (spoken landmark, locked).`);
  } else if (s.locationLockedAt != null && s.gps) {
    const src = s.gps.source === 'device' ? `live-link GPS ±${s.gps.accuracy ?? '?'} m` : 'live-link pin (demo corridor)';
    out.push(`Road crash reported ${ago} at ${s.gps.lat.toFixed(5)}, ${s.gps.lng.toFixed(5)} (${src}).`);
  } else if (s.locationLockedAt == null && s.caseId) {
    out.push(`Road crash reported ${ago}; caller location not given yet - unit not dispatched.`);
  } else if (s.gps) {
    out.push(`Road crash reported ${ago} at ${s.gps.lat.toFixed(5)}, ${s.gps.lng.toFixed(5)}.`);
  } else {
    out.push(`Road crash reported ${ago}; GPS pin pending.`);
  }

  out.push(
    s.flags.length
      ? `Bystander reports: ${s.flags.map((f) => FLAG_META[f].label).join(', ')}.`
      : 'No injury keywords from the bystander yet.',
  );

  out.push(
    s.breathing === 'yes'
      ? 'Breathing: YES (bystander checked chest / nose).'
      : s.breathing === 'no'
        ? 'Breathing: NO - bystander coached in hands-only CPR at 110/min.'
        : 'Breathing: not yet confirmed.',
  );

  if (s.stepsGiven.length) {
    out.push(`First aid coached: ${s.stepsGiven.length} IFRC/WHO step(s); latest "${s.stepsGiven[s.stepsGiven.length - 1].en.replace(/[.!?]+$/, '')}".`);
  }

  const all = s.messages.filter((m) => m.kind === 'photo');
  const photos = all.filter((m) => m.from !== 'emt');
  const ambulance = all.length - photos.length;
  const blurry = photos.filter((p) => p.blurry).length;
  const mediaParts = [
    photos.length ? `${photos.length} caller photo(s)${blurry ? `, ${blurry} blurry` : ''}` : '',
    ambulance ? `${ambulance} ambulance photo(s)` : '',
  ].filter(Boolean);
  out.push(mediaParts.length ? `Media: ${mediaParts.join('; ')}.` : 'Media: no photos yet.');

  const v = s.vitals;
  const parts: string[] = [];
  if (v.spo2 !== undefined) parts.push(`SpO2 ${v.spo2}%`);
  if (v.sbp !== undefined) parts.push(`BP ${v.sbp}/${v.dbp ?? '-'}`);
  if (v.rr !== undefined) parts.push(`RR ${v.rr}`);
  if (v.hr !== undefined) parts.push(`HR ${v.hr}`);
  const gcs = gcsOf(v);
  if (gcs !== null) parts.push(`GCS ${gcs}/15 (E${v.gcsE} V${v.gcsV} M${v.gcsM})`);
  if (v.airway) parts.push(v.airway);
  if (parts.length) out.push(`EMT vitals (confirmed): ${parts.join(', ')}.`);
  if (Object.keys(s.pendingVitals).length) out.push('Some EMT values await read-back confirmation.');

  if (s.erAlert) out.push(`ER pre-alert sent ${formatTime(s.erAlert.sentAt)} (${s.erAlert.mode}).`);
  return out;
}

export interface NextStep {
  id: string;
  text: string;
  because: string;
}

export function buildNextSteps(s: SharedState, now = Date.now()): NextStep[] {
  if (!s.started) return [];
  const has = (f: (typeof s.flags)[number]) => s.flags.includes(f);
  const v = s.vitals;
  const gcs = gcsOf(v);
  const steps: NextStep[] = [];
  const add = (id: string, text: string, because: string) => {
    if (!steps.some((x) => x.id === id)) steps.push({ id, text, because });
  };

  // Ordered roughly by ABCDE priority.
  if (has('not_breathing')) add('cpr', 'Continue CPR at 110/min, BVM ventilation, attach AED as soon as possible.', 'Not breathing');
  else if (has('breathing_restored'))
    add('rosc', 'Breathing back after CPR: high-flow oxygen, AED pads on, reassess breathing every 2 min and be ready to restart CPR.', 'Breathing back after CPR');
  if ((gcs !== null && gcs <= 8) || has('unconscious'))
    add('airway', 'Protect the airway: jaw thrust with C-spine control, suction ready, prepare advanced airway.', gcs !== null && gcs <= 8 ? `GCS ${gcs} ≤ 8` : 'Unconscious');
  if (has('suspected_head_injury'))
    add(
      'head',
      'Suspect basilar skull fracture: do NOT pack ear/nose, apply C-collar, maintain SpO2 ≥ 94%, pre-alert ER for urgent CT Head.',
      'Suspected head injury',
    );
  if (has('suspected_spine') || has('helmet_on'))
    add('spine', 'Spinal motion restriction: C-collar + spine board, log-roll only; remove helmet with 2-person technique.', has('suspected_spine') ? 'Suspected spine' : 'Helmet on');
  if (v.spo2 !== undefined && v.spo2 < 94) add('o2', 'High-flow oxygen, target SpO2 ≥ 94%; recheck every 5 min.', `SpO2 ${v.spo2} < 94`);
  if (v.rr !== undefined && v.rr > 30) add('rr', 'RR > 30: examine chest for tension pneumothorax / flail segment, high-flow O2.', `RR ${v.rr} > 30`);
  if (has('severe_bleeding')) {
    const left = s.crashTime ? TXA_WINDOW_MS - (now - s.crashTime) : TXA_WINDOW_MS;
    const txa = left > 0 ? `give TXA within the 3h window (${formatClock(left)} left)` : 'TXA window (3h) has passed - follow ER protocol';
    add('bleeding', `Control hemorrhage (direct pressure / tourniquet), 2 large-bore IVs, ${txa}.`, 'Severe bleeding');
  }
  if (v.sbp !== undefined && v.sbp < 90)
    add('shock', 'Treat for shock: IV access, fluids per protocol, keep warm, pre-alert blood bank.', `SBP ${v.sbp} < 90`);
  if (has('suspected_fracture')) add('fracture', 'Splint suspected fracture (air splint); check distal pulse before and after.', 'Suspected fracture');
  if (has('chest_pain')) add('chest', '12-lead ECG en route; monitor rhythm.', 'Chest pain');
  if (!steps.length) add('survey', 'Complete the ABCDE primary survey and voice vitals for read-back.', 'No red flags yet');
  return steps;
}

/** WhatsApp "share summary" text: case id + the same deterministic brief the EMT sees. */
export function buildShareSummary(s: SharedState, now = Date.now()): string {
  if (!s.started) return '';
  return [`GoldenHour Voice · case ${s.caseId ?? '-'}`, ...buildBrief(s, now)].join('\n');
}

/** Zero-key share link: opens WhatsApp with the summary pre-filled (no API, no key). */
export const whatsappShareUrl = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`;
