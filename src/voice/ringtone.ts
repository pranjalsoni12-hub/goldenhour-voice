import { isAudioMuted } from './mute';
/**
 * Synthesised phone ringtone for the in-app incoming-call simulation (no audio file):
 * two-tone 440 + 480 Hz bursts, "ring-ring ... ring-ring". Only ever played on the
 * EMT / ER screens - never over the bystander's coaching voice.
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
  ring();
  timer = setInterval(ring, 3000);
}

export function stopRingtone(): void {
  if (timer !== undefined) clearInterval(timer);
  timer = undefined;
}
