/**
 * Demo ▾ → Simulate Fallback (off by default, cleared on Reset). The switches live in the shared
 * case state (so one flip reaches all four screens); this module mirrors the current value for
 * code that has no store handle (the STT adapter, the TTS client, the AI client).
 */
export interface DemoFallbacks {
  /** Sarvam STT + TTS skipped: STT fails over to Groq Whisper (or the browser), TTS to device speech. */
  sarvamDown: boolean;
  /** Cloud AI skipped: the zero-LLM path and the deterministic engines run every tab. */
  aiDown: boolean;
  /** No GPS: the spoken-landmark question and the approximate corridor. */
  noGps: boolean;
  /** No WhatsApp: voice-only 108 call; trauma cues reach the EMT / ER by voice. */
  basicPhone: boolean;
}

export const NO_FALLBACKS: DemoFallbacks = Object.freeze({ sarvamDown: false, aiDown: false, noGps: false, basicPhone: false });

let current: DemoFallbacks = NO_FALLBACKS;

export const demoFallbacks = (): DemoFallbacks => current;

export function mirrorDemoFallbacks(f: DemoFallbacks | null | undefined): void {
  current = f ?? NO_FALLBACKS;
}

/** Demo ▾ "Worst-Case Mode (All 4 Fallbacks)": on only when every switch is on. */
export const worstCase = (f: DemoFallbacks): boolean => f.sarvamDown && f.aiDown && f.noGps && f.basicPhone;
