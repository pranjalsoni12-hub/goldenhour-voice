import { advanceAmbulance } from '../logic/telemetry';
import type { StoreHandle } from '../state/storeCore';

/** Owner tab refreshes the shared snapshot this often (the UI interpolates every second). */
export const SNAPSHOT_INTERVAL_MS = 5000;
export const TICK_MS = 1000;

/**
 * Drives the simulated 108 unit. The position itself is a pure function of the shared time
 * anchor, so this only commits snapshots: at once when something meaningful changes (status,
 * the 2-minute milestone), and every few seconds from the tab that owns the case. Updates are
 * idempotent in the reducer, so several tabs ticking at once never conflict.
 */
export class AmbulanceSim {
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private store: StoreHandle,
    private isOwner: () => boolean,
    private now: () => number = () => Date.now(),
  ) {}

  start(): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** One step (exposed for tests). Returns true when an update was committed. */
  tick(): boolean {
    const s = this.store.getState();
    const amb = s.ambulance;
    if (!s.started || !amb) return false;
    const now = this.now();
    const next = advanceAmbulance(amb, now);
    const changed = next.status !== amb.status || needsMilestone(next, s.handoffAt);
    const moving = amb.rate > 0 && next.status !== 'at_scene' && next.status !== 'at_hospital';
    const periodic = moving && this.isOwner() && now - amb.updatedAt >= SNAPSHOT_INTERVAL_MS;
    if (!changed && !periodic) return false;
    this.store.dispatch({ type: 'UPDATE_AMBULANCE_POS' });
    return true;
  }
}

/** The "about 2 minutes away" update is due: still driving to the scene, close, not yet posted. */
export const MILESTONE_SECONDS = 120;
export function needsMilestone(amb: { status: string; toScene: { etaSeconds: number }; milestoneAt: number | null }, handoffAt: number | null): boolean {
  return handoffAt === null && amb.milestoneAt === null && amb.status === 'en_route_scene' && amb.toScene.etaSeconds <= MILESTONE_SECONDS;
}
