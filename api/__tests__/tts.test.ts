import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET, handleTts, MAX_TTS_CHARS, resetSarvamFallback, sarvamFallbackActive, SARVAM_TIMEOUT_MS, SARVAM_URL } from '../tts';

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const sarvamOk = (audio = 'UklGRsarvam') => ok({ request_id: 'r1', audios: [audio] });
type Call = [string, RequestInit];
const sent = (f: ReturnType<typeof vi.fn>, i: number) => f.mock.calls[i] as unknown as Call;
const sentBody = (f: ReturnType<typeof vi.fn>, i: number) => JSON.parse(sent(f, i)[1].body as string);

afterEach(() => {
  resetSarvamFallback();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('api/tts (Sarvam Bulbul)', () => {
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
      model: 'bulbul:v3',
      speaker: 'priya', // verified v3 speaker: warm Hindi
      pace: 0.96, // bystander: calm and warm, no slowed-down warble
      speech_sample_rate: 24000,
      temperature: 0.35,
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
    for (const [failure, reason] of [
      [() => Promise.resolve(new Response('{}', { status: 500 })), 'sarvam_http_500'],
      [() => Promise.resolve(new Response('{"error":"rate"}', { status: 429 })), 'sarvam_http_429'],
      [() => Promise.resolve(ok({ audios: [] })), 'sarvam_empty'],
      [() => Promise.reject(new Error('network')), 'sarvam_network'],
    ] as const) {
      const f = vi.fn().mockImplementationOnce(failure);
      expect(await handleTts({ text: 'Namaste' }, { SARVAM_API_KEY: 's' }, f)).toEqual({ status: 503, body: { audio: null, reason } });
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
    expect(await pending).toEqual({ status: 503, body: { audio: null, reason: 'sarvam_timeout' } });
  });

  it('returns 503 with no key and 400 for empty text', async () => {
    const none = vi.fn();
    expect(await handleTts({ text: 'Namaste' }, {}, none)).toEqual({ status: 503, body: { audio: null, reason: 'no_key' } });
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

describe('api/tts voice per role + sticky v3 fallback', () => {
  it('EMT / ER default to the clear en-IN v3 speaker "ishita" at pace 1.0', async () => {
    const f = vi.fn(async () => sarvamOk());
    await handleTts({ text: 'SpO2 90', lang: 'en-IN', role: 'emt' }, { SARVAM_API_KEY: 's' }, f);
    expect(sentBody(f, 0)).toEqual({
      text: 'SpO2 90',
      language_code: 'en-IN',
      model: 'bulbul:v3',
      speaker: 'ishita',
      pace: 1,
      speech_sample_rate: 24000,
      temperature: 0.35,
      enable_preprocessing: true,
    });
  });

  it('v4-flash persona ids from env switch the model to bulbul:v4-flash (matching pair)', async () => {
    const f = vi.fn(async () => sarvamOk());
    const env = { SARVAM_API_KEY: 's', SARVAM_SPEAKER_BYSTANDER: 'roopa_hi_companion', SARVAM_SPEAKER_EMT: 'aparna_en_edtech' };
    await handleTts({ text: 'SpO2 90', lang: 'en-IN', role: 'emt' }, env, f);
    expect(sentBody(f, 0)).toMatchObject({ language_code: 'en-IN', speaker: 'aparna_en_edtech', pace: 1, model: 'bulbul:v4-flash' });
    await handleTts({ text: 'घबराइए मत।', role: 'bystander' }, env, f);
    expect(sentBody(f, 1)).toMatchObject({ language_code: 'hi-IN', speaker: 'roopa_hi_companion', pace: 0.96, model: 'bulbul:v4-flash' });
    // A plain v3 name stays on v3; SARVAM_MODEL forces v4 with its persona defaults.
    await handleTts({ text: 'x' }, { SARVAM_API_KEY: 's', SARVAM_SPEAKER_BYSTANDER: 'neha' }, f);
    expect(sentBody(f, 2)).toMatchObject({ model: 'bulbul:v3', speaker: 'neha' });
    await handleTts({ text: 'x', role: 'emt' }, { SARVAM_API_KEY: 's', SARVAM_MODEL: 'bulbul:v4-flash' }, f);
    expect(sentBody(f, 3)).toMatchObject({ model: 'bulbul:v4-flash', speaker: 'aparna_en_edtech' });
  });

  it('a 400 from v4 switches to bulbul:v3 (priya / ishita) once and stays there (no 400 round-trip per turn)', async () => {
    const env = { SARVAM_API_KEY: 's', SARVAM_SPEAKER_BYSTANDER: 'unknown_hi_voice' };
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response('{"error":"speaker"}', { status: 400 }))
      .mockImplementation(async () => sarvamOk('v3audio'));
    const r = await handleTts({ text: 'नमस्ते' }, env, f);
    expect(r.status).toBe(200);
    expect(sentBody(f, 0).model).toBe('bulbul:v4-flash');
    expect(sentBody(f, 1)).toMatchObject({ model: 'bulbul:v3', speaker: 'priya', pace: 0.96, speech_sample_rate: 24000, temperature: 0.35 });
    expect(sarvamFallbackActive()).toBe(true);
    await handleTts({ text: 'SpO2 80', lang: 'en-IN', role: 'emt' }, env, f);
    expect(sentBody(f, 2)).toMatchObject({ model: 'bulbul:v3', speaker: 'ishita' });
    await handleTts({ text: 'अगला' }, env, f);
    expect(f).toHaveBeenCalledTimes(4); // straight to v3, no second 400
    expect(sentBody(f, 3).model).toBe('bulbul:v3');
  });

  it('fallback model and speaker are configurable; non-400 failures never trigger it', async () => {
    const f = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 500 }));
    expect((await handleTts({ text: 'x' }, { SARVAM_API_KEY: 's' }, f)).status).toBe(503);
    expect(sarvamFallbackActive()).toBe(false);
    const g = vi
      .fn()
      .mockResolvedValueOnce(new Response('{}', { status: 400 }))
      .mockImplementation(async () => sarvamOk());
    await handleTts({ text: 'x' }, { SARVAM_API_KEY: 's', SARVAM_FALLBACK_MODEL: 'bulbul:v2', SARVAM_FALLBACK_SPEAKER: 'vidya' }, g);
    expect(sentBody(g, 1)).toMatchObject({ model: 'bulbul:v2', speaker: 'vidya' });
  });
});

describe('api/tts Bundeli routing', () => {
  const el = { ELEVENLABS_API_KEY: 'x', ELEVENLABS_BUNDELKHANDI_VOICE_ID: 'voice123' };

  it('Bundeli + ElevenLabs configured -> ElevenLabs regional voice (mp3)', async () => {
    const f = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    const r = await handleTts({ text: 'घबराओ नइयाँ।', dialect: 'bun' }, { SARVAM_API_KEY: 's', ...el }, f);
    expect(r).toEqual({ status: 200, body: { audio: btoa('\u0001\u0002\u0003'), mimeType: 'audio/mpeg', provider: 'elevenlabs' } });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/v1/text-to-speech/voice123');
    expect((init.headers as Record<string, string>)['xi-api-key']).toBe('x');
    expect(JSON.parse(init.body as string).text).toBe('घबराओ नइयाँ।');
  });

  it('no ElevenLabs -> phonetic Devanagari through Sarvam at the bystander pace', async () => {
    const f = vi.fn(async () => sarvamOk());
    await handleTts({ text: 'घबराओ नइयाँ।', dialect: 'bun' }, { SARVAM_API_KEY: 's' }, f);
    expect(sentBody(f, 0)).toMatchObject({ text: 'घबराओ नइयाँ।', language_code: 'hi-IN', pace: 0.96, model: 'bulbul:v3', speaker: 'priya' });
  });

  it('EMT never gets a dialect voice; standard Hindi lines never go to ElevenLabs', async () => {
    const f = vi.fn(async () => sarvamOk());
    await handleTts({ text: 'SpO2 90', lang: 'en-IN', role: 'emt', dialect: 'bun' }, { SARVAM_API_KEY: 's', ...el }, f);
    await handleTts({ text: 'घबराइए मत।' }, { SARVAM_API_KEY: 's', ...el }, f);
    expect(f.mock.calls.every((c) => String((c as unknown as [string])[0]).includes('sarvam'))).toBe(true);
  });
});
