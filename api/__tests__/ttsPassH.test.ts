import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleTts, resetSarvamFallback, SARVAM_V3_MODEL, SARVAM_V3_SPEAKERS, ttsLangFor } from '../tts';

/**
 * Pass H - TTS tiers: bulbul:v4-flash -> bulbul:v3 (with a VALID v3 speaker, never a v4 persona id
 * such as "simran_hi_recovery", which v3 rejects with HTTP 400) -> device speech in the browser.
 * The voice language is pinned by role, never taken from what speech-to-text detected.
 */
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const sentBody = (f: ReturnType<typeof vi.fn>, i: number) => JSON.parse((f.mock.calls[i] as unknown as [string, RequestInit])[1].body as string);
const env = { SARVAM_API_KEY: 'sk-test' };

afterEach(() => resetSarvamFallback());

describe('bulbul:v4-flash -> bulbul:v3 speaker remap', () => {
  it.each([
    ['bystander', 'simran_hi_recovery'],
    ['emt', 'ritu_en_medical'],
  ] as const)('%s: a v4 500 retries v3 with a plain v3 speaker (never %s)', async (role, persona) => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response('{}', { status: 500 }))
      .mockResolvedValueOnce(ok({ audios: ['UklGRv3'] }));
    const r = await handleTts({ text: role === 'emt' ? 'Saved.' : 'हाँ।', role }, { ...env, SARVAM_SPEAKER_BYSTANDER: 'simran_hi_recovery', SARVAM_SPEAKER_EMT: 'ritu_en_medical' }, f);
    expect(r.status).toBe(200);
    expect(sentBody(f, 0).speaker).toBe(persona);
    const v3 = sentBody(f, 1);
    expect(v3.model).toBe(SARVAM_V3_MODEL);
    expect(v3.speaker).toBe(SARVAM_V3_SPEAKERS[role]);
    expect(v3.speaker).not.toContain('_');
  });

  it('even a v4 persona configured as the v3 fallback voice is replaced by a valid v3 name', async () => {
    const f = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 503 })).mockResolvedValueOnce(ok({ audios: ['UklGRv3'] }));
    await handleTts({ text: 'हाँ।', role: 'bystander' }, { ...env, SARVAM_FALLBACK_SPEAKER: 'simran_hi_recovery' }, f);
    expect(sentBody(f, 1).speaker).toBe(SARVAM_V3_SPEAKERS.bystander);
  });
});

describe('voice language pinned by role', () => {
  it('bystander is always hi-IN; EMT / ER / Hub always en-IN - whatever the request says', async () => {
    const f = vi.fn(async () => ok({ audios: ['UklGR'] }));
    await handleTts({ text: 'Breathing check', role: 'bystander', lang: 'en-IN' }, env, f);
    await handleTts({ text: 'Saved. SpO2 92.', role: 'emt', lang: 'hi-IN' }, env, f);
    expect(sentBody(f, 0).language_code).toBe('hi-IN');
    expect(sentBody(f, 1).language_code).toBe('en-IN');
  });

  it('a Devanagari clinical line (the Hindi dispatch alert) is read by a hi-IN voice', () => {
    expect(ttsLangFor('emt', 'एम्बुलेंस रवाना')).toBe('hi-IN');
    expect(ttsLangFor('emt', 'Report sent.')).toBe('en-IN');
  });

  it('Demo "Force Sarvam STT/TTS Down": 503 at once, no Sarvam call (the browser speaks)', async () => {
    const f = vi.fn();
    expect(await handleTts({ text: 'हाँ।', simulate: 'sarvam_down' }, env, f)).toMatchObject({ status: 503, body: { reason: 'sarvam_down_simulated' } });
    expect(f).not.toHaveBeenCalled();
  });
});
