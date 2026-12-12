import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMT_PROMPT, ER_PROMPT, HUB_PROMPT, handleChat, SYSTEM_PROMPT, trimReply } from '../chat';
import { languageViolation } from '../../src/ai/languageGuard';
import { HttpAiClient, sanitizeReply } from '../../src/ai/chatClient';
import { mirrorDemoFallbacks, NO_FALLBACKS } from '../../src/demo/fallbackSwitches';

/**
 * Pass H - AI tiers and the hard output guard: zero-LLM fast path (the engines) -> Groq gpt-oss-20b
 * (temperature 0.15) -> Gemini (temperature 0.15, "4. 2 km" -> "4.2 km") -> deterministic engines.
 * A reply in the wrong language for the screen's pinned voice is never shown or spoken.
 */
const groqOk = (text: string) => new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });
const geminiOk = (text: string) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
const jsonRes = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const keys = { GROQ_API_KEY: 'g', GEMINI_API_KEY: 'k' };

afterEach(() => {
  mirrorDemoFallbacks(NO_FALLBACKS);
  vi.unstubAllGlobals();
});

describe('output language guard', () => {
  it('bystander: Marathi or mostly-English replies are rejected; Hindi with CPR / WhatsApp / 108 passes', () => {
    expect(languageViolation('काळजी करू नका, रुग्णवाहिका येत आहे।', 'bystander')).toBe('marathi');
    expect(languageViolation('तुम्ही त्यांच्या जवळ रहा।', 'bystander')).toBe('marathi');
    expect(languageViolation('Please keep pressing the wound firmly with a cloth.', 'bystander')).toBe('english');
    expect(languageViolation('सीपीआर जारी रखिए, 108 एम्बुलेंस 4 मिनट में पहुँचेगी।', 'bystander')).toBeNull();
    expect(languageViolation('WhatsApp पर CPR गाइड भेज दी है, ज़ोर से दबाते रहिए।', 'bystander')).toBeNull();
  });

  it('EMT / ER / Hub: more than 2 Devanagari characters is rejected; pure English passes', () => {
    for (const role of ['emt', 'er', 'hub'] as const) {
      expect(languageViolation('No breathing — start CPR, मैं ER को बता रही हूँ।', role)).toBe('devanagari');
      expect(languageViolation('SpO2 88 — start high-flow oxygen; ER is alerted.', role)).toBeNull();
    }
  });

  it('any screen: other Indic / Urdu scripts and meta-AI leaks are rejected', () => {
    expect(languageViolation('ఎంబులెన్స్ వస్తోంది', 'bystander')).toBe('script');
    expect(languageViolation('ایمبولینس آ رہی ہے', 'bystander')).toBe('script');
    expect(languageViolation('As an AI language model, I cannot examine the patient.', 'emt')).toBe('meta');
  });

  it('server: a wrong-language Groq reply falls through to Gemini in the same request', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(groqOk('{"reply":"Patient ka saans check karo, मैं ER को बता रही हूँ।"}'))
      .mockResolvedValueOnce(geminiOk('{"reply":"No breathing — start CPR and bag with the BVM; ER is alerted."}'));
    const r = await handleChat({ utterance: 'patient ka saans nahi aa raha, SpO2 88', role: 'emt', memoryContext: '{}' }, keys, f);
    expect(r.body).toMatchObject({ reply: 'No breathing — start CPR and bag with the BVM; ER is alerted.', provider: 'gemini:gemini-3.6-flash' });
  });

  it('client: a wrong-language reply is never shown or spoken (the scripted line is used)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonRes({ enabled: true })).mockResolvedValueOnce(jsonRes({ reply: 'काळजी करू नका, ते येत आहेत।' })));
    const c = new HttpAiClient();
    await c.probe();
    expect(await c.ask({ utterance: 'क्या करूँ', role: 'bystander', memoryContext: '{}' })).toBeNull();
    expect(c.failureReason()).toBe('language_guard');
  });
});

describe('prompts, temperature, Gemini decimals', () => {
  it('all 4 prompts: garbled / noise / unrelated -> {"ignore": true}; never guess, apologise or switch languages', () => {
    for (const p of [SYSTEM_PROMPT, EMT_PROMPT, ER_PROMPT, HUB_PROMPT]) {
      expect(p).toContain('If the input is garbled, cut off, noise, or unrelated to this medical emergency, return ONLY {"ignore": true, "reply": ""}');
      expect(p).toContain('Never guess, never apologise, never switch languages.');
    }
    expect(EMT_PROMPT).toContain('ENGLISH ONLY, Latin script');
    expect(EMT_PROMPT).not.toContain('Hindi words are fine');
  });

  it('"4. 2 km" -> "4.2 km" (and the reply is not cut at the false full stop)', () => {
    expect(trimReply('About 4. 2 km out, roughly 6 minutes. Keep SpO2 above 94.')).toBe('About 4.2 km out, roughly 6 minutes. Keep SpO2 above 94.');
    expect(trimReply('एम्बुलेंस 3. 5 किलोमीटर दूर है।')).toBe('एम्बुलेंस 3.5 किलोमीटर दूर है।');
    // the browser's sentence split / re-join never re-creates the gap
    expect(sanitizeReply('About 4.2 km out. ETA 6 minutes.')).toBe('About 4.2 km out. ETA 6 minutes.');
    expect(sanitizeReply('Got it, about 4. 2 km out.')).toBe('About 4.2 km out.');
  });

  it('Groq and Gemini both run at temperature 0.15', async () => {
    const f = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 500 })).mockResolvedValueOnce(geminiOk('{"reply":"About 6 minutes to the scene."}'));
    await handleChat({ utterance: 'ETA?', role: 'er', memoryContext: '{}' }, keys, f);
    expect(JSON.parse((f.mock.calls[0] as [string, RequestInit])[1].body as string).temperature).toBe(0.15);
    expect(JSON.parse((f.mock.calls[1] as [string, RequestInit])[1].body as string).generationConfig.temperature).toBe(0.15);
  });
});

describe('Demo "Force Cloud AI Down"', () => {
  it('no request at all - the deterministic engines answer (tier 4)', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonRes({ enabled: true }));
    vi.stubGlobal('fetch', fetchMock);
    const c = new HttpAiClient();
    await c.probe();
    mirrorDemoFallbacks({ ...NO_FALLBACKS, aiDown: true });
    expect(await c.ask({ utterance: 'ETA?', role: 'er', memoryContext: '{}' })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1); // the probe only
    expect(c.connection()).toBe('fallback');
  });
});

describe('truncated model output', () => {
  it('a reply cut off by the token limit keeps only complete sentences; a bare fragment is never spoken', async () => {
    const { parseModelOutput } = await import('../chat');
    expect(parseModelOutput('{"reply":"He is', 'emt')).toBeNull();
    expect(parseModelOutput('{"reply":"He is not breathing—start BVM ventilation with high', 'emt')).toBeNull();
    expect(parseModelOutput('{"reply":"No breathing — start CPR. Bag him with the BVM and high', 'emt')?.reply).toBe('No breathing — start CPR.');
    expect(parseModelOutput('{"reply":"About 4.2 km out. ETA 9', 'er')?.reply).toBe('About 4.2 km out.');
  });
});
