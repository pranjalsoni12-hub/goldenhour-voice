/**
 * "Noisy venue: Hold Space" - optional push-to-talk for very loud halls. Hands-free stays the
 * default; with the switch on, only speech said while Space (or the on-screen talk button) is held
 * reaches the recogniser. Per-browser setting (a presenter convenience), shared by every tab of
 * this window through one module.
 */
const KEY = 'gh.noisyVenuePtt';
/** A hold released this recently still covers the segment the VAD is closing (redemption tail). */
const RELEASE_GRACE_MS = 900;

let enabled = readEnabled();
let heldSince: number | null = null;
let releasedAt = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function readEnabled(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export const pttEnabled = () => enabled;
export const pttHeld = () => heldSince !== null;

export function setPttEnabled(on: boolean): void {
  enabled = on;
  if (!on) heldSince = null;
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    // private window: the switch still works for this page
  }
  emit();
}

export function pttDown(now = Date.now()): void {
  if (!enabled || heldSince !== null) return;
  heldSince = now;
  emit();
}

export function pttUp(now = Date.now()): void {
  if (heldSince === null) return;
  heldSince = null;
  releasedAt = now;
  emit();
}

/** Did a hold overlap this VAD segment (start .. close, with the release grace)? */
export function pttCovered(startedAt: number, closedAt: number): boolean {
  if (heldSince !== null) return heldSince <= closedAt;
  // Released while (or just before the VAD noticed) the segment was being spoken.
  return releasedAt > 0 && releasedAt >= startedAt - RELEASE_GRACE_MS && releasedAt <= closedAt;
}

export function onPttChange(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** Tests. */
export function resetPtt(): void {
  enabled = false;
  heldSince = null;
  releasedAt = 0;
  emit();
}

const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
};

let installed = false;
/** Space = talk while the switch is on (never while typing in a box). */
export function installPttKeys(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('keydown', (e) => {
    if (!enabled || e.code !== 'Space' || typing(e.target)) return;
    e.preventDefault();
    if (!e.repeat) pttDown();
  });
  window.addEventListener('keyup', (e) => {
    if (e.code !== 'Space') return;
    pttUp();
  });
  window.addEventListener('blur', () => pttUp());
}
