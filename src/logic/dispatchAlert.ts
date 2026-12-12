import type { Flag, SharedState } from '../types';

/**
 * The live dispatch alert: what the Twilio phone call reads out (api/call/trigger.ts)
 * and what the in-app "incoming call" simulation shows and speaks. Pure; built only
 * from validated fields (flag ids, numbers) so no free text ever reaches TwiML.
 */
export const FLAG_HI: Record<Flag, string> = {
  unconscious: 'बेहोश',
  helmet_on: 'हेलमेट पहना है',
  severe_bleeding: 'तेज़ खून बह रहा है',
  suspected_spine: 'गर्दन या रीढ़ में चोट की आशंका',
  suspected_fracture: 'हड्डी टूटने की आशंका',
  not_breathing: 'साँस नहीं चल रही',
  breathing_restored: 'सीपीआर के बाद साँस लौटी',
  chest_pain: 'छाती में दर्द',
  suspected_head_injury: 'सिर में चोट की आशंका',
};

const FLAG_EN: Record<Flag, string> = {
  unconscious: 'unconscious',
  helmet_on: 'helmet on',
  severe_bleeding: 'severe bleeding',
  suspected_spine: 'possible spine injury',
  suspected_fracture: 'possible fracture',
  not_breathing: 'not breathing',
  breathing_restored: 'breathing back after CPR',
  chest_pain: 'chest pain',
  suspected_head_injury: 'possible head injury',
};

export interface AlertInput {
  caseId?: string;
  /** The locked scene place ("Silk Board flyover"), or null while the caller has not given it. */
  place?: string | null;
  lat?: number;
  lng?: number;
  flags: Flag[];
  cpr: boolean;
}

export const isFlag = (f: unknown): f is Flag => typeof f === 'string' && Object.prototype.hasOwnProperty.call(FLAG_HI, f);

export function alertFromState(s: Pick<SharedState, 'caseId' | 'gps' | 'flags' | 'phase' | 'breathing'> & Partial<Pick<SharedState, 'locationLockedAt' | 'locationLockSource' | 'spokenLocation'>>): AlertInput {
  // Coordinates only from a locked location: an approximate corridor point is never a scene.
  const locked = s.locationLockedAt != null;
  return {
    caseId: s.caseId ?? undefined,
    place: locked ? (s.locationLockSource === 'spoken_landmark' && s.spokenLocation ? s.spokenLocation.text : 'live link pin') : null,
    lat: locked ? s.gps?.lat : undefined,
    lng: locked ? s.gps?.lng : undefined,
    flags: [...s.flags],
    // "Not breathing" always means CPR is being coached (it starts in the same tick).
    cpr: s.phase === 'cpr' || s.breathing === 'no' || s.flags.includes('not_breathing'),
  };
}

/** Hindi alert read out on the call (Devanagari for a clean hi-IN voice). */
export function alertSpeech(a: AlertInput): string {
  const parts = ['गोल्डनआवर वॉइस आपातकालीन अलर्ट।', 'सड़क दुर्घटना।'];
  if (a.place && a.place !== 'live link pin') parts.push(`लोकेशन: ${a.place}।`);
  else if (a.lat !== undefined && a.lng !== undefined) parts.push(`लोकेशन: ${a.lat.toFixed(4)}, ${a.lng.toFixed(4)}।`);
  else if (a.place === null) parts.push('लोकेशन अभी नहीं मिली है।');
  const injuries = a.flags.filter((f) => f !== 'not_breathing' && f !== 'breathing_restored').map((f) => FLAG_HI[f]);
  if (injuries.length) parts.push(`संभावित चोट: ${injuries.join(', ')}।`);
  parts.push(
    a.cpr
      ? 'मरीज़ की साँस नहीं चल रही, मददगार सीपीआर कर रहे हैं।'
      : a.flags.includes('breathing_restored')
        ? 'सीपीआर के बाद साँस लौट आई है, हालत गंभीर है।'
        : 'सीपीआर की ज़रूरत अभी नहीं बताई गई।',
  );
  return parts.join(' ');
}

/** English subtitle for the same alert (shown on the incoming-call screen). */
export function alertSummaryEn(a: AlertInput): string {
  const injuries = a.flags.filter((f) => f !== 'not_breathing' && f !== 'breathing_restored').map((f) => FLAG_EN[f]);
  const where =
    a.place && a.place !== 'live link pin'
      ? ` near ${a.place}`
      : a.lat !== undefined && a.lng !== undefined
        ? ` at ${a.lat.toFixed(4)}, ${a.lng.toFixed(4)}`
        : a.place === null
          ? ' - location not yet given (not dispatched)'
          : '';
  return [
    `Road crash${where}.`,
    injuries.length ? `Suspected: ${injuries.join(', ')}.` : '',
    a.cpr ? 'Not breathing - bystander doing CPR.' : a.flags.includes('breathing_restored') ? 'Breathing back after bystander CPR - critical.' : 'CPR not reported.',
  ]
    .filter(Boolean)
    .join(' ');
}

/** Critical triggers for the automatic alert call: not breathing, severe bleeding, or an ER pre-alert. */
export function shouldAutoAlertCall(s: Pick<SharedState, 'started' | 'handoffAt' | 'alertCall' | 'flags' | 'erAlert'>): boolean {
  if (!s.started || s.handoffAt !== null || s.alertCall) return false;
  return s.flags.includes('not_breathing') || s.flags.includes('severe_bleeding') || s.erAlert !== null;
}
