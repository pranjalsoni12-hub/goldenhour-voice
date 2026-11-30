import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET, handleTts, MAX_TTS_CHARS, SARVAM_TIMEOUT_MS, SARVAM_URL } from '../tts';

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const sarvamOk = (audio = 'UklGRsarvam') => ok({ request_id: 'r1', audios: [audio] });
type Call = [string, RequestInit];
const sent = (f: ReturnType<typeof vi.fn>, i: number) => f.mock.calls[i] as unknown as Call;
const sentBody = (f: ReturnType<typeof vi.fn>, i: number) => JSON.parse(sent(f, i)[1].body as string);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('api/tts (Sarvam Bulbul V4 Flash only)', () => {
  it('Sarvam succeeds with the documented request', async () => {
    const f = vi.fn(async () => sarvamOk());
    const r = await handleTts({ text: 'घबराइए मत।' }, { SARVAM_API_KEY: 's' }, f);
    expect(r).toEqual({ status: 200, body: { audio: 'UklGRsarvam', mimeType: 'audio/wav', provider: 'sarvam' } });
    expect(sent(f, 0)[0]).toBe(SARVAM_URL);
    expect(SARVAM_URL).toBe('https://api.sarvam.ai/text-to-speech');
    expect(sent(f, 0)[1].headers).toEqual({ 'Content-Type': 'application/json', 'api-subscription-key': 's' });
    expect(sentBody(f, 0)).toEqual({
      text: 'घबराइए मत।',
      language_code: 'hi-IN',
      model: 'bulbul:v4-flash',
      speaker: 'simran_en_customer',
      pace: 1.1,
      enable_preprocessing: true,
    });
  });

  it('sends language_code en-IN for English and caps text at 400 chars', async () => {
    const f = vi.fn(async () => sarvamOk());
    await handleTts({ text: 'SpO2 90, confirm?', lang: 'en-IN' }, { SARVAM_API_KEY: 's' }, f);
    expect(sentBody(f, 0).language_code).toBe('en-IN');
    await handleTts({ text: 'a'.repeat(1000), lang: 'xx' }, { SARVAM_API_KEY: 's' }, f);
    expect(sentBody(f, 1).text).toHaveLength(MAX_TTS_CHARS);
    expect(sentBody(f, 1).language_code).toBe('hi-IN');
  });

  it('returns 503 when Sarvam fails (500 / 429 / empty / throws) - no slow Gemini fallback', async () => {
    for (const failure of [
      () => Promise.resolve(new Response('{}', { status: 500 })),
      () => Promise.resolve(new Response('{"error":"rate"}', { status: 429 })),
      () => Promise.resolve(ok({ audios: [] })),
      () => Promise.reject(new Error('network')),
    ]) {
      const f = vi.fn().mockImplementationOnce(failure);
      expect(await handleTts({ text: 'Namaste' }, { SARVAM_API_KEY: 's' }, f)).toEqual({ status: 503, body: { audio: null } });
      expect(f).toHaveBeenCalledTimes(1);
    }
  });

  it('aborts Sarvam after the 2 s hard timeout', async () => {
    vi.useFakeTimers();
    const f = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_res, rej) => init.signal?.addEventListener('abort', () => rej(new Error('aborted')))),
    );
    const pending = handleTts({ text: 'Namaste' }, { SARVAM_API_KEY: 's' }, f);
    await vi.advanceTimersByTimeAsync(SARVAM_TIMEOUT_MS);
    expect(SARVAM_TIMEOUT_MS).toBe(2000);
    expect(await pending).toEqual({ status: 503, body: { audio: null } });
  });

  it('returns 503 with no key and 400 for empty text', async () => {
    const none = vi.fn();
    expect(await handleTts({ text: 'Namaste' }, {}, none)).toEqual({ status: 503, body: { audio: null } });
    expect(none).not.toHaveBeenCalled();
    expect((await handleTts({ text: '   ' }, { SARVAM_API_KEY: 's' }, vi.fn())).status).toBe(400);
    expect((await handleTts(null, { SARVAM_API_KEY: 's' }, vi.fn())).status).toBe(400);
  });

  it('GET is enabled only by SARVAM_API_KEY (a Gemini key alone keeps it off)', async () => {
    vi.stubEnv('SARVAM_API_KEY', '');
    vi.stubEnv('GEMINI_API_KEY', 'k');
    expect(await GET().json()).toEqual({ enabled: false });
    vi.stubEnv('SARVAM_API_KEY', 's');
    expect(await GET().json()).toEqual({ enabled: true });
  });
});
