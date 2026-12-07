import { speechRecognitionSupported } from '../voice/recognition';

export interface MicState {
  supported: boolean;
  on: boolean;
  listening: boolean;
  error: string | null;
  lastHeard: string | null;
  /** Inline helper shown when speech didn't parse (EMT panel). */
  hint: string | null;
  /** Hands-free dashboards: paused by a voice "stop" / a tap; tap the pill to resume. */
  paused?: boolean;
}

export const initialMicState = (): MicState => ({
  supported: speechRecognitionSupported(),
  on: false,
  listening: false,
  error: null,
  lastHeard: null,
  hint: null,
});

/** confidence in (0, LOW_CONFIDENCE) => noise fallback. confidence === 0 is "unknown" (Chrome quirk). */
export const LOW_CONFIDENCE = 0.6;

export const isLowConfidence = (confidence: number) => confidence > 0 && confidence < LOW_CONFIDENCE;
