/**
 * Receiving hospitals for the ER referral workflow - DEMO DATA.
 *
 * Five fictional facilities along the Electronic City / Hosur Road corridor (Bengaluru).
 * Names, bed counts and doctors are invented for the demo and are labelled as such in
 * the UI; swap this file for a live bed-availability feed in production.
 */
export type Specialty = 'Level-1 Trauma' | 'Neurosurgery' | 'Cardiac Cath Lab' | 'Burns' | 'Orthopedics';

export interface Hospital {
  id: string;
  name: string;
  distanceKm: number;
  etaMins: number;
  specialties: Specialty[];
  icuBedsAvailable: number;
  onDutyDoctor: string;
}

export const DEMO_DATA_LABEL = 'Demo data - fictional hospitals';

export const HOSPITALS: readonly Hospital[] = [
  {
    id: 'hosur-road-general',
    name: 'Hosur Road General Hospital (demo)',
    distanceKm: 2.1,
    etaMins: 6,
    specialties: ['Orthopedics'],
    icuBedsAvailable: 2,
    onDutyDoctor: 'Dr. A. Rao · Emergency Medicine',
  },
  {
    id: 'ecity-trauma',
    name: 'Electronic City Trauma Centre (demo)',
    distanceKm: 4.8,
    etaMins: 11,
    specialties: ['Level-1 Trauma', 'Neurosurgery', 'Orthopedics'],
    icuBedsAvailable: 3,
    onDutyDoctor: 'Dr. S. Iyer · Trauma Surgery',
  },
  {
    id: 'hosur-burns-unit',
    name: 'Hosur Road Burns & Plastics Unit (demo)',
    distanceKm: 6.3,
    etaMins: 13,
    specialties: ['Burns', 'Orthopedics'],
    icuBedsAvailable: 1,
    onDutyDoctor: 'Dr. M. Khan · Plastic Surgery',
  },
  {
    id: 'bommasandra-cardiac',
    name: 'Bommasandra Heart & Multispecialty (demo)',
    distanceKm: 7.5,
    etaMins: 15,
    specialties: ['Cardiac Cath Lab', 'Level-1 Trauma', 'Orthopedics'],
    icuBedsAvailable: 4,
    onDutyDoctor: 'Dr. P. Nair · Cardiology',
  },
  {
    id: 'silk-board-neuro',
    name: 'Silk Board Neuro & Spine Institute (demo)',
    distanceKm: 9.2,
    etaMins: 19,
    specialties: ['Neurosurgery', 'Level-1 Trauma'],
    icuBedsAvailable: 0,
    onDutyDoctor: 'Dr. R. Menon · Neurosurgery',
  },
];

/** The default receiving hospital: the nearest one (where the ambulance heads first). */
export const NEAREST_HOSPITAL_ID = [...HOSPITALS].sort((a, b) => a.etaMins - b.etaMins)[0].id;

export const hospitalById = (id: string | null | undefined): Hospital | undefined => HOSPITALS.find((h) => h.id === id);
