import { describe, expect, it, vi } from 'vitest';
import { GROQ_STT_MODEL, GROQ_STT_URL, handleStt, sttConfig } from '../stt';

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
    expect(r).toEqual({ status: 200, body: { text: 'साँस नहीं चल रही' } });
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
