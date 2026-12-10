/**
 * Presenter "Mute audio" switch (per tab). While muted nothing is played - speech, CPR count,
 * metronome clicks, ringtone - but every line is still logged and shown on screen, and the mic
 * keeps working.
 */
let muted = false;
const listeners = new Set<(muted: boolean) => void>();

export const isAudioMuted = (): boolean => muted;

export function setAudioMuted(next: boolean): void {
  if (next === muted) return;
  muted = next;
  listeners.forEach((l) => l(muted));
}

export function onMuteChange(listener: (muted: boolean) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
