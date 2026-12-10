/**
 * Demo GPS: by default the crash scene is pinned to the demo corridor (Electronic City /
 * Hosur Road, Bengaluru) so the pin, briefs, banner and maps links always match the corridor
 * hospitals - a presenter's real location (another city) never shows next to them.
 * "Use my live GPS" in Demo -> Settings switches to the device's real position.
 */
const KEY = 'goldenhour.liveGps.v1';
const listeners = new Set<() => void>();

function load(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

let enabled = load();

export const liveGpsEnabled = () => enabled;

export function setLiveGps(on: boolean): void {
  if (on === enabled) return;
  enabled = on;
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    // storage blocked: the choice lasts for this page only
  }
  listeners.forEach((l) => l());
}

export function onLiveGpsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
