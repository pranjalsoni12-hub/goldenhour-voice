/**
 * Doctor's Hub roster - DEMO DATA (fictional specialists), two per speciality, with a live
 * status. Swap for a real on-call roster feed in production.
 */
export type SpecialistStatus = 'Online' | 'In OT' | 'Notified';

export interface Specialist {
  id: string;
  name: string;
  specialty: 'Neurosurgery' | 'Trauma Surgery' | 'Cardiology / ICU' | 'ICU';
  status: SpecialistStatus;
}

export const HUB_NAME = 'Trauma Super-Speciality Hub';

export const SPECIALISTS: readonly Specialist[] = [
  { id: 'nair', name: 'Dr. Arvind Nair', specialty: 'Neurosurgery', status: 'Online' },
  { id: 'rao', name: 'Dr. Vikram Rao', specialty: 'Trauma Surgery', status: 'Online' },
  { id: 'menon', name: 'Dr. Priya Menon', specialty: 'Cardiology / ICU', status: 'Online' },
  { id: 'verma', name: 'Dr. R. Verma', specialty: 'ICU', status: 'Online' },
  { id: 'kulkarni', name: 'Dr. Meera Kulkarni', specialty: 'Neurosurgery', status: 'In OT' },
  { id: 'deshmukh', name: 'Dr. S. Deshmukh', specialty: 'Trauma Surgery', status: 'Notified' },
];

/** "6 doctors notified · 4 online" - every specialist is notified when the ER sends the report. */
export function rosterSummary(list: readonly Specialist[] = SPECIALISTS): string {
  const online = list.filter((d) => d.status === 'Online').length;
  return `${list.length} doctors notified · ${online} online`;
}

export const specialistById = (id: string | null | undefined) => SPECIALISTS.find((s) => s.id === id);
export const specialistLabel = (s: Specialist) => `${s.name} · ${s.specialty}`;

/** One-tap protocols (demo backup): each is spoken / parsed exactly like a voice note. */
export const QUICK_ORDERS: ReadonlyArray<{ id: string; label: string; specialistId: string; text: string }> = [
  {
    id: 'icp',
    label: 'Head Injury / Raised ICP',
    specialistId: 'nair',
    text: 'Start Mannitol 20% IV drip at 20 to 30 drops per minute, keep head elevated 30 degrees, maintain SpO2 above 94, and strictly avoid hypotonic fluids like D5W or nasal intubation.',
  },
  {
    id: 'haemorrhage',
    label: 'Massive Haemorrhage',
    specialistId: 'rao',
    text: "Give TXA 1 g IV over 10 minutes, Ringer's lactate IV at 100 ml per hour, keep direct pressure on the wound, and avoid NSAIDs.",
  },
  {
    id: 'spine',
    label: 'Spinal Precautions',
    specialistId: 'rao',
    text: 'Keep the cervical collar on, oxygen by mask at 10 litres per minute, maintain SpO2 above 94, and avoid sedatives.',
  },
];
