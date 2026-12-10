import { isAudioMuted } from './mute';
/**
 * Synthesised phone ringtone for the in-app incoming-call simulation (no audio file):
 * two-tone 440 + 480 Hz bursts, "ring-ring ... ring-ring" for the bystander's incoming 108
 * call-back. Browsers block audio before the first interaction: the ringing screen shows at once,
 * and the ring itself starts on the first tap / key press if autoplay was blocked.
 */
let ctx: AudioContext | null = null;
let timer: ReturnType<typeof setInterval> | undefined;

function burst(at: number, dur: number) {
  if (!ctx) return;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(0.18, at + 0.02);
  gain.gain.setValueAtTime(0.18, at + dur - 0.03);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  gain.connect(ctx.destination);
  for (const hz of [440, 480]) {
    const osc = ctx.createOscillator();
    osc.frequency.value = hz;
    osc.connect(gain);
    osc.start(at);
    osc.stop(at + dur);
  }
}

function ring() {
  if (!ctx || isAudioMuted()) return;
  const t = ctx.currentTime + 0.05;
  burst(t, 0.4);
  burst(t + 0.6, 0.4);
}

export function startRingtone(): void {
  if (typeof window === 'undefined' || timer !== undefined) return;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return;
  ctx ??= new Ctor();
  void ctx.resume().catch(() => undefined);
  if (ctx.state !== 'running') armUnlock();
  ring();
  timer = setInterval(ring, 3000);
}

let unlockArmed = false;
/** Autoplay blocked: resume on the first pointer / key press, then ring straight away. */
function armUnlock(): void {
  if (unlockArmed || typeof window === 'undefined') return;
  unlockArmed = true;
  const unlock = () => {
    unlockArmed = false;
    window.removeEventListener('pointerdown', unlock, true);
    window.removeEventListener('keydown', unlock, true);
    if (!ctx || timer === undefined) return;
    void ctx.resume().then(() => timer !== undefined && ring()).catch(() => undefined);
  };
  window.addEventListener('pointerdown', unlock, true);
  window.addEventListener('keydown', unlock, true);
}

export function stopRingtone(): void {
  if (timer !== undefined) clearInterval(timer);
  timer = undefined;
}
