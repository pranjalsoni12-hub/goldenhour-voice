import { hospitalById, NEAREST_HOSPITAL_ID, type Hospital } from '../data/hospitals';
import type { Ambulance, AmbulanceLeg, SharedState } from '../types';
import { ACCIDENT_SITE, BASE, computeEta, haversineKm, ROAD_FACTOR, SPEED_KMH, type LatLng } from './geo';

/**
 * Simulated 108 ambulance telemetry (zero-key): one unit drives
 * 108 base -> Stop 1 (accident site) -> Stop 2 (destination hospital).
 *
 * The position is a pure function of a time anchor, so every tab - and the reducer -
 * derives the same answer for the same time. Moving along the straight leg at
 * SPEED_KMH / ROAD_FACTOR makes the road-distance ETA count down in real time.
 */
export const UNIT_ID = 'KA-01-G-108';
export const UNIT_LABEL = '108 · KA-01-G-108';
export const SIMULATED_TAG = 'Simulated GPS';
export const PLAYBACK_RATES = [0, 1, 10] as const;

/** Straight-line speed along a leg that matches SPEED_KMH on the road. */
const STRAIGHT_KMH = SPEED_KMH / ROAD_FACTOR;
const KM_EPSILON = 1e-6;

const hospitalOrNearest = (id: string | null | undefined): Hospital => hospitalById(id) ?? hospitalById(NEAREST_HOSPITAL_ID)!;

/** Where the current leg ends. */
export function legTarget(leg: AmbulanceLeg, hospitalId: string): LatLng {
  return leg === 'scene' ? ACCIDENT_SITE : hospitalOrNearest(hospitalId);
}

function lerp(a: LatLng, b: LatLng, f: number): LatLng {
  return { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f };
}

/** Position on the current leg at `now`, and whether the leg's end has been reached. */
export function positionAt(amb: Ambulance, now: number): { pos: LatLng; arrived: boolean; kmDone: number } {
  const target = legTarget(amb.leg, amb.hospitalId);
  const legKm = haversineKm(amb.legFrom, target);
  const elapsedH = Math.max(0, now - amb.anchorAt) / 3_600_000;
  const kmDone = Math.min(legKm, amb.anchorKm + elapsedH * STRAIGHT_KMH * amb.rate);
  const arrived = legKm - kmDone <= KM_EPSILON;
  return { pos: arrived ? { ...target } : lerp(amb.legFrom, target, legKm ? kmDone / legKm : 1), arrived, kmDone };
}

/**
 * When the unit reached (or will reach) the hospital: a stable timestamp for the "door" - the
 * door-to-triage / CT / OT clocks start here, never at the pre-alert. null before pickup.
 */
export function hospitalArrivalAt(amb: Ambulance | null | undefined): number | null {
  if (!amb || amb.leg !== 'hospital') return null;
  const legKm = haversineKm(amb.legFrom, legTarget(amb.leg, amb.hospitalId));
  const kmh = STRAIGHT_KMH * amb.rate;
  if (kmh <= 0) return null;
  return amb.anchorAt + (Math.max(0, legKm - amb.anchorKm) / kmh) * 3_600_000;
}

/** Snapshot of the unit at `now`: position, status and both legs. */
export function advanceAmbulance(amb: Ambulance, now: number): Ambulance {
  const { pos, arrived, kmDone } = positionAt(amb, now);
  const hospital = hospitalOrNearest(amb.hospitalId);
  if (amb.leg === 'scene') {
    const toScene = arrived ? { distanceKm: 0, etaSeconds: 0 } : computeEta(pos, ACCIDENT_SITE);
    const onward = computeEta(ACCIDENT_SITE, hospital);
    const status = arrived ? 'at_scene' : kmDone <= KM_EPSILON ? 'dispatched' : 'en_route_scene';
    return {
      ...amb,
      lat: pos.lat,
      lng: pos.lng,
      status,
      toScene: { distanceKm: toScene.distanceKm, etaSeconds: toScene.etaSeconds },
      toHospital: { distanceKm: toScene.distanceKm + onward.distanceKm, etaSeconds: toScene.etaSeconds + onward.etaSeconds, viaScene: true },
      updatedAt: now,
    };
  }
  const toHospital = arrived ? { distanceKm: 0, etaSeconds: 0 } : computeEta(pos, hospital);
  return {
    ...amb,
    lat: pos.lat,
    lng: pos.lng,
    status: arrived ? 'at_hospital' : 'en_route_hospital',
    toScene: { distanceKm: 0, etaSeconds: 0 },
    toHospital: { distanceKm: toHospital.distanceKm, etaSeconds: toHospital.etaSeconds, viaScene: false },
    updatedAt: now,
  };
}

/** A new unit leaving the 108 base for the accident site. */
export function dispatchAmbulance(at: number, hospitalId: string, rate = 1): Ambulance {
  const blank: Ambulance = {
    unitId: UNIT_ID,
    lat: BASE.lat,
    lng: BASE.lng,
    status: 'dispatched',
    toScene: { distanceKm: 0, etaSeconds: 0 },
    toHospital: { distanceKm: 0, etaSeconds: 0, viaScene: true },
    hospitalId,
    leg: 'scene',
    legFrom: { ...BASE },
    anchorAt: at,
    anchorKm: 0,
    rate,
    dispatchedAt: at,
    pickedUpAt: null,
    milestoneAt: null,
    updatedAt: at,
  };
  return advanceAmbulance(blank, at);
}

/** Start a fresh anchor at the current position (no jump when the rate or route changes). */
function reanchor(amb: Ambulance, now: number): Ambulance {
  const cur = advanceAmbulance(amb, now);
  return { ...cur, legFrom: { lat: cur.lat, lng: cur.lng }, anchorKm: 0, anchorAt: now };
}

/** Pause / real time / fast-forward, continuing from exactly where the unit is. */
export function setAmbulanceRate(amb: Ambulance, rate: number, now: number): Ambulance {
  const r = (PLAYBACK_RATES as readonly number[]).includes(rate) ? rate : 1;
  return advanceAmbulance({ ...reanchor(amb, now), rate: r }, now);
}

/**
 * The crew has the patient (handoff / arrival confirmed): the unit is at the accident site
 * - snapped there if the simulation had not got there yet - and drives straight to Stop 2.
 */
export function pickUp(amb: Ambulance, now: number): Ambulance {
  if (amb.leg === 'hospital') return advanceAmbulance(amb, now);
  return advanceAmbulance({ ...amb, leg: 'hospital', legFrom: { ...ACCIDENT_SITE }, anchorAt: now, anchorKm: 0, pickedUpAt: now }, now);
}

/**
 * ER divert: before pickup the unit still goes to the accident site first (Stop 1 is never
 * skipped) and only the onward hospital changes; with the patient on board it turns
 * towards the new hospital from where it is now.
 */
export function retarget(amb: Ambulance, hospitalId: string, now: number): Ambulance {
  if (amb.hospitalId === hospitalId) return advanceAmbulance(amb, now);
  if (amb.leg === 'scene') return advanceAmbulance({ ...amb, hospitalId }, now);
  return advanceAmbulance({ ...reanchor(amb, now), hospitalId }, now);
}

/** Live view of the unit for UI / voice answers (the stored snapshot may be a few seconds old). */
export function liveAmbulance(s: Pick<SharedState, 'ambulance'>, now: number): Ambulance | null {
  return s.ambulance ? advanceAmbulance(s.ambulance, now) : null;
}

/** Badge for the route: the ER locked the bay here, or the patient was diverted here. */
export function routeBadge(s: Pick<SharedState, 'destinationId' | 'erDecision'>): 'confirmed' | 'diverted' | null {
  const dest = hospitalOrNearest(s.destinationId);
  if (s.erDecision.acceptedHospitalId === dest.id) return 'confirmed';
  const last = s.erDecision.diversions[s.erDecision.diversions.length - 1];
  return last && last.to === dest.id ? 'diverted' : null;
}

/** Free Google Maps directions deep link (no key). */
export function mapsLink(origin: LatLng, destination: LatLng): string {
  const p = (x: LatLng) => `${x.lat.toFixed(5)},${x.lng.toFixed(5)}`;
  return `https://www.google.com/maps/dir/?api=1&origin=${p(origin)}&destination=${p(destination)}&travelmode=driving`;
}

/** "4 min 05 sec" / "45 sec". */
export function formatEta(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m ? `${m} min ${String(r).padStart(2, '0')} sec` : `${r} sec`;
}

/** Whole minutes for speech and short labels (at least 1 while still moving). */
export function etaMinutes(seconds: number): number {
  return seconds <= 0 ? 0 : Math.max(1, Math.round(seconds / 60));
}

export const formatKm = (km: number) => `${km.toFixed(1)} km`;

/** The "about 2 minutes away" update is due: still driving to the scene, close, not yet posted. */
export const MILESTONE_SECONDS = 120;
export function needsMilestone(amb: Pick<Ambulance, 'status' | 'toScene' | 'milestoneAt'>, handoffAt: number | null): boolean {
  return handoffAt === null && amb.milestoneAt === null && amb.status === 'en_route_scene' && amb.toScene.etaSeconds <= MILESTONE_SECONDS;
}

/** Share of the base -> accident site drive already done (fixed total, so re-anchoring never resets it). */
export const SCENE_DRIVE_KM = computeEta(BASE, ACCIDENT_SITE).distanceKm;
export function sceneProgress(amb: Pick<Ambulance, 'leg' | 'toScene'>): number {
  if (amb.leg === 'hospital') return 1;
  return Math.min(1, Math.max(0, 1 - amb.toScene.distanceKm / SCENE_DRIVE_KM));
}

// ---------------------------------------------------------------- view models (mini-map, banners, tracker)

/** Short hospital name for labels: no "(demo)" suffix. */
export const shortHospitalName = (h: Pick<Hospital, 'name'>) => h.name.replace(/\s*\(demo\)\s*$/i, '');

type Badge = ReturnType<typeof routeBadge>;

export interface RouteLines {
  status: Ambulance['status'];
  /** ER status pill: "108 En Route to Scene" / "At Scene" / "Inbound to ER · 3.1 km · 5 min" / "Arrived at ER". */
  erStatus: string;
  /** Stop 1 line (null once the patient is on board). */
  stop1: string | null;
  /** Stop 2 line ("Stop 2 · X: … (via accident site)" / "En Route to X: …" / "REFERRED → X · …"). */
  stop2: string;
  badge: Badge;
  hospitalName: string;
  /** Google Maps directions: accident site before pickup, hospital after. */
  navigate: { href: string; label: string };
}

/** The same two-stop wording for the EMT banner, the ER banner and the tracker. */
export function routeLines(s: Pick<SharedState, 'ambulance' | 'destinationId' | 'erDecision'>, now: number): RouteLines | null {
  const amb = liveAmbulance(s, now);
  if (!amb) return null;
  const hospital = hospitalOrNearest(amb.hospitalId);
  const name = shortHospitalName(hospital);
  const badge = routeBadge(s);
  const km = formatKm(amb.toHospital.distanceKm);
  const mins = `${etaMinutes(amb.toHospital.etaSeconds)} min`;
  const here = { lat: amb.lat, lng: amb.lng };
  if (amb.leg === 'scene') {
    const stop1 = amb.status === 'at_scene' ? 'Stop 1 · Accident Site: arrived' : `Stop 1 · Accident Site: ${formatKm(amb.toScene.distanceKm)} · ${formatEta(amb.toScene.etaSeconds)}`;
    return {
      status: amb.status,
      erStatus: amb.status === 'at_scene' ? 'At Scene' : '108 En Route to Scene',
      stop1,
      stop2: `Stop 2 · ${badge === 'diverted' ? `REFERRED → ${name}` : name}: ${km} · ${mins} (via accident site)`,
      badge,
      hospitalName: name,
      navigate: { href: mapsLink(here, ACCIDENT_SITE), label: 'Navigate in Google Maps · Accident Site' },
    };
  }
  const arrived = amb.status === 'at_hospital';
  return {
    status: amb.status,
    erStatus: arrived ? 'Arrived at ER' : `Inbound to ER · ${km} · ${mins}`,
    stop1: null,
    stop2: arrived ? `Arrived at ${name}` : badge === 'diverted' ? `REFERRED → ${name} · ${km} · ${mins}` : `En Route to ${name}: ${km} · ${mins}`,
    badge,
    hospitalName: name,
    navigate: { href: mapsLink(here, hospital), label: `Navigate in Google Maps · ${name}` },
  };
}

export interface MapPoint {
  x: number;
  y: number;
}
export interface RouteMapModel {
  width: number;
  height: number;
  ambulance: MapPoint & { status: Ambulance['status'] };
  scene: MapPoint & { done: boolean };
  hospital: MapPoint & { id: string; label: string };
  /** Hospital the patient was diverted away from (drawn faint). */
  previous: (MapPoint & { label: string }) | null;
  paths: Array<{ id: 'toScene' | 'onward' | 'previous'; d: string; tone: 'live' | 'onward' | 'diverted' | 'confirmed' | 'old' }>;
  badge: Badge;
}

/**
 * Corridor schematic for the SVG mini-map: the unit, Stop 1 and Stop 2 (plus the old
 * destination after a divert), projected into the view box with equal x / y scale.
 */
export function routeMapModel(
  s: Pick<SharedState, 'ambulance' | 'destinationId' | 'erDecision'>,
  now: number,
  size: { width: number; height: number; pad?: number } = { width: 320, height: 180 },
): RouteMapModel | null {
  const amb = liveAmbulance(s, now);
  if (!amb) return null;
  const hospital = hospitalOrNearest(amb.hospitalId);
  const last = s.erDecision.diversions[s.erDecision.diversions.length - 1];
  const prevHospital = last && last.to === hospital.id ? hospitalById(last.from) ?? null : null;
  const pts: LatLng[] = [amb, ACCIDENT_SITE, hospital, ...(prevHospital ? [prevHospital] : [])];
  if (amb.leg === 'scene') pts.push(BASE);
  const pad = size.pad ?? 26;
  const lat0 = pts.reduce((a, p) => a + p.lat, 0) / pts.length;
  const kx = Math.cos((lat0 * Math.PI) / 180);
  const xs = pts.map((p) => p.lng * kx);
  const ys = pts.map((p) => -p.lat);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const spanX = Math.max(maxX - minX, 0.005);
  const spanY = Math.max(maxY - minY, 0.005);
  const scale = Math.min((size.width - 2 * pad) / spanX, (size.height - 2 * pad) / spanY);
  const offX = (size.width - spanX * scale) / 2;
  const offY = (size.height - spanY * scale) / 2;
  const project = (p: LatLng): MapPoint => ({
    x: Math.round((offX + (p.lng * kx - minX) * scale) * 10) / 10,
    y: Math.round((offY + (-p.lat - minY) * scale) * 10) / 10,
  });
  const line = (a: MapPoint, b: MapPoint) => `M${a.x},${a.y} L${b.x},${b.y}`;
  const A = project(amb);
  const S = project(ACCIDENT_SITE);
  const H = project(hospital);
  const P = prevHospital ? project(prevHospital) : null;
  const badge = routeBadge(s);
  const tone = badge === 'confirmed' ? 'confirmed' : badge === 'diverted' ? 'diverted' : 'onward';
  const paths: RouteMapModel['paths'] = [];
  if (P) paths.push({ id: 'previous', d: line(amb.leg === 'scene' ? S : A, P), tone: 'old' });
  if (amb.leg === 'scene') {
    if (amb.status !== 'at_scene') paths.push({ id: 'toScene', d: line(A, S), tone: 'live' });
    paths.push({ id: 'onward', d: line(S, H), tone });
  } else if (amb.status !== 'at_hospital') {
    paths.push({ id: 'onward', d: line(A, H), tone });
  }
  return {
    width: size.width,
    height: size.height,
    ambulance: { ...A, status: amb.status },
    scene: { ...S, done: amb.leg === 'hospital' },
    hospital: { ...H, id: hospital.id, label: shortHospitalName(hospital) },
    previous: P && prevHospital ? { ...P, label: shortHospitalName(prevHospital) } : null,
    paths,
    badge,
  };
}
