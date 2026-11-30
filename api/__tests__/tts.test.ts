import { afterEach, describe, expect, it, vi } from 'vitest';
import { GEMINI_TTS_STYLE, GET, handleTts, MAX_TTS_CHARS, pcmToWav, SARVAM_URL } from '../tts';

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const sarvamOk = (audio = 'UklGRsarvam') => ok({ request_id: 'r1', audios: [audio] });
const geminiOk = (data = 'UklGRgemini', mimeType?: string) =>
  ok({ candidates: [{ content: { parts: [{ inlineData: { data, ...(mimeType ? { mimeType } : {}) } }] } }] });
const sentBody = (f: ReturnType<typeof vi.fn>, i: number) => JSON.parse((f.mock.calls[i] as [string, RequestInit])[1].body as string);
const sentInit = (f: ReturnType<typeof vi.fn>, i: number) => (f.mock.calls[i] as [string, RequestInit])[1];

afterEach(() => vi.unstubAllEnvs());

describe('api/tts', () => {
  it('Sarvam Bulbul V4 Flash succeeds first', async () => {
    const f = vi.fn(async () => sarvamOk());
    const r = await handleTts({ text: 'घबराइए मत।' }, { SARVAM_API_KEY: 's', GEMINI_API_KEY: 'k' }, f);
    expect(r).toEqual({ status: 200, body: { audio: 'UklGRsarvam', mimeType: 'audio/wav', provider: 'sarvam' } });
    expect(f).toHaveBeenCalledTimes(1);
    expect((f.mock.calls[0] as unknown[])[0]).toBe(SARVAM_URL);
    expect(SARVAM_URL).toBe('https://api.sarvam.ai/text-to-speech');
    expect(sentInit(f, 0).headers).toEqual({ 'Content-Type': 'application/json', 'api-subscription-key': 's' });
    expect(sentBody(f, 0)).toEqual({
      text: 'घबराइए मत।',
      target_language_code: 'hi-IN',
      model: 'bulbul:v4-flash',
      speaker: 'simran_en_customer',
      pace: 1.0,
      enable_preprocessing: true,
    });
  });

  it('sends target_language_code en-IN for English, and caps text at 400 chars', async () => {
    const f = vi.fn(async () => sarvamOk());
    await handleTts({ text: 'SpO2 90, confirm?', lang: 'en-IN' }, { SARVAM_API_KEY: 's' }, f);
    expect(sentBody(f, 0).target_language_code).toBe('en-IN');
    await handleTts({ text: 'a'.repeat(1000), lang: 'xx' }, { SARVAM_API_KEY: 's' }, f);
    expect(sentBody(f, 1).text).toHaveLength(MAX_TTS_CHARS);
    expect(sentBody(f, 1).target_language_code).toBe('hi-IN');
  });

  it('falls back to Gemini 3.8 Flash-Lite TTS when Sarvam fails (500 / 429 / empty / throws)', async () => {
    for (const failure of [
      () => Promise.resolve(new Response('{}', { status: 500 })),
      () => Promise.resolve(new Response('{"error":"rate"}', { status: 429 })),
      () => Promise.resolve(ok({ audios: [] })),
      () => Promise.reject(new Error('network')),
    ]) {
      const f = vi.fn().mockImplementationOnce(failure).mockResolvedValueOnce(geminiOk());
      const r = await handleTts({ text: 'Namaste' }, { SARVAM_API_KEY: 's', GEMINI_API_KEY: 'k' }, f);
      expect(r).toEqual({ status: 200, body: { audio: 'UklGRgemini', mimeType: 'audio/wav', provider: 'gemini' } });
      expect((f.mock.calls[1] as unknown[])[0]).toBe(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-lite-tts:generateContent',
      );
      expect(sentInit(f, 1).headers).toMatchObject({ 'x-goog-api-key': 'k' });
      expect(sentBody(f, 1)).toEqual({
        contents: [{ role: 'user', parts: [{ text: 'Namaste', speechMetadata: { style: GEMINI_TTS_STYLE } }] }],
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: 'Kore' } } },
      });
    }
  });

  it('uses Gemini alone with GEMINI_TTS_MODEL override and keeps its mimeType', async () => {
    const f = vi.fn(async () => geminiOk('UklGRx', 'audio/mpeg'));
    const r = await handleTts({ text: 'Namaste' }, { GEMINI_API_KEY: 'k', GEMINI_TTS_MODEL: 'gemini-tts-x' }, f);
    expect(f).toHaveBeenCalledTimes(1);
    expect((f.mock.calls[0] as unknown[])[0]).toContain('/models/gemini-tts-x:generateContent');
    expect(r.body).toEqual({ audio: 'UklGRx', mimeType: 'audio/mpeg', provider: 'gemini' });
  });

  it('wraps raw L16 PCM from Gemini in a WAV header', async () => {
    const pcm = btoa(String.fromCharCode(1, 0, 2, 0));
    const f = vi.fn(async () => geminiOk(pcm, 'audio/L16;codec=pcm;rate=24000'));
    const r = await handleTts({ text: 'Namaste' }, { GEMINI_API_KEY: 'k' }, f);
    expect(r.body).toMatchObject({ mimeType: 'audio/wav', provider: 'gemini' });
    const wav = atob((r.body as { audio: string }).audio);
    expect(wav.slice(0, 4)).toBe('RIFF');
    expect(wav.slice(8, 12)).toBe('WAVE');
    expect(wav.length).toBe(48);
    expect(atob(pcmToWav(pcm, 'audio/L16;rate=16000')).charCodeAt(24)).toBe(16000 & 0xff);
  });

  it('returns 503 { audio: null } with no keys or when every provider fails', async () => {
    const none = vi.fn();
    expect(await handleTts({ text: 'Namaste' }, {}, none)).toEqual({ status: 503, body: { audio: null } });
    expect(none).not.toHaveBeenCalled();
    const fail = vi.fn(async () => new Response('{}', { status: 429 }));
    expect(await handleTts({ text: 'Namaste' }, { SARVAM_API_KEY: 's', GEMINI_API_KEY: 'k' }, fail)).toEqual({ status: 503, body: { audio: null } });
    expect(fail).toHaveBeenCalledTimes(2);
  });

  it('rejects empty text with 400', async () => {
    expect((await handleTts({ text: '   ' }, { SARVAM_API_KEY: 's' }, vi.fn())).status).toBe(400);
    expect((await handleTts(null, { SARVAM_API_KEY: 's' }, vi.fn())).status).toBe(400);
  });

  it('GET reports enabled for either key, never which one', async () => {
    vi.stubEnv('SARVAM_API_KEY', '');
    vi.stubEnv('GEMINI_API_KEY', '');
    expect(await GET().json()).toEqual({ enabled: false });
    vi.stubEnv('SARVAM_API_KEY', 's');
    expect(await GET().json()).toEqual({ enabled: true });
    vi.stubEnv('SARVAM_API_KEY', '');
    vi.stubEnv('GEMINI_API_KEY', 'k');
    expect(await GET().json()).toEqual({ enabled: true });
  });
});
