import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET, handleTts, MAX_TTS_CHARS, padWavTail, resetSarvamFallback, sarvamFallbackActive, sarvamVoice, SARVAM_TIMEOUT_MS, SARVAM_TOTAL_BUDGET_MS, SARVAM_URL, TAIL_PAD_MS, V4_REJECT_TTL_MS, withSentenceEnd } from '../tts';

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

/** A minimal 16-bit mono PCM WAV (base64) with `samples` samples at `rate` Hz. */
function wav(samples: number, rate = 22050): string {
  const data = samples * 2;
  const buf = new Uint8Array(44 + data);
  const v = new DataView(buf.buffer);
  const put = (at: number, s: string) => [...s].forEach((c, i) => (buf[at + i] = c.charCodeAt(0)));
  put(0, 'RIFF');
  v.setUint32(4, 36 + data, true);
  put(8, 'WAVE');
  put(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  put(36, 'data');
  v.setUint32(40, data, true);
  for (let i = 44; i < buf.length; i++) buf[i] = 7;
  let bin = '';
  buf.forEach((x) => (bin += String.fromCharCode(x)));
  return btoa(bin);
}
const bytesOf = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

describe('api/tts (Sarvam Bulbul v4-flash)', () => {
  it('sends the documented v4-flash request: persona voice, no pitch / loudness / temperature', async () => {
    const f = vi.fn(async () => sarvamOk());
    const r = await handleTts({ text: 'घबराइए मत।' }, { SARVAM_API_KEY: 's' }, f);
    expect(r).toEqual({ status: 200, body: { audio: 'UklGRsarvam', mimeType: 'audio/wav', provider: 'sarvam', model: 'bulbul:v4-flash', speaker: 'simran_hi_recovery' } });
    expect(sent(f, 0)[0]).toBe(SARVAM_URL);
    expect(SARVAM_URL).toBe('https://api.sarvam.ai/text-to-speech');
    expect(sent(f, 0)[1].headers).toEqual({ 'Content-Type': 'application/json', 'api-subscription-key': 's' });
    expect(sentBody(f, 0)).toEqual({
      text: 'घबराइए मत।',
      language_code: 'hi-IN',
      model: 'bulbul:v4-flash',
      speaker: 'simran_hi_recovery', // v4 persona from Sarvam's female column
      pace: 0.96, // bystander: calm and warm
      speech_sample_rate: 22050,
      enable_preprocessing: true,
    });
    for (const k of ['pitch', 'loudness', 'temperature']) expect(sentBody(f, 0)).not.toHaveProperty(k);
  });

  it('EMT / ER: the clear Indian-English persona at pace 1.0', async () => {
    const f = vi.fn(async () => sarvamOk());
    await handleTts({ text: 'SpO2 90', lang: 'en-IN', role: 'emt' }, { SARVAM_API_KEY: 's' }, f);
    expect(sentBody(f, 0)).toEqual({ text: 'SpO2 90.', language_code: 'en-IN', model: 'bulbul:v4-flash', speaker: 'ritu_en_medical', pace: 0.95, speech_sample_rate: 22050, enable_preprocessing: true });
  });

  it('every line ends with a full stop / danda; caps text at 400 chars', async () => {
    expect(withSentenceEnd('मरीज़ होश में है')).toBe('मरीज़ होश में है।');
    expect(withSentenceEnd('Prep the collar')).toBe('Prep the collar.');
    expect(withSentenceEnd('क्या वो साँस ले रहे हैं?')).toBe('क्या वो साँस ले रहे हैं?');
    const f = vi.fn(async () => sarvamOk());
    await handleTts({ text: 'a'.repeat(1000), lang: 'xx' }, { SARVAM_API_KEY: 's' }, f);
    expect(sentBody(f, 0).text).toHaveLength(MAX_TTS_CHARS + 1);
    expect(sentBody(f, 0).language_code).toBe('hi-IN');
  });

  it('pads 180 ms of silence onto the WAV (the final "है" is never clipped)', async () => {
    const clip = wav(1000);
    const padded = padWavTail(clip);
    const b = bytesOf(padded);
    const extra = Math.round((22050 * TAIL_PAD_MS) / 1000) * 2;
    expect(b.length).toBe(44 + 2000 + extra);
    const v = new DataView(b.buffer);
    expect(v.getUint32(4, true)).toBe(b.length - 8);
    expect(v.getUint32(40, true)).toBe(2000 + extra);
    expect(b[44 + 1999]).toBe(7);
    expect(b[b.length - 1]).toBe(0);
    expect(padWavTail('not-a-wav')).toBe('not-a-wav');
    expect(padWavTail(btoa('RIFF....nope'))).toBe(btoa('RIFF....nope'));
    const f = vi.fn(async () => sarvamOk(clip));
    const r = await handleTts({ text: 'है।' }, { SARVAM_API_KEY: 's' }, f);
    expect(bytesOf((r.body as { audio: string }).audio).length).toBe(b.length);
  });

  it('a v4 failure retries ONCE on bulbul:v3 (priya / ishita) in the same request', async () => {
    for (const failure of [() => Promise.resolve(new Response('{}', { status: 500 })), () => Promise.resolve(ok({ audios: [] })), () => Promise.reject(new Error('net'))]) {
      const f = vi.fn().mockImplementationOnce(failure).mockImplementation(async () => sarvamOk('v3audio'));
      const r = await handleTts({ text: 'नमस्ते' }, { SARVAM_API_KEY: 's' }, f);
      expect(r.status).toBe(200);
      expect((r.body as { model: string }).model).toBe('bulbul:v3');
      expect(sentBody(f, 0).model).toBe('bulbul:v4-flash');
      expect(sentBody(f, 1)).toMatchObject({ model: 'bulbul:v3', speaker: 'priya', pace: 0.96 });
      expect(f).toHaveBeenCalledTimes(2);
    }
    const g = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 502 })).mockImplementation(async () => sarvamOk());
    await handleTts({ text: 'SpO2 80', lang: 'en-IN', role: 'emt' }, { SARVAM_API_KEY: 's' }, g);
    expect(sentBody(g, 1)).toMatchObject({ model: 'bulbul:v3', speaker: 'ishita', pace: 0.95 });
  });

  it('auth / rate-limit failures are not retried (same account) and return the reason', async () => {
    for (const status of [401, 403, 429]) {
      const f = vi.fn().mockResolvedValueOnce(new Response('{}', { status }));
      expect(await handleTts({ text: 'Namaste' }, { SARVAM_API_KEY: 's' }, f)).toEqual({ status: 503, body: { audio: null, reason: `sarvam_http_${status}` } });
      expect(f).toHaveBeenCalledTimes(1);
    }
  });

  it('both voices failing -> 503 with the last reason', async () => {
    const f = vi.fn(async () => new Response('{}', { status: 500 }));
    expect(await handleTts({ text: 'Namaste' }, { SARVAM_API_KEY: 's' }, f)).toEqual({ status: 503, body: { audio: null, reason: 'sarvam_http_500' } });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('a slow v4 clip gets the whole 4.5 s (no early abort into a doomed v3 try); a real hang ends in 503', async () => {
    vi.useFakeTimers();
    const hang = (_url: string, init: RequestInit) => new Promise<Response>((_res, rej) => init.signal?.addEventListener('abort', () => rej(new Error('aborted'))));
    const f = vi.fn(hang);
    const pending = handleTts({ text: 'Namaste' }, { SARVAM_API_KEY: 's' }, f);
    await vi.advanceTimersByTimeAsync(SARVAM_TIMEOUT_MS - 1);
    expect(f).toHaveBeenCalledTimes(1); // still waiting on v4 at 4.49 s
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ status: 503, body: { audio: null, reason: 'sarvam_timeout' } });
    expect(f).toHaveBeenCalledTimes(1);
    expect(SARVAM_TIMEOUT_MS).toBe(4500);
    expect(SARVAM_TOTAL_BUDGET_MS).toBe(4500);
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

describe('api/tts voice overrides + temporary v4 skip', () => {
  it('env persona ids are used on v4; a bare v3 name is never sent to v4 (replaced by the v4 default)', async () => {
    const f = vi.fn(async () => sarvamOk());
    await handleTts({ text: 'x', role: 'emt', lang: 'en-IN' }, { SARVAM_API_KEY: 's', SARVAM_SPEAKER_EMT: 'neha_en_customer' }, f);
    expect(sentBody(f, 0)).toMatchObject({ model: 'bulbul:v4-flash', speaker: 'neha_en_customer' });
    await handleTts({ text: 'x' }, { SARVAM_API_KEY: 's', SARVAM_SPEAKER_BYSTANDER: 'shubh' }, f);
    expect(sentBody(f, 1)).toMatchObject({ model: 'bulbul:v4-flash', speaker: 'simran_hi_recovery' });
    // SARVAM_MODEL=bulbul:v3 forces v3; a persona id is not valid there.
    await handleTts({ text: 'x' }, { SARVAM_API_KEY: 's', SARVAM_MODEL: 'bulbul:v3', SARVAM_SPEAKER_BYSTANDER: 'roopa_hi_companion' }, f);
    expect(sentBody(f, 2)).toMatchObject({ model: 'bulbul:v3', speaker: 'priya' });
    expect(sarvamVoice({}, 'bystander')).toEqual({ model: 'bulbul:v4-flash', speaker: 'simran_hi_recovery', pace: 0.96 });
    expect(sarvamVoice({}, 'emt', true)).toEqual({ model: 'bulbul:v3', speaker: 'ishita', pace: 0.95 });
  });

  it('forced v3 with the default v3 fallback: one attempt, no pointless retry', async () => {
    const f = vi.fn(async () => new Response('{}', { status: 500 }));
    await handleTts({ text: 'x' }, { SARVAM_API_KEY: 's', SARVAM_MODEL: 'bulbul:v3' }, f);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('a v4 400 (voice id rejected) goes straight to v3 for 5 minutes, then tries v4 again', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response('{"error":"speaker"}', { status: 400 }))
      .mockImplementation(async () => sarvamOk('v3audio'));
    expect((await handleTts({ text: 'नमस्ते' }, { SARVAM_API_KEY: 's' }, f)).status).toBe(200);
    expect(sarvamFallbackActive()).toBe(true);
    await handleTts({ text: 'अगला' }, { SARVAM_API_KEY: 's' }, f);
    expect(f).toHaveBeenCalledTimes(3); // straight to v3, no second 400
    expect(sentBody(f, 2).model).toBe('bulbul:v3');
    vi.setSystemTime(Date.now() + V4_REJECT_TTL_MS + 1);
    expect(sarvamFallbackActive()).toBe(false);
    await handleTts({ text: 'फिर से' }, { SARVAM_API_KEY: 's' }, f);
    expect(sentBody(f, 3).model).toBe('bulbul:v4-flash');
  });

  it('fallback model and speaker are configurable; non-400 failures never start the 5-minute skip', async () => {
    const f = vi.fn(async () => new Response('{}', { status: 500 }));
    await handleTts({ text: 'x' }, { SARVAM_API_KEY: 's' }, f);
    expect(sarvamFallbackActive()).toBe(false);
    const g = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 400 })).mockImplementation(async () => sarvamOk());
    await handleTts({ text: 'x' }, { SARVAM_API_KEY: 's', SARVAM_FALLBACK_MODEL: 'bulbul:v3', SARVAM_FALLBACK_SPEAKER: 'kavya' }, g);
    expect(sentBody(g, 1)).toMatchObject({ model: 'bulbul:v3', speaker: 'kavya' });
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
    expect(sentBody(f, 0)).toMatchObject({ text: 'घबराओ नइयाँ।', language_code: 'hi-IN', pace: 0.96, model: 'bulbul:v4-flash', speaker: 'simran_hi_recovery' });
  });

  it('EMT never gets a dialect voice; standard Hindi lines never go to ElevenLabs', async () => {
    const f = vi.fn(async () => sarvamOk());
    await handleTts({ text: 'SpO2 90', lang: 'en-IN', role: 'emt', dialect: 'bun' }, { SARVAM_API_KEY: 's', ...el }, f);
    await handleTts({ text: 'घबराइए मत।' }, { SARVAM_API_KEY: 's', ...el }, f);
    expect(f.mock.calls.every((c) => String((c as unknown as [string])[0]).includes('sarvam'))).toBe(true);
  });
});
