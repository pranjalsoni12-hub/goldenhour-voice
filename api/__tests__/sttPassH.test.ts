import { describe, expect, it, vi } from 'vitest';
import { GROQ_HI_PROMPT, GROQ_STT_MODEL, GROQ_STT_URL, handleStt, SARVAM_STT_FALLBACK_MODEL, SARVAM_STT_URL, SIMULATE_SARVAM_DOWN } from '../stt';
import { sttDropReason } from '../../src/ai/sttFilter';

/**
 * Pass H - STT 4-tier failover and the language allowlist. Sarvam v4 -> v3 -> Groq Whisper (same
 * audio, server-side) -> the browser recogniser (client). A Marathi / Telugu detection, or a
 * 1-word low-confidence murmur, is { text: '', ignored: true } - never a reply.
 */
const okJson = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
const status = (n: number) => new Response('{}', { status: n });
const wavB64 = btoa('RIFF....WAVEfmt ');
const both = { SARVAM_API_KEY: 'sk-test', GROQ_API_KEY: 'g' };
const urls = (f: ReturnType<typeof vi.fn>) => f.mock.calls.map((c) => (c as unknown as [string])[0]);
const form = (f: ReturnType<typeof vi.fn>, i: number) => (f.mock.calls[i] as unknown as [string, RequestInit])[1].body as FormData;

describe('cross-vendor STT failover to Groq Whisper', () => {
  it('a Sarvam 429 goes straight to Groq Whisper with the same audio (no v3 retry)', async () => {
    const f = vi.fn().mockResolvedValueOnce(status(429)).mockResolvedValueOnce(okJson({ text: 'साँस नहीं आ रही' }));
    const r = await handleStt({ audio: wavB64, role: 'bystander' }, both, f);
    expect(r).toMatchObject({ status: 200, body: { text: 'साँस नहीं आ रही', model: GROQ_STT_MODEL, language: 'hi-IN' } });
    expect(urls(f)).toEqual([SARVAM_STT_URL, GROQ_STT_URL]);
    expect(form(f, 1).get('language')).toBe('hi');
    expect(form(f, 1).get('prompt')).toBe(GROQ_HI_PROMPT);
  });

  it('a Sarvam 5xx tries saaras:v3, then Groq Whisper; EMT audio is transcribed in English, no Hindi prompt', async () => {
    const f = vi.fn().mockResolvedValueOnce(status(503)).mockResolvedValueOnce(status(500)).mockResolvedValueOnce(okJson({ text: 'SpO2 92' }));
    const r = await handleStt({ audio: wavB64, role: 'emt' }, both, f);
    expect(r).toMatchObject({ status: 200, body: { text: 'SpO2 92', model: GROQ_STT_MODEL } });
    expect(urls(f)).toEqual([SARVAM_STT_URL, SARVAM_STT_URL, GROQ_STT_URL]);
    expect(form(f, 1).get('model')).toBe(SARVAM_STT_FALLBACK_MODEL);
    expect(form(f, 2).get('language')).toBe('en');
    expect(form(f, 2).get('prompt')).toBeNull();
  });

  it('a Sarvam timeout fails over to Groq inside the budget', async () => {
    vi.useFakeTimers();
    const f = vi.fn((url: string, init: RequestInit) =>
      url === SARVAM_STT_URL
        ? new Promise<Response>((_, rej) => init.signal?.addEventListener('abort', () => rej(new Error('aborted'))))
        : Promise.resolve(okJson({ text: 'हाँ' })),
    );
    const p = handleStt({ audio: wavB64 }, both, f as never);
    await vi.advanceTimersByTimeAsync(2700);
    expect(await p).toMatchObject({ status: 200, body: { text: 'हाँ', model: GROQ_STT_MODEL } });
    vi.useRealTimers();
  });

  it('Demo "Force Sarvam STT/TTS Down" skips Sarvam entirely; without a Groq key the client falls back to the browser', async () => {
    const f = vi.fn().mockResolvedValueOnce(okJson({ text: 'confirm' }));
    const r = await handleStt({ audio: wavB64, role: 'er', simulate: SIMULATE_SARVAM_DOWN }, both, f);
    expect(r).toMatchObject({ status: 200, body: { text: 'confirm', model: GROQ_STT_MODEL } });
    expect(urls(f)).toEqual([GROQ_STT_URL]);
    const none = await handleStt({ audio: wavB64, simulate: SIMULATE_SARVAM_DOWN }, { SARVAM_API_KEY: 'sk-test' }, vi.fn());
    expect(none).toMatchObject({ status: 503, body: { text: null } });
  });

  it('happy path is one Sarvam call - no extra hop', async () => {
    const f = vi.fn().mockResolvedValueOnce(okJson({ transcript: 'हाँ', language_code: 'hi-IN', language_probability: 0.95 }));
    await handleStt({ audio: wavB64 }, both, f);
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe('language allowlist and low-confidence noise', () => {
  it('mr-IN / te-IN / ta-IN detections are ignored, hi-IN / en-IN / unknown pass', async () => {
    for (const [transcript, language_code] of [['तुम्ही काय करताय', 'mr-IN'], ['ఎంబులెన్స్', 'te-IN'], ['ஆம்புலன்ஸ்', 'ta-IN']]) {
      const f = vi.fn().mockResolvedValueOnce(okJson({ transcript, language_code, language_probability: 0.9 }));
      expect(await handleStt({ audio: wavB64 }, both, f)).toMatchObject({ status: 200, body: { text: '', ignored: true, reason: 'language', language: language_code } });
    }
    for (const language_code of ['hi-IN', 'en-IN', 'unknown']) expect(sttDropReason('patient is bleeding', language_code, 0.9)).toBeNull();
  });

  it('a critical Hindi cue mislabelled mr-IN is never lost', () => {
    expect(sttDropReason('साँस नहीं आ रही', 'mr-IN', 0.6)).toBeNull();
    expect(sttDropReason('खून बहुत बह रहा है', 'mr-IN', 0.6)).toBeNull();
  });

  it('short low-confidence noise is dropped unless it is a confirm / command', () => {
    expect(sttDropReason('the', 'en-IN', 0.3)).toBe('low_confidence');
    expect(sttDropReason('and so', 'en-IN', 0.42)).toBe('low_confidence');
    for (const keep of ['हाँ', 'जी', 'yes', 'no', 'ok', 'CPR', 'confirm', 'नहीं'])
      expect(sttDropReason(keep, 'hi-IN', 0.2), keep).toBeNull();
    expect(sttDropReason('patient ko khoon aa raha hai', 'hi-IN', 0.3)).toBeNull();
  });
});
