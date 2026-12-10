/**
 * Receiving hospitals for the ER referral workflow - DEMO DATA.
 *
 * Five fictional facilities along the Electronic City / Hosur Road corridor (Bengaluru).
 * Names, bed counts and doctors are invented for the demo and are labelled as such in
 * the UI; swap this file for a live bed-availability feed in production.
 */
import { ACCIDENT_SITE, computeEta } from '../logic/geo.js';

export type Specialty = 'Level-1 Trauma' | 'Neurosurgery' | 'Cardiac Cath Lab' | 'Burns' | 'Orthopedics';

export interface Hospital {
  id: string;
  name: string;
  /** Demo coordinates on the corridor (simulated telemetry; no map API). */
  lat: number;
  lng: number;
  /** Road distance from the demo accident site (derived from the coordinates). */
  distanceKm: number;
  /** Drive time from the demo accident site at the telemetry speed (derived). */
  etaMins: number;
  specialties: Specialty[];
  icuBedsAvailable: number;
  onDutyDoctor: string;
  /** Government hospital (this pre-alerted ER) or a private referral hospital. */
  ownership: 'govt' | 'private';
}

export const DEMO_DATA_LABEL = 'Demo data - fictional hospitals';

const DEMO_HOSPITALS: ReadonlyArray<Omit<Hospital, 'distanceKm' | 'etaMins'>> = [
  {
    id: 'hosur-road-general',
    name: 'Hosur Road General Hospital',
    lat: 12.8663,
    lng: 77.6703,
    specialties: ['Orthopedics'],
    icuBedsAvailable: 2,
    onDutyDoctor: 'Dr. A. Rao · Emergency Medicine',
    ownership: 'govt',
  },
  {
    id: 'ecity-trauma',
    name: 'Electronic City Trauma Centre',
    lat: 12.8306,
    lng: 77.7014,
    specialties: ['Level-1 Trauma', 'Neurosurgery', 'Orthopedics'],
    icuBedsAvailable: 3,
    onDutyDoctor: 'Dr. S. Iyer · Trauma Surgery',
    ownership: 'private',
  },
  {
    id: 'hosur-burns-unit',
    name: 'Hosur Road Burns & Plastics Unit',
    lat: 12.8014,
    lng: 77.6861,
    specialties: ['Burns', 'Orthopedics'],
    icuBedsAvailable: 1,
    onDutyDoctor: 'Dr. M. Khan · Plastic Surgery',
    ownership: 'private',
  },
  {
    id: 'bommasandra-cardiac',
    name: 'Bommasandra Heart & Multispecialty',
    lat: 12.8077,
    lng: 77.706,
    specialties: ['Cardiac Cath Lab', 'Level-1 Trauma', 'Orthopedics'],
    icuBedsAvailable: 4,
    onDutyDoctor: 'Dr. P. Nair · Cardiology',
    ownership: 'private',
  },
  {
    id: 'silk-board-neuro',
    name: 'Silk Board Neuro & Spine Institute',
    lat: 12.9121,
    lng: 77.6282,
    specialties: ['Neurosurgery', 'Level-1 Trauma'],
    icuBedsAvailable: 0,
    onDutyDoctor: 'Dr. R. Menon · Neurosurgery',
    ownership: 'private',
  },
];

/** Distance and ETA come from the same formula as the live ambulance telemetry, so they always agree. */
export const HOSPITALS: readonly Hospital[] = DEMO_HOSPITALS.map((h) => {
  const eta = computeEta(ACCIDENT_SITE, h);
  return { ...h, distanceKm: Math.round(eta.distanceKm * 10) / 10, etaMins: eta.etaMins };
});

/** The default receiving hospital: the nearest one (where the ambulance heads first). */
export const NEAREST_HOSPITAL_ID = [...HOSPITALS].sort((a, b) => a.etaMins - b.etaMins)[0].id;

export const hospitalById = (id: string | null | undefined): Hospital | undefined => HOSPITALS.find((h) => h.id === id);
