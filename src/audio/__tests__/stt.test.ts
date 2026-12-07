import { describe, expect, it, vi } from 'vitest';
import { BystanderEngine } from '../../engine/bystanderEngine';
import { StoreCore } from '../../state/storeCore';
import { chooseAdapter, GroqSttAdapter } from '../sttAdapter';
import { appendMsg, authMsg, commitMsg, encodeWav, floatTo16kPcm, PACKET_SAMPLES, toPackets, transcriptFrom } from '../wisprWsAdapter';

const ascii = (b: Uint8Array, from: number, len: number) => String.fromCharCode(...b.subarray(from, from + len));

describe('16 kHz mono 16-bit PCM WAV helper', () => {
  it('writes a valid RIFF/WAVE header', () => {
    const wav = encodeWav(new Int16Array([0, 1000, -1000]));
    const v = new DataView(wav.buffer);
    expect(ascii(wav, 0, 4)).toBe('RIFF');
    expect(ascii(wav, 8, 4)).toBe('WAVE');
    expect(ascii(wav, 12, 4)).toBe('fmt ');
    expect(v.getUint16(20, true)).toBe(1); // PCM
    expect(v.getUint16(22, true)).toBe(1); // mono
    expect(v.getUint32(24, true)).toBe(16_000);
    expect(v.getUint16(34, true)).toBe(16); // bits
    expect(ascii(wav, 36, 4)).toBe('data');
    expect(v.getUint32(40, true)).toBe(6);
    expect(wav.length).toBe(44 + 6);
    expect(v.getInt16(46, true)).toBe(1000);
  });

  it('resamples to 16 kHz and clamps to 16-bit', () => {
    expect(floatTo16kPcm(new Float32Array(48_000), 48_000)).toHaveLength(16_000);
    expect(Array.from(floatTo16kPcm(Float32Array.from([2, -2, 0.5]), 16_000))).toEqual([32767, -32768, 16384]);
  });

  it('splits audio into ~1 s base64 WAV packets with volumes', () => {
    const { packets, volumes } = toPackets(new Int16Array(PACKET_SAMPLES * 2 + 10));
    expect(packets).toHaveLength(3);
    expect(volumes).toEqual([0, 0, 0]);
    expect(atob(packets[0]).slice(0, 4)).toBe('RIFF');
  });
});

describe('Wispr Flow WebSocket protocol (auth -> append -> commit)', () => {
  it('builds the three messages', () => {
    expect(authMsg('tok')).toEqual({ type: 'auth', access_token: 'tok', language: ['hi'] });
    expect(appendMsg(0, ['UklGRg=='], [0.1])).toEqual({
      type: 'append',
      position: 0,
      audio_packets: { packets: ['UklGRg=='], volumes: [0.1], packet_duration: 1, audio_encoding: 'wav', byte_encoding: 'base64' },
    });
    expect(commitMsg(3)).toEqual({ type: 'commit', total_packets: 3 });
  });

  it('reads transcripts tolerantly', () => {
    expect(transcriptFrom('{"status":"text","body":{"text":" saans nahi "}}')).toBe('saans nahi');
    expect(transcriptFrom({ text: 'khoon' })).toBe('khoon');
    expect(transcriptFrom('not json')).toBeNull();
    expect(transcriptFrom('{"status":"auth"}')).toBeNull();
  });
});

describe('adapter selection', () => {
  it('defaults to the browser recogniser unless /api/stt says otherwise', () => {
    expect(chooseAdapter(null)).toEqual({ adapter: 'browser' });
    expect(chooseAdapter({ enabled: false })).toEqual({ adapter: 'browser' });
    expect(chooseAdapter({ enabled: true, adapter: 'groq' })).toEqual({ adapter: 'groq' });
    expect(chooseAdapter({ enabled: true, adapter: 'wispr_ws', url: 'wss://x/api/v1/dash/client_ws', token: 't' })).toEqual({
      adapter: 'wispr_ws',
      url: 'wss://x/api/v1/dash/client_ws',
      token: 't',
    });
    expect(chooseAdapter({ enabled: true, adapter: 'wispr_ws', url: 'ws://insecure', token: 't' })).toEqual({ adapter: 'browser' });
    expect(chooseAdapter({ enabled: true, adapter: 'wispr_ws' })).toEqual({ adapter: 'browser' });
  });

  it('the engine stays on the browser recogniser by default', () => {
    const engine = new BystanderEngine(new StoreCore(() => undefined));
    expect(engine.sttKind).toBe('browser');
  });
});

describe('Groq STT adapter', () => {
  it('posts one VAD segment as 16 kHz WAV and feeds the transcript to the engine', async () => {
    const results: string[] = [];
    const post = vi.fn(async () => ({ text: 'saans nahi chal rahi' }));
    const a = new GroqSttAdapter({ onResult: (t) => results.push(t) }, 'hi-IN', post);
    a.start();
    await a.pushSegment(new Float32Array(16_000));
    const [url, body] = post.mock.calls[0] as unknown as [string, { audio: string; lang: string }];
    expect(url).toBe('/api/stt');
    expect(body.lang).toBe('hi-IN');
    expect(atob(body.audio).slice(0, 4)).toBe('RIFF');
    expect(results).toEqual(['saans nahi chal rahi']);
  });

  it('is silent when stopped', async () => {
    const post = vi.fn(async () => ({ text: 'x' }));
    const a = new GroqSttAdapter({ onResult: () => undefined }, 'hi-IN', post);
    await a.pushSegment(new Float32Array(10));
    expect(post).not.toHaveBeenCalled();
  });
});
