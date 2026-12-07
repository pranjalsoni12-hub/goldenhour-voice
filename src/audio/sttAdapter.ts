import { probeOptional, postOptional } from '../companion/optionalApi';
import type { VoiceInputOptions } from '../voice/recognition';
import { bytesToBase64, encodeWav, floatTo16kPcm, gateServerResult, TARGET_RATE } from './wisprWsAdapter';

/**
 * Swappable speech-to-text. Engines talk to an SttAdapter only; which one runs is a
 * deployment setting (GET /api/stt), so switching recognisers is one env change:
 *   - browser  : Web Speech API (default; zero keys, Docker)
 *   - groq     : VAD speech segments -> 16 kHz WAV -> POST /api/stt -> Groq Whisper
 *                (STT_ADAPTER=groq + GROQ_API_KEY)
 *   - wispr_ws : VAD segments streamed to Wispr Flow's WebSocket
 *                (WISPR_WS_URL + WISPR_API_KEY + WISPR_TOKEN_URL)
 * Server-side adapters need the neural VAD for segments; without it the browser
 * recogniser is used.
 */
export type SttKind = 'browser' | 'groq' | 'wispr_ws';
export type SttCallbacks = Omit<VoiceInputOptions, 'lang'>;

export interface SttAdapter {
  readonly kind: SttKind;
  readonly isOn: boolean;
  start(): void;
  stop(): void;
  destroy(): void;
  /** Server-side adapters: one VAD speech segment (16 kHz mono Float32). */
  pushSegment?(audio: Float32Array): void;
}

export interface SttConfig {
  adapter: SttKind;
  url?: string;
  token?: string;
}

export const STT_ENDPOINT = '/api/stt';
export const BROWSER_STT: SttConfig = { adapter: 'browser' };

/** Validate the /api/stt probe body; anything unexpected means the browser recogniser. */
export function chooseAdapter(body: Record<string, unknown> | null): SttConfig {
  if (!body || body.enabled !== true) return BROWSER_STT;
  if (body.adapter === 'groq') return { adapter: 'groq' };
  if (body.adapter === 'wispr_ws' && typeof body.url === 'string' && /^wss:\/\//.test(body.url) && typeof body.token === 'string' && body.token) {
    return { adapter: 'wispr_ws', url: body.url, token: body.token };
  }
  return BROWSER_STT;
}

export async function fetchSttConfig(): Promise<SttConfig> {
  return chooseAdapter(await probeOptional(STT_ENDPOINT));
}

/** Groq Whisper via the optional /api/stt function: one POST per VAD speech segment. */
export class GroqSttAdapter implements SttAdapter {
  readonly kind = 'groq' as const;
  private on = false;
  private inflight = 0;

  constructor(
    private cb: SttCallbacks,
    private lang: 'hi-IN' | 'en-IN' = 'hi-IN',
    private post: typeof postOptional = postOptional,
  ) {}

  get isOn() {
    return this.on;
  }

  start(): void {
    this.on = true;
    this.cb.onListeningChange?.(true);
  }

  async pushSegment(audio: Float32Array): Promise<void> {
    if (!this.on || this.inflight > 2) return;
    this.inflight += 1;
    try {
      const wav = bytesToBase64(encodeWav(floatTo16kPcm(audio, TARGET_RATE)));
      const res = await this.post(STT_ENDPOINT, { audio: wav, lang: this.lang }, 8000);
      const text = typeof res?.text === 'string' ? res.text.trim() : '';
      if (!this.on) return;
      if (!text) this.cb.onSilence?.();
      else if (gateServerResult(text, this.cb)) this.cb.onResult(text, 0);
    } finally {
      this.inflight -= 1;
    }
  }

  stop(): void {
    this.on = false;
    this.cb.onListeningChange?.(false);
  }

  destroy(): void {
    this.stop();
  }
}
