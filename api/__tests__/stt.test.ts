import { describe, expect, it, vi } from 'vitest';
import { GROQ_STT_MODEL, GROQ_STT_URL, handleStt, keytermsFor, MAX_KEYTERM_CHARS, MAX_KEYTERMS, MAX_SARVAM_AUDIO_B64, SARVAM_STT_MODEL, SARVAM_STT_URL, sarvamStt, sttConfig } from '../stt';

const okJson = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
const wavB64 = btoa('RIFF....WAVEfmt ');

describe('api/stt adapter selection', () => {
  it('no env -> browser recogniser', async () => {
    expect(await sttConfig({}, vi.fn())).toEqual({ enabled: false });
    expect(await sttConfig({ GROQ_API_KEY: 'g' }, vi.fn())).toEqual({ enabled: false }); // chat key alone never switches STT
  });

  it('STT_ADAPTER=groq + GROQ_API_KEY -> groq', async () => {
    expect(await sttConfig({ STT_ADAPTER: 'groq', GROQ_API_KEY: 'g' }, vi.fn())).toEqual({ enabled: true, adapter: 'groq' });
  });

  it('Wispr: mints a client token server-side; the API key is never returned', async () => {
    const f = vi.fn(async () => okJson({ access_token: 'short-lived' }));
    const env = { WISPR_WS_URL: 'wss://api.example/api/v1/dash/client_ws', WISPR_API_KEY: 'SECRET', WISPR_TOKEN_URL: 'https://api.example/token' };
    const cfg = await sttConfig(env, f);
    expect(cfg).toEqual({ enabled: true, adapter: 'wispr_ws', url: env.WISPR_WS_URL, token: 'short-lived' });
    expect(JSON.stringify(cfg)).not.toContain('SECRET');
    expect(((f.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>).authorization).toBe('Bearer SECRET');
  });

  it('Wispr without a token URL, or a failed mint, falls back', async () => {
    expect(await sttConfig({ WISPR_WS_URL: 'wss://x', WISPR_API_KEY: 'k' }, vi.fn())).toEqual({ enabled: false });
    const fail = vi.fn(async () => new Response('{}', { status: 401 }));
    expect(await sttConfig({ WISPR_WS_URL: 'wss://x', WISPR_API_KEY: 'k', WISPR_TOKEN_URL: 'https://t' }, fail)).toEqual({ enabled: false });
  });
});

describe('api/stt POST (Groq Whisper)', () => {
  const env = { STT_ADAPTER: 'groq', GROQ_API_KEY: 'g' };

  it('transcribes a WAV segment in Hindi', async () => {
    const f = vi.fn(async () => okJson({ text: ' साँस नहीं चल रही ' }));
    const r = await handleStt({ audio: wavB64 }, env, f);
    expect(r).toMatchObject({ status: 200, body: { text: 'साँस नहीं चल रही', model: GROQ_STT_MODEL } });
    expect((init0(f).body as FormData).get('prompt')).toBe('यह 108 सड़क दुर्घटना इमरजेंसी कॉल है।');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(GROQ_STT_URL);
    const form = init.body as FormData;
    expect(form.get('model')).toBe(GROQ_STT_MODEL);
    expect(form.get('language')).toBe('hi');
  });

  it('503 when not configured, 400 for bad audio', async () => {
    expect((await handleStt({ audio: wavB64 }, {}, vi.fn())).status).toBe(503);
    expect((await handleStt({ audio: '' }, env, vi.fn())).status).toBe(400);
    expect((await handleStt({ audio: '%%%' }, env, vi.fn())).status).toBe(400);
  });
});

const init0 = (f: ReturnType<typeof vi.fn>) => (f.mock.calls[0] as unknown as [string, RequestInit])[1];

describe('api/stt Sarvam (saaras:v4, codemix, auto language, keyterms)', () => {
  const env = { SARVAM_API_KEY: 'sk-test' };

  it('GET: Sarvam is the default cloud recogniser when its key is set; STT_ADAPTER=browser forces the browser', async () => {
    expect(await sttConfig(env, vi.fn())).toEqual({ enabled: true, adapter: 'sarvam', model: SARVAM_STT_MODEL });
    expect(await sttConfig({ ...env, STT_ADAPTER: 'browser' }, vi.fn())).toEqual({ enabled: false });
    expect(await sttConfig({ ...env, STT_ADAPTER: 'groq', GROQ_API_KEY: 'g' }, vi.fn())).toEqual({ enabled: true, adapter: 'groq' });
    expect(JSON.stringify(await sttConfig(env, vi.fn()))).not.toContain('sk-test');
  });

  it('POST: saaras:v4 + mode=codemix + language_code=unknown + role keyterms, key only in the header', async () => {
    const f = vi.fn(async () => okJson({ request_id: 'r', transcript: ' हाँ है ', language_code: 'hi-IN', language_probability: 0.9 }));
    const r = await sarvamStt({ audio: wavB64, role: 'er', keyterms: ['Dr. Nair'] }, env, f);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ text: 'हाँ है', language: 'hi-IN', model: 'saaras:v4' });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(SARVAM_STT_URL);
    expect((init.headers as Record<string, string>)['api-subscription-key']).toBe('sk-test');
    const form = init.body as FormData;
    expect(form.get('model')).toBe('saaras:v4');
    expect(form.get('mode')).toBe('codemix');
    expect(form.get('language_code')).toBe('unknown');
    const terms = JSON.parse(String(form.get('keyterms'))) as string[];
    expect(terms).toContain('Electronic City Trauma Centre');
    expect(terms).toContain('airway tray ready');
    expect(terms).toContain('Dr. Nair');
    expect(form.get('file')).toBeInstanceOf(Blob);
  });

  it('keyterms: role list + client extras, deduped, capped at 50 x 64 chars', () => {
    const many = Array.from({ length: 80 }, (_, i) => `term ${i} ${'x'.repeat(80)}`);
    const t = keytermsFor('hub', many);
    expect(t.length).toBeLessThanOrEqual(MAX_KEYTERMS);
    expect(t.every((k) => k.length <= MAX_KEYTERM_CHARS)).toBe(true);
    expect(t).toContain('Mannitol');
    expect(new Set(t.map((k) => k.toLowerCase())).size).toBe(t.length);
    expect(keytermsFor('emt', ['SpO2', 'spo2'])).toEqual(keytermsFor('emt', []));
  });

  it('v4 failure -> ONE retry on saaras:v3 (no keyterms); both failing -> 503 with both reasons', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response('{}', { status: 500 }))
      .mockResolvedValueOnce(okJson({ transcript: 'saans nahi aa rahi', language_code: 'hi-IN' }));
    const r = await sarvamStt({ audio: wavB64 }, env, f);
    expect(r).toMatchObject({ status: 200, body: { text: 'saans nahi aa rahi', model: 'saaras:v3' } });
    expect(((f.mock.calls[1] as unknown as [string, RequestInit])[1].body as FormData).get('keyterms')).toBeNull();
    const bad = vi.fn(async () => new Response('{}', { status: 503 }));
    expect(await sarvamStt({ audio: wavB64 }, env, bad)).toEqual({ status: 503, body: { text: null, reason: 'sarvam_stt_http_503,sarvam_stt_http_503' } });
  });

  it('401 / 429 are not retried; bad or oversized audio is a 400; handleStt routes to Sarvam', async () => {
    const auth = vi.fn(async () => new Response('{}', { status: 401 }));
    expect(await sarvamStt({ audio: wavB64 }, env, auth)).toEqual({ status: 503, body: { text: null, reason: 'sarvam_stt_http_401' } });
    expect(auth).toHaveBeenCalledTimes(1);
    expect((await sarvamStt({ audio: '' }, env, vi.fn())).status).toBe(400);
    expect((await sarvamStt({ audio: 'A'.repeat(MAX_SARVAM_AUDIO_B64 + 4) }, env, vi.fn())).status).toBe(400);
    const f = vi.fn(async () => okJson({ transcript: 'confirm' }));
    expect((await handleStt({ audio: wavB64, role: 'emt' }, env, f)).body).toMatchObject({ text: 'confirm' });
    expect((await handleStt({ audio: wavB64 }, {}, vi.fn())).body).toEqual({ text: null, reason: 'no_key' });
  });
});
