/**
 * Zero-key geo math for the simulated 108 ambulance: great-circle (Haversine) distance,
 * an urban road factor and a fixed average speed. No map API, no tiles, no keys.
 */
export interface LatLng {
  lat: number;
  lng: number;
}

/** Straight-line distance x this factor = typical city road distance. */
export const ROAD_FACTOR = 1.35;
/** Average 108 ambulance speed on the urban corridor. */
export const SPEED_KMH = 35;

/** Demo corridor (Electronic City / Hosur Road, Bengaluru). */
export const BASE: LatLng = { lat: 12.871, lng: 77.648 }; // 108 base, where the unit starts
export const ACCIDENT_SITE: LatLng = { lat: 12.8452, lng: 77.6602 }; // Stop 1

const EARTH_RADIUS_KM = 6371.0088;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface Eta {
  /** Road distance (Haversine x ROAD_FACTOR). */
  distanceKm: number;
  etaSeconds: number;
  etaMins: number;
}

/** Road distance and drive time between two points at SPEED_KMH. */
export function computeEta(from: LatLng, to: LatLng): Eta {
  const distanceKm = haversineKm(from, to) * ROAD_FACTOR;
  const etaSeconds = Math.round((distanceKm / SPEED_KMH) * 3600);
  return { distanceKm, etaSeconds, etaMins: Math.round(etaSeconds / 60) };
}
