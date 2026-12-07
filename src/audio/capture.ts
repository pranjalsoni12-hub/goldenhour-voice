import { registerCaptureStopper } from '../voice/audioOwner';

/**
 * Layer 1 of the road-noise defence: browser DSP + a band-pass filter.
 *
 *   mic (noiseSuppression + echoCancellation + autoGainControl)
 *     -> high-pass 110 Hz  (engine rumble, wind buffeting)
 *     -> low-pass 3800 Hz  (brake squeal, hiss)
 *     -> analyser (noise-floor meter) + filtered MediaStream (VAD, server STT adapters)
 *
 * The browser's Web Speech recogniser opens the microphone itself, so this filtered
 * stream feeds the neural VAD, the high-noise meter and the Groq / Wispr adapters.
 */
export const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: { noiseSuppression: true, echoCancellation: true, autoGainControl: true, channelCount: 1 },
};

export const FILTER_CHAIN: ReadonlyArray<{ type: BiquadFilterType; hz: number }> = [
  { type: 'highpass', hz: 110 },
  { type: 'lowpass', hz: 3800 },
];

export interface Capture {
  /** Raw mic stream (DSP constraints applied by the browser). */
  stream: MediaStream;
  /** Band-passed stream for the VAD and server-side STT. */
  filtered: MediaStream;
  analyser: AnalyserNode;
  ctx: AudioContext;
  stop(): void;
}

export const captureSupported = () =>
  typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia) && typeof AudioContext !== 'undefined';

export async function startCapture(): Promise<Capture | null> {
  if (!captureSupported()) return null;
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
  } catch {
    return null; // permission denied / no mic: recognition still works on its own
  }
  try {
    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(stream);
    let node: AudioNode = source;
    for (const f of FILTER_CHAIN) {
      const biquad = ctx.createBiquadFilter();
      biquad.type = f.type;
      biquad.frequency.value = f.hz;
      biquad.Q.value = Math.SQRT1_2;
      node.connect(biquad);
      node = biquad;
    }
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    const dest = ctx.createMediaStreamDestination();
    node.connect(analyser);
    node.connect(dest);

    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      unregister();
      stream.getTracks().forEach((t) => t.stop());
      dest.stream.getTracks().forEach((t) => t.stop());
      void ctx.close().catch(() => undefined);
    };
    const unregister = registerCaptureStopper(stop);
    return { stream, filtered: dest.stream, analyser, ctx, stop };
  } catch {
    stream.getTracks().forEach((t) => t.stop());
    return null;
  }
}
