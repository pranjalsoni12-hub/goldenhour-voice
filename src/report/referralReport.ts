import { hospitalById, type Hospital } from '../data/hospitals';
import { buildBrief } from '../logic/brief';
import { vitalsSummary } from '../logic/clinicalQa';
import { erBriefing } from '../logic/erBrief';
import { capabilityGaps, cprStartedAt, destinationOf, rankDiversions } from '../logic/referral';
import type { SharedState } from '../types';

/**
 * ER on-duty doctor referral summary as structured data. "Origin" is the hospital the
 * ambulance was first heading to; the missing specialties and the capable target are
 * computed against it, so the report still explains a diversion after it happened.
 */
export interface ReferralReport {
  summary: string;
  latestVitals: string;
  origin: { id: string; name: string };
  missingSpecialties: string[];
  reasons: string[];
  /** Nearest fully capable hospital with a free ICU bed (null when the origin is capable). */
  capableTarget: { id: string; name: string; etaMins: number } | null;
  destination: { id: string; name: string; etaMins: number; capable: boolean };
  decision: 'accepted' | 'diverted' | 'pending';
  diversions: Array<{ from: string; to: string; reason: string; at: number }>;
  cprStartedAt: number | null;
  briefLines: string[];
}

const ref = (h: Hospital) => ({ id: h.id, name: h.name, etaMins: h.etaMins });

export function buildReferralReport(s: SharedState, now = Date.now()): ReferralReport {
  const dest = destinationOf(s);
  const origin = hospitalById(s.erDecision.diversions[0]?.from) ?? dest;
  const gaps = capabilityGaps(origin, s.flags);
  const target = gaps.length ? rankDiversions(s.flags, origin.id).find((r) => r.capable)?.hospital : undefined;
  const accepted = s.erDecision.acceptedHospitalId === dest.id;
  return {
    summary: erBriefing(s),
    latestVitals: vitalsSummary(s),
    origin: { id: origin.id, name: origin.name },
    missingSpecialties: gaps.map((g) => g.specialty),
    reasons: gaps.map((g) => g.because),
    capableTarget: target ? ref(target) : null,
    destination: { ...ref(dest), capable: capabilityGaps(dest, s.flags).length === 0 },
    decision: accepted ? 'accepted' : s.erDecision.diversions.length ? 'diverted' : 'pending',
    diversions: s.erDecision.diversions.map((d) => ({ ...d })),
    cprStartedAt: cprStartedAt(s),
    briefLines: buildBrief(s, now),
  };
}
