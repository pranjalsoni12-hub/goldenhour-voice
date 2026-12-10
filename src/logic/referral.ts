import { HOSPITALS, hospitalById, NEAREST_HOSPITAL_ID, type Hospital, type Specialty } from '../data/hospitals';
import type { Flag, SharedState } from '../types';

/**
 * Smart hospital referral for the ER on-duty doctor - deterministic rules, no LLM.
 * Maps the bystander-reported flags to the specialties the patient needs, flags a
 * capability mismatch at the receiving hospital, and ranks capable alternatives.
 */
export interface Requirement {
  specialty: Specialty;
  because: string;
}

const RULES: ReadonlyArray<{ flag: Flag; specialty: Specialty; because: string }> = [
  { flag: 'suspected_head_injury', specialty: 'Neurosurgery', because: 'Suspected head injury' },
  { flag: 'unconscious', specialty: 'Neurosurgery', because: 'Altered consciousness after trauma' },
  { flag: 'suspected_spine', specialty: 'Neurosurgery', because: 'Suspected spine injury' },
  { flag: 'severe_bleeding', specialty: 'Level-1 Trauma', because: 'Severe bleeding' },
  { flag: 'not_breathing', specialty: 'Level-1 Trauma', because: 'Not breathing / CPR' },
  { flag: 'breathing_restored', specialty: 'Level-1 Trauma', because: 'CPR given at scene' },
  { flag: 'suspected_fracture', specialty: 'Orthopedics', because: 'Suspected fracture' },
  { flag: 'chest_pain', specialty: 'Cardiac Cath Lab', because: 'Chest pain' },
];

export function requiredSpecialties(flags: readonly Flag[]): Requirement[] {
  const out: Requirement[] = [];
  for (const r of RULES) {
    if (!flags.includes(r.flag)) continue;
    const existing = out.find((x) => x.specialty === r.specialty);
    if (existing) existing.because = `${existing.because} · ${r.because}`;
    else out.push({ specialty: r.specialty, because: r.because });
  }
  return out;
}

/** Specialties the patient needs that this hospital lacks (empty = capable). */
export function capabilityGaps(hospital: Hospital, flags: readonly Flag[]): Requirement[] {
  return requiredSpecialties(flags).filter((r) => !hospital.specialties.includes(r.specialty));
}

export interface RankedHospital {
  hospital: Hospital;
  missing: Requirement[];
  /** Has every needed specialty AND at least one ICU bed. */
  capable: boolean;
}

/**
 * Divert options: hospitals with every needed specialty and a free ICU bed, nearest
 * (by ETA) first. If none is fully capable, the best partial matches follow, marked
 * as such. The current destination is never offered.
 */
export function rankDiversions(flags: readonly Flag[], excludeId?: string | null, hospitals: readonly Hospital[] = HOSPITALS): RankedHospital[] {
  return hospitals
    .filter((h) => h.id !== excludeId)
    .map((h) => {
      const missing = capabilityGaps(h, flags);
      return { hospital: h, missing, capable: missing.length === 0 && h.icuBedsAvailable > 0 };
    })
    .sort(
      (a, b) =>
        Number(b.capable) - Number(a.capable) ||
        a.missing.length - b.missing.length ||
        Number(b.hospital.icuBedsAvailable > 0) - Number(a.hospital.icuBedsAvailable > 0) ||
        a.hospital.etaMins - b.hospital.etaMins,
    );
}

export function destinationOf(s: Pick<SharedState, 'destinationId'>): Hospital {
  return hospitalById(s.destinationId) ?? hospitalById(NEAREST_HOSPITAL_ID)!;
}

/** When CPR was first coached (from the step log), for the clinical summary + referral brief. */
export function cprStartedAt(s: Pick<SharedState, 'stepsGiven'>): number | null {
  return s.stepsGiven.find((g) => g.id === 'cpr')?.ts ?? null;
}
