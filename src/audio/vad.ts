/**
 * Layer 2 of the road-noise defence: Silero neural VAD (@ricky0123/vad-web), run on the
 * band-passed mic stream. Tuned for highways: a frame counts as speech only above 0.7,
 * and ~550 ms of silence ends a segment, so horns and passing trucks don't register as a
 * person talking. Assets (model, worklet, WASM runtime) are served locally from /vad/.
 * Any load failure returns null and the app keeps using plain speech recognition.
 */
export const VAD_ASSET_PATH = '/vad/';

export const VAD_TUNING = {
  model: 'v5',
  positiveSpeechThreshold: 0.7,
  negativeSpeechThreshold: 0.55,
  redemptionMs: 550,
  minSpeechMs: 250,
  preSpeechPadMs: 150,
} as const;

export interface VadCallbacks {
  onSpeechStart?: () => void;
  /** 16 kHz mono Float32 samples of one speech segment. */
  onSpeechEnd?: (audio: Float32Array) => void;
  onMisfire?: () => void;
}

export interface VadHandle {
  destroy(): void;
}

export async function loadVad(stream: MediaStream, audioContext: AudioContext, cb: VadCallbacks): Promise<VadHandle | null> {
  try {
    const { MicVAD } = await import('@ricky0123/vad-web');
    const vad = await MicVAD.new({
      ...VAD_TUNING,
      baseAssetPath: VAD_ASSET_PATH,
      onnxWASMBasePath: VAD_ASSET_PATH,
      audioContext,
      getStream: async () => stream,
      pauseStream: async () => undefined,
      resumeStream: async (s) => s,
      startOnLoad: true,
      ortConfig: (ort) => {
        ort.env.wasm.numThreads = 1; // no cross-origin isolation needed
      },
      onSpeechStart: () => cb.onSpeechStart?.(),
      onSpeechEnd: (audio) => cb.onSpeechEnd?.(audio),
      onVADMisfire: () => cb.onMisfire?.(),
    });
    if (vad.errored) {
      void vad.destroy();
      return null;
    }
    return { destroy: () => void vad.destroy().catch(() => undefined) };
  } catch {
    return null;
  }
}
