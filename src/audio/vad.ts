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
  // A clipped "हाँ" is ~200-300 ms: keep it, and keep its first consonant (300 ms pre-pad).
  minSpeechMs: 200,
  preSpeechPadMs: 300,
} as const;

/**
 * While the assistant itself is playing (laptop speakers), a frame only counts as speech above
 * 0.9: echo-cancelled residue of our own voice must not open paid cloud STT segments.
 */
export const VAD_PLAYBACK_TUNING = { positiveSpeechThreshold: 0.9, negativeSpeechThreshold: 0.75 } as const;

export interface VadCallbacks {
  onSpeechStart?: () => void;
  /** 16 kHz mono Float32 samples of one speech segment. */
  onSpeechEnd?: (audio: Float32Array) => void;
  onMisfire?: () => void;
  /** Every processed frame: speech probability + frame length (ms) - drives barge-in. */
  onFrame?: (prob: number, ms: number) => void;
}

export interface VadHandle {
  destroy(): void;
  /** Raise the speech threshold while our own playback runs (VAD_PLAYBACK_TUNING). */
  setPlayback?(playing: boolean): void;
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
      onFrameProcessed: (probs, frame) => cb.onFrame?.(probs.isSpeech, (frame.length / 16000) * 1000),
    });
    if (vad.errored) {
      void vad.destroy();
      return null;
    }
    return {
      destroy: () => void vad.destroy().catch(() => undefined),
      setPlayback: (playing: boolean) => {
        try {
          vad.setOptions(
            playing
              ? VAD_PLAYBACK_TUNING
              : { positiveSpeechThreshold: VAD_TUNING.positiveSpeechThreshold, negativeSpeechThreshold: VAD_TUNING.negativeSpeechThreshold },
          );
        } catch {
          // older runtime without setOptions: the time-based gate still applies
        }
      },
    };
  } catch {
    return null;
  }
}
