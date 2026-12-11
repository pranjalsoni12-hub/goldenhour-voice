import type { Phase, SharedState } from '../types';
import { liveAmbulance } from './telemetry';

/** Silence before a check-in on a coached step, and the gap between check-ins. */
export const STEP_CHECKIN_SILENCE_MS = 11_000;
export const STEP_CHECKIN_REPEAT_MS = 25_000;

/** Is a silence check-in due on the current step? (Pure - the engine ticks it once a second.) */
export function stepCheckInDue(c: {
  phase: Phase;
  noiseFallback: boolean;
  stepId: string | undefined;
  now: number;
  lastActivityAt: number;
  lastCheckInAt: number;
  micOn: boolean;
  locked: boolean;
  suspended: boolean;
}): boolean {
  if (c.phase !== 'steps' || c.noiseFallback || !c.stepId || c.stepId === 'breathing_check') return false;
  if (!c.micOn || c.locked || c.suspended || !c.lastActivityAt) return false;
  if (c.now - c.lastActivityAt < STEP_CHECKIN_SILENCE_MS) return false;
  return !c.lastCheckInAt || c.now - c.lastCheckInAt >= STEP_CHECKIN_REPEAT_MS;
}

/** Within this of the scene the unit can be "here" (GPS / ETA rounding). */
export const ARRIVAL_KM = 1;
export const ARRIVAL_SECONDS = 120;

/**
 * Can the ambulance really be at the scene now? No live telemetry (no unit tracked) -> trust the
 * caller; otherwise only at the scene, after pickup, or within ~1 km / 2 min.
 */
export function arrivalPlausible(s: Pick<SharedState, 'ambulance'>, now: number): boolean {
  const amb = liveAmbulance(s, now);
  if (!amb) return true;
  if (amb.status === 'at_scene' || amb.pickedUpAt !== null || amb.leg !== 'scene') return true;
  return amb.toScene.distanceKm <= ARRIVAL_KM || amb.toScene.etaSeconds <= ARRIVAL_SECONDS;
}
