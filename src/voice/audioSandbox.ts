/**
 * Audio sandbox for in-process evaluation runs.
 *
 * While a sandbox is open, the real engines run unchanged, but nothing reaches the
 * device: speech is recorded instead of played, the CPR metronome only flips a flag,
 * speech recognition never opens a microphone, and global audio teardown
 * (cancelSpeech / releaseBystanderAudio) leaves the live session alone. The same code
 * path therefore behaves identically in Node and in a browser tab.
 */
export interface SandboxSpeech {
  /** Text handed to the voice (screen wording; Bundeli when the line was Bundeli). */
  text: string;
  lang: 'hi-IN' | 'en-IN';
  role: 'bystander' | 'emt';
  dialect: 'hi' | 'bun';
  /** What the cloud voice (Sarvam) would receive. */
  cloud: string;
  /** What the browser's speechSynthesis would receive. */
  browser: string;
}

let depth = 0;
let spoken: SandboxSpeech[] = [];

export const audioSandboxed = (): boolean => depth > 0;

export function recordSandboxSpeech(s: SandboxSpeech): void {
  spoken.push(s);
}

/** Everything spoken inside the sandbox since the last drain. */
export function drainSandboxSpeech(): SandboxSpeech[] {
  const out = spoken;
  spoken = [];
  return out;
}

/** Run `fn` with all device audio replaced by recordings. Nestable. */
export async function withAudioSandbox<T>(fn: () => Promise<T> | T): Promise<T> {
  depth += 1;
  try {
    return await fn();
  } finally {
    depth -= 1;
    if (depth === 0) spoken = [];
  }
}
