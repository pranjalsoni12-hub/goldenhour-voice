import { shouldBargeIn } from './bargeIn';
import type { SttAdapter, SttCallbacks } from './sttAdapter';
import { currentSpokenText, isSpeaking } from '../voice/tts';

/**
 * Wispr Flow streaming adapter (WebSocket `/api/v1/dash/client_ws`), plus the 16 kHz
 * mono 16-bit PCM WAV helpers it (and the Groq adapter) needs.
 *
 * Protocol, as integrated here: `auth` -> one or more `append` (base64 WAV packets) ->
 * `commit`; the server answers with the transcript. The access token is minted
 * server-side by /api/stt (the API key never reaches the browser). Enabled only when
 * WISPR_WS_URL, WISPR_API_KEY and WISPR_TOKEN_URL are set; message field names follow
 * the published client protocol but are untested against a live key - adjust the
 * three builders below if the live API differs.
 */
export const TARGET_RATE = 16_000;
/** ~1 s of audio per appended packet. */
export const PACKET_SAMPLES = TARGET_RATE;

/** Resample Float32 audio to 16 kHz mono and convert to clamped signed 16-bit PCM. */
export function floatTo16kPcm(samples: Float32Array, inputRate: number = TARGET_RATE): Int16Array {
  const ratio = inputRate / TARGET_RATE;
  const length = Math.max(0, Math.floor(samples.length / ratio));
  const out = new Int16Array(length);
  for (let i = 0; i < length; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, samples.length - 1);
    const v = samples[i0] + (samples[i1] - samples[i0]) * (pos - i0); // linear interpolation
    const c = Math.max(-1, Math.min(1, v));
    out[i] = c < 0 ? Math.round(c * 0x8000) : Math.round(c * 0x7fff);
  }
  return out;
}

/** RIFF/WAVE container: PCM, mono, 16-bit, 16 kHz by default. */
export function encodeWav(pcm: Int16Array, sampleRate: number = TARGET_RATE): Uint8Array {
  const dataBytes = pcm.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(buf);
  const ascii = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  v.setUint32(4, 36 + dataBytes, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  v.setUint32(16, 16, true); // fmt chunk size
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true); // byte rate
  v.setUint16(32, 2, true); // block align
  v.setUint16(34, 16, true); // bits per sample
  ascii(36, 'data');
  v.setUint32(40, dataBytes, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, pcm[i], true);
  return new Uint8Array(buf);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Split 16 kHz PCM into ~1 s WAV packets (base64) with their RMS volumes. */
export function toPackets(pcm: Int16Array): { packets: string[]; volumes: number[] } {
  const packets: string[] = [];
  const volumes: number[] = [];
  for (let start = 0; start < pcm.length; start += PACKET_SAMPLES) {
    const chunk = pcm.subarray(start, Math.min(pcm.length, start + PACKET_SAMPLES));
    let sum = 0;
    for (let i = 0; i < chunk.length; i++) sum += (chunk[i] / 0x8000) ** 2;
    volumes.push(chunk.length ? Number(Math.sqrt(sum / chunk.length).toFixed(4)) : 0);
    packets.push(bytesToBase64(encodeWav(chunk)));
  }
  return { packets, volumes };
}

// ---- protocol message builders (pure, unit-tested) ----

export const authMsg = (accessToken: string, lang: 'hi' | 'en' = 'hi') => ({ type: 'auth', access_token: accessToken, language: [lang] });

export const appendMsg = (position: number, packets: string[], volumes: number[]) => ({
  type: 'append',
  position,
  audio_packets: {
    packets,
    volumes,
    packet_duration: PACKET_SAMPLES / TARGET_RATE,
    audio_encoding: 'wav',
    byte_encoding: 'base64',
  },
});

export const commitMsg = (totalPackets: number) => ({ type: 'commit', total_packets: totalPackets });

/** Pull a transcript out of a server message (tolerant of `text` / `body.text`). */
export function transcriptFrom(raw: unknown): string | null {
  try {
    const m = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { text?: unknown; body?: { text?: unknown }; status?: unknown };
    const text = typeof m?.body?.text === 'string' ? m.body.text : typeof m?.text === 'string' ? m.text : null;
    return text && text.trim() ? text.trim() : null;
  } catch {
    return null;
  }
}

/** Echo guard shared by the server-side adapters: while the bot talks, only word-gated barge-in passes. */
export function gateServerResult(text: string, cb: SttCallbacks): boolean {
  if (!isSpeaking()) return true;
  return Boolean(cb.bargeIn && shouldBargeIn(text, currentSpokenText(), cb.bargeIn.vadSpeech()));
}

export class WisprWsAdapter implements SttAdapter {
  readonly kind = 'wispr_ws' as const;
  private ws: WebSocket | null = null;
  private on = false;
  private position = 0;

  constructor(
    private url: string,
    private token: string,
    private cb: SttCallbacks,
  ) {}

  get isOn() {
    return this.on;
  }

  start(): void {
    if (this.on) return;
    this.on = true;
    this.position = 0;
    try {
      const ws = new WebSocket(this.url);
      ws.onopen = () => ws.send(JSON.stringify(authMsg(this.token)));
      ws.onmessage = (e) => {
        const text = transcriptFrom(e.data);
        if (text && gateServerResult(text, this.cb)) this.cb.onResult(text, 0);
      };
      ws.onerror = () => this.cb.onError?.('Wispr voice connection failed - using the browser recogniser.');
      ws.onclose = () => {
        if (this.on) this.cb.onStopped?.();
        this.on = false;
      };
      this.ws = ws;
      this.cb.onListeningChange?.(true);
    } catch {
      this.on = false;
      this.cb.onError?.('Wispr voice connection failed - using the browser recogniser.');
    }
  }

  /** One VAD speech segment (16 kHz Float32) -> append packets -> commit. */
  pushSegment(audio: Float32Array): void {
    const ws = this.ws;
    if (!this.on || !ws || ws.readyState !== WebSocket.OPEN) return;
    const { packets, volumes } = toPackets(floatTo16kPcm(audio, TARGET_RATE));
    ws.send(JSON.stringify(appendMsg(this.position, packets, volumes)));
    this.position += packets.length;
    ws.send(JSON.stringify(commitMsg(this.position)));
  }

  stop(): void {
    this.on = false;
    this.cb.onListeningChange?.(false);
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.ws = null;
  }

  destroy(): void {
    this.stop();
  }
}
