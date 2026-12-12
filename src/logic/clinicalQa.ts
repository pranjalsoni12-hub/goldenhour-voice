import { formatTime } from '../utils/time';
import type { Hospital } from '../data/hospitals';
import type { Flag, SharedState } from '../types';
import { FLAG_META } from '../types';
import { gcsOf } from './gcs';
import { capabilityGaps, destinationOf, rankDiversions } from './referral';
import { displayTriage } from './triage';
import { missingCore } from './vitals';
import { gearForState } from './gear';
import { etaMinutes, liveAmbulance, routeBadge } from './telemetry';

/**
 * Zero-key answers to the crew's and the ER doctor's natural follow-up questions, straight
 * from the live shared state (no LLM, no invented numbers). The optional /api/chat clinical
 * prompt handles anything these patterns don't cover.
 */

/** Hospital name as spoken (the "(demo)" label is for the screen only). */
export const spokenHospital = (h: Hospital) => h.name.replace(/\s*\(demo\)\s*$/i, '');

const list = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/** Longest sentence a voice should get in one go (browser speech can cut off longer ones mid-word). */
export const MAX_SPOKEN_SENTENCE = 140;

/**
 * Keep every sentence speakable: one over MAX_SPOKEN_SENTENCE is split at its " — " into two
 * sentences ("This hospital lacks X. I recommend diverting to Y, 11 minutes away.").
 */
export function speakable(text: string): string {
  return text
    .split(/(?<=[.?!])\s+/)
    .map((sentence) => {
      if (sentence.length <= MAX_SPOKEN_SENTENCE || !sentence.includes(' — ')) return sentence;
      const [head, ...rest] = sentence.split(' — ');
      const tail = rest.join(' — ');
      return `${head.replace(/[,;]$/, '')}. ${tail.charAt(0).toUpperCase()}${tail.slice(1)}`;
    })
    .join(' ');
}

/** "SpO2 80% dropping, BP 90/60, HR 130, GCS 9" from confirmed vitals + spoken trends / notes. */
export function vitalsSummary(s: SharedState): string {
  const v = s.vitals;
  const out: string[] = [];
  if (v.spo2 !== undefined) out.push(`SpO2 ${v.spo2}%${s.trends.spo2 ? ` ${s.trends.spo2}` : ''}`);
  if (v.sbp !== undefined) out.push(`BP ${v.sbp}${v.dbp !== undefined ? `/${v.dbp}` : ''}${s.trends.sbp ? ` ${s.trends.sbp}` : ''}`);
  if (v.hr !== undefined) out.push(`HR ${v.hr}${s.trends.hr ? ` ${s.trends.hr}` : ''}`);
  if (v.rr !== undefined) out.push(`RR ${v.rr}`);
  const gcs = gcsOf(v);
  if (gcs !== null) out.push(`GCS ${gcs}`);
  else if (s.abcdeNotes.D?.match(/GCS \d+/)) out.push(s.abcdeNotes.D.match(/GCS \d+/)![0]);
  return out.join(', ');
}

/** Spoken injury list; more than four findings are summarised so the sentence stays speakable. */
/** Most decision-relevant first, so a long list never hides CPR or a head injury behind "N more findings". */
const FINDING_PRIORITY: readonly Flag[] = [
  'not_breathing',
  'breathing_restored',
  'suspected_head_injury',
  'unconscious',
  'severe_bleeding',
  'suspected_spine',
  'chest_pain',
  'suspected_fracture',
  'helmet_on',
];

export function injurySummary(s: SharedState): string {
  const ordered = [...s.flags].sort((a, b) => FINDING_PRIORITY.indexOf(a) - FINDING_PRIORITY.indexOf(b));
  const injuries = ordered.map((f) => (f === 'not_breathing' ? 'not breathing at scene, CPR coached' : f === 'breathing_restored' ? 'breathing back after CPR at scene' : FLAG_META[f].label.toLowerCase()));
  if (!injuries.length) return 'no injuries reported yet';
  return injuries.length > 4 ? `${injuries.slice(0, 3).join(', ')} and ${injuries.length - 3} more findings` : list(injuries);
}

/** Nearest fully capable alternative for the current destination's gaps, if any. */
export function recommendedDiversion(s: SharedState): Hospital | null {
  const dest = destinationOf(s);
  if (!capabilityGaps(dest, s.flags).length) return null;
  return rankDiversions(s.flags, dest.id).find((r) => r.capable)?.hospital ?? null;
}

const ETA = /\b(?:eta|how long|how far|how many minutes|kitni der|arrival time|when (?:will|do|are) (?:we|they|you|the patient) (?:reach|arrive|get there|be there))\b/;
const WHERE = /\b(?:which hospital|what hospital|destination|receiving hospital|where (?:are we|is the patient|is he|is she|are they) (?:going|headed|heading|being taken)|where are we taking)\b/;
const MISSING = /\b(?:what(?:'s| is)? (?:still )?(?:missing|left|pending|needed)|still need|what (?:else )?do (?:you|we) need|what else)\b/;
/** Explicit requests that need no question form. */
const SUMMARY_REQUEST = /\b(?:summary|summari[sz]e|brief me|give me (?:a |an )?(?:update|brief|summary)|update me)\b/;
const SUMMARY = /\b(?:summary|summari[sz]e|brief me|update|status|how is the patient|how's the patient|patient condition|condition)\b/;
const TRIAGE = /\btriage\b/;
const WHY_DIVERT = /\bwhy\b.*\b(?:divert|diversion|refer|referral|transfer|not here)\b|\bwhy (?:not )?(?:accept|keep)\b/;
const OPTIONS = /\b(?:options|alternatives|other hospitals|where else|nearest capable|capable hospital|which hospital can)\b/;

/**
 * A question or an explicit request - not a statement. "Why should we divert?" is a question;
 * "ambulance is two minutes away" is not.
 */
export function isQuestion(raw: string): boolean {
  const t = raw.trim().toLowerCase();
  return (
    /\?\s*$/.test(t) ||
    /^(?:(?:so|and|ok|okay|doctor|hey|ji)[,\s]+)?(?:what|what's|whats|which|where|when|why|how|is|are|do|does|did|can|could|should|shall|will|would|tell me|give me|any)\b/.test(t) ||
    /(?:क्यों|क्या|कितनी|कितने|कब|कहाँ|कहां|कैसे|kyun|kyon|kitni|kab|kahan|kaise)/.test(t)
  );
}

/** Answer a natural question from live state, or null when it isn't one of these. */
/** "What do the EMT scene photos show?" / "any injury pictures?" */
const PHOTOS = /\b(?:photos?|pictures?|pics?|images?|scene photo|injury photo)\b|फ़ोटो|फोटो|तस्वीर/;

export function answerClinicalQuestion(raw: string, s: SharedState, role: 'emt' | 'er', now = Date.now()): string | null {
  const t = raw.toLowerCase();
  if (!s.started) return null;
  // Imperatives ("brief me", "give me a summary") count; plain statements never do.
  if (!isQuestion(raw) && !SUMMARY_REQUEST.test(t)) return null;
  const dest = destinationOf(s);
  const gaps = capabilityGaps(dest, s.flags);
  const best = recommendedDiversion(s);

  // The crew's scene / injury photos: what is attached (the assistant never claims to see them).
  if (PHOTOS.test(t)) {
    const n = s.scenePhotos.length;
    if (!n) return 'No scene or injury photos from the crew yet.';
    const scene = s.scenePhotos.filter((p) => p.tag === 'scene').length;
    const parts = [scene && `${scene} scene`, n - scene && `${n - scene} injury`].filter(Boolean).join(', ');
    const latest = formatTime(s.scenePhotos[n - 1].capturedAt);
    return `${n} photo${n === 1 ? '' : 's'} from the crew: ${parts}, latest at ${latest}. Open them in Scene & injury photos.`;
  }
  if (WHY_DIVERT.test(t)) {
    if (!gaps.length) return `There's no capability gap — ${spokenHospital(dest)} has everything this patient needs, so I'd accept.`;
    const reasons = gaps.flatMap((g) => g.because.split(' · ')).map((r) => r.toLowerCase());
    const why = `${spokenHospital(dest)} has no ${list(gaps.map((g) => g.specialty))}. That's needed for ${list(reasons.slice(0, 3))}.`;
    return best ? `${why} ${spokenHospital(best)} is ${best.etaMins} minutes away with ${best.icuBedsAvailable} ICU beds free.` : `${why} No fully capable hospital has a free ICU bed right now.`;
  }
  if (OPTIONS.test(t) && role === 'er') {
    const opts = rankDiversions(s.flags, dest.id)
      .slice(0, 2)
      .map((r) => `${spokenHospital(r.hospital)}, ${r.hospital.etaMins} minutes${r.capable ? '' : ', not fully capable'}`);
    return opts.length ? `Options: ${opts.join('; ')}.` : 'No other hospitals on the list.';
  }
  if (ETA.test(t)) {
    const live = ambulanceEtaAnswer(s, now);
    if (live) return live;
    if (s.arrivedAt) return 'The patient has already arrived.';
    if (s.erAlert) {
      const mins = Math.max(0, Math.ceil((s.erAlert.etaAt - now) / 60_000));
      return `About ${mins} minute${mins === 1 ? '' : 's'} to ${spokenHospital(dest)}.`;
    }
    return `${spokenHospital(dest)} is about ${dest.etaMins} minutes away. The ER pre-alert hasn't gone yet.`;
  }
  if (WHERE.test(t)) {
    const base = `We're heading to ${spokenHospital(dest)}.`;
    if (!gaps.length) return `${base} It can handle this patient.`;
    return `${base} It has no ${list(gaps.map((g) => g.specialty))}${best ? `; the ER doctor may divert to ${spokenHospital(best)}` : ''}.`;
  }
  if (MISSING.test(t)) {
    const missing = missingCore(s.vitals);
    return missing.length ? `Still need ${list(missing.slice(0, 4))}.` : 'ABCDE vitals are complete.';
  }
  if (SUMMARY.test(t) || TRIAGE.test(t)) {
    const level = displayTriage(s);
    const vitals = vitalsSummary(s);
    return `${level} patient: ${injurySummary(s)}.${vitals ? ` Latest ${vitals}.` : ' No vitals yet.'}`;
  }
  return null;
}

const mins = (seconds: number) => {
  const m = etaMinutes(seconds);
  return `${m} minute${m === 1 ? '' : 's'}`;
};
const km = (d: number) => `${d.toFixed(1)} km`;

/**
 * "What's our ETA?" / "How far are we?" from the live 108 telemetry: both legs before pickup,
 * the hospital leg after. Null when no unit is being tracked.
 */
export function ambulanceEtaAnswer(s: Pick<SharedState, 'ambulance' | 'destinationId' | 'erDecision'>, now: number): string | null {
  const amb = liveAmbulance(s, now);
  if (!amb) return null;
  const dest = destinationOf({ destinationId: amb.hospitalId });
  const name = spokenHospital(dest);
  const diverted = routeBadge(s) === 'diverted';
  if (amb.leg === 'scene') {
    if (amb.status === 'at_scene') return `We're at the accident site. ${name} is ${km(amb.toHospital.distanceKm)}, about ${mins(amb.toHospital.etaSeconds)} once the patient is on board.`;
    return `Accident site ${km(amb.toScene.distanceKm)}, about ${mins(amb.toScene.etaSeconds)}. Then ${diverted ? `diverted to ${name}` : name}, about ${mins(amb.toHospital.etaSeconds)} in total.`;
  }
  if (amb.status === 'at_hospital') return `We have arrived at ${name}.`;
  return `${diverted ? `Diverted to ${name}` : name}: ${km(amb.toHospital.distanceKm)}, about ${mins(amb.toHospital.etaSeconds)}.`;
}

// ---------------------------------------------------------------- Pass I: crew questions

const GEAR_ASK =
  /(?:क्या|kya)[- ]?(?:क्या)?\s*(?:और\s*)?(?:लगा|laga)\s*(?:दूँ|दूं|दू|du|doon|dun|दें|de|den)|suggest|सजेस्ट|what else (?:should|can|do) (?:i|we) (?:put|apply|use|attach)|what (?:more )?(?:gear|equipment) (?:should|do|can)|kit\s*(?:में|mein|me)\s*(?:और|aur)?\s*(?:क्या|kya)/i;
const AIRWAY_ASK =
  /airway\s*(?:में|mein|me|के बारे में|ke baare mein)\s*(?:क्या|kya)|airway\s*(?:क्या|kya)\s*(?:बताना|batana|बोलना|bolna|बताऊँ|bataun)|how (?:do i|to) (?:report|check|assess|say) (?:the )?airway|what (?:about|do i say for) (?:the )?airway/i;
const MISSING_ASK = /(?:और|aur)\s*(?:क्या|kya)\s*(?:बाकी|baaki|baki)|क्या\s*बाकी\s*है|kya\s*baaki\s*hai|what else is (?:missing|left|pending)|क्या\s*(?:रह गया|छूट गया)/i;

/**
 * EMT crew questions in Hindi / Hinglish or plain English that the vitals parser cannot read:
 * which gear is still to go on (never items already Applied), how to report the airway, what is
 * still missing - answered in crisp clinical English from the live case.
 */
/** "what is RR", "RR क्या होता है", "difference between HR and RR": what the term means, never "Didn't catch a number". */
const RR_ASK =
  /\b(?:what(?:'s| is| does)?|meaning of|matlab|mtlb)\b.*\b(?:rr|resp(?:iratory)? rate)\b|\b(?:rr|resp(?:iratory)? rate)\b.*(?:\bmeans?\b|\bmatlab\b|\bkya\b|क्या|मतलब)|\bdifference\b.*\b(?:hr|rr)\b.*\b(?:hr|rr)\b|\b(?:hr|rr)\b.*(?:aur|और|and)\s*\b(?:hr|rr)\b.*(?:farak|fark|फ़र्क|फर्क|अंतर|difference)/i;
export const RR_EXPLAINED = 'RR is respiratory rate — breaths per minute, separate from heart rate. Tell me the count when ready.';
export function vitalGlossary(raw: string): string | null {
  if (/\d/.test(raw)) return null; // "RR 28" is a reading
  return RR_ASK.test(raw) ? RR_EXPLAINED : null;
}

export function crewQuestionAnswer(raw: string, s: SharedState): string | null {
  if (!s.started) return null;
  const gloss = vitalGlossary(raw);
  if (gloss) return gloss;
  if (AIRWAY_ASK.test(raw)) return "For airway, say 'airway clear' or 'airway compromised' — and mention snoring, gurgling or blood in the mouth.";
  if (GEAR_ASK.test(raw)) {
    const applied = new Set(s.gearApplied.map((g) => g.item));
    const todo = gearForState(s)
      .map((g) => g.item)
      .filter((i) => !applied.has(i));
    const missing = missingCore(s.vitals);
    const gearText = todo.length ? `Still to put on: ${list(todo.slice(0, 4).map((i) => i.toLowerCase()))}` : 'Everything recommended is on';
    return `${gearText}.${missing.length ? ` Then give me ${list(missing.slice(0, 3))}.` : ''}`;
  }
  if (MISSING_ASK.test(raw)) {
    const missing = missingCore(s.vitals);
    return missing.length ? `Still need ${list(missing.slice(0, 4))}.` : 'ABCDE vitals are complete.';
  }
  return null;
}
