import { speechRecognitionSupported } from '../voice/recognition';

export interface MicState {
  supported: boolean;
  on: boolean;
  listening: boolean;
  error: string | null;
  lastHeard: string | null;
  /** The last thing heard was dropped as background speech (shown muted, never answered). */
  ignored?: boolean;
  /** Inline helper shown when speech didn't parse (EMT panel). */
  hint: string | null;
  /** Hands-free dashboards: paused by a voice "stop" / a tap; tap the pill to resume. */
  paused?: boolean;
  /**
   * What happens to the last thing the user said: with the recogniser ("Transcribing…") or the
   * AI ("Thinking…"). Shown the moment the VAD closes the segment so nobody repeats "हाँ" 3 times.
   */
  stage?: 'transcribing' | 'thinking' | null;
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
