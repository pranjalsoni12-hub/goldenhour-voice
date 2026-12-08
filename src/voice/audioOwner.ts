import { audioSandboxed } from './audioSandbox';
import { metronome } from './metronome';
import { cancelSpeech } from './tts';

/**
 * Single owner of the bystander's audio. When the bystander screen is left (EMT / ER
 * view) or the case is handed off, everything that can make or hear sound on the
 * bystander side is stopped here: queued / in-flight cloud TTS (AbortController),
 * the playing <audio> element (paused and rewound), browser speechSynthesis, the CPR
 * metronome, and every registered capture stream (mic tracks, filters, VAD).
 */
const captureStoppers = new Set<() => void>();
let releases = 0;

/** Register a function that stops a mic capture pipeline; returns an unregister fn. */
export function registerCaptureStopper(stop: () => void): () => void {
  captureStoppers.add(stop);
  return () => {
    captureStoppers.delete(stop);
  };
}

export function releaseBystanderAudio(): void {
  releases += 1;
  if (audioSandboxed()) {
    metronome.stop(); // sandbox flag only; the live session's audio is left alone
    return;
  }
  cancelSpeech();
  try {
    if (typeof window !== 'undefined') window.speechSynthesis?.cancel();
  } catch {
    // ignore
  }
  metronome.stop();
  for (const stop of [...captureStoppers]) {
    try {
      stop();
    } catch {
      // a broken stopper must never block the others
    }
  }
}

/** Diagnostics / tests: how many times bystander audio was released. */
export const audioReleaseCount = () => releases;
