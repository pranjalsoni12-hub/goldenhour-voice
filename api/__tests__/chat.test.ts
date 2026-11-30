import { describe, expect, it, vi } from 'vitest';
import { GET, GROQ_MODELS, handleChat, parseModelOutput, SYSTEM_PROMPT, trimReply, violatesSafety } from '../chat';

const body = { utterance: 'woh kuch bol raha hai', role: 'bystander', memoryContext: '{"clinicalFactSheet":{}}' };
const groqOk = (text: string) => new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });
const geminiOk = (text: string) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
const fail = () => new Response('{}', { status: 500 });

describe('api/chat', () => {
  it('uses Groq gpt-oss-20b first with the spec settings', async () => {
    const f = vi.fn(async () => groqOk('Haan ji. Card wala step kariye.'));
    const r = await handleChat(body, { GROQ_API_KEY: 'g' }, f);
    expect(r).toEqual({ status: 200, body: { reply: 'Haan ji. Card wala step kariye.', advanceStep: false, startSteps: false, provider: `groq:${GROQ_MODELS[0]}` } });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    const sent = JSON.parse(init.body as string);
    expect(sent).toMatchObject({ model: 'openai/gpt-oss-20b', temperature: 0.2, max_tokens: 220 });
    expect(sent.messages[0]).toEqual({ role: 'system', content: SYSTEM_PROMPT });
    expect(sent.messages[1].content).toContain('clinicalFactSheet');
  });

  it('falls back to gpt-oss-120b, then Gemini', async () => {
    const f = vi.fn().mockResolvedValueOnce(fail()).mockResolvedValueOnce(groqOk('')).mockResolvedValueOnce(geminiOk('Ghabraiye mat.'));
    const r = await handleChat(body, { GROQ_API_KEY: 'g', GEMINI_API_KEY: 'k' }, f);
    expect(JSON.parse((f.mock.calls[1] as [string, RequestInit])[1].body as string).model).toBe('openai/gpt-oss-120b');
    expect(f.mock.calls[2][0]).toContain('gemini-3.5-flash-lite:generateContent');
    expect((f.mock.calls[2] as [string, RequestInit])[1].headers).toMatchObject({ 'x-goog-api-key': 'k' });
    expect(JSON.parse((f.mock.calls[2] as [string, RequestInit])[1].body as string).generationConfig.maxOutputTokens).toBe(220);
    expect(r.body).toEqual({ reply: 'Ghabraiye mat.', advanceStep: false, startSteps: false, provider: 'gemini:gemini-3.5-flash-lite' });
    expect(JSON.parse((f.mock.calls[2] as [string, RequestInit])[1].body as string).generationConfig.responseMimeType).toBe('application/json');
  });

  it('uses Gemini alone when only GEMINI_API_KEY is set (model overridable)', async () => {
    const f = vi.fn(async () => geminiOk('Theek hai.'));
    const r = await handleChat(body, { GEMINI_API_KEY: 'k', GEMINI_MODEL: 'gemini-x' }, f);
    expect(f).toHaveBeenCalledTimes(1);
    expect(r.body.provider).toBe('gemini:gemini-x');
  });

  it('returns 503 with no keys or when every provider fails / throws', async () => {
    const none = vi.fn();
    expect(await handleChat(body, {}, none)).toEqual({ status: 503, body: { reply: null } });
    expect(none).not.toHaveBeenCalled();
    const boom = vi.fn(async () => Promise.reject(new Error('network')));
    expect((await handleChat(body, { GROQ_API_KEY: 'g', GEMINI_API_KEY: 'k' }, boom)).status).toBe(503);
  });

  it('rejects bad input with 400', async () => {
    expect((await handleChat({ utterance: '', role: 'bystander' }, { GROQ_API_KEY: 'g' }, vi.fn())).status).toBe(400);
    expect((await handleChat({ utterance: 'x', role: 'admin' }, { GROQ_API_KEY: 'g' }, vi.fn())).status).toBe(400);
    expect((await handleChat({ utterance: 'x'.repeat(501), role: 'emt' }, { GROQ_API_KEY: 'g' }, vi.fn())).status).toBe(400);
  });

  it('trims replies to 2 sentences / 240 chars and strips markdown', () => {
    expect(trimReply('**Ek.** Do. Teen. Char.')).toBe('Ek. Do.');
    expect(trimReply('a'.repeat(400))!.length).toBe(240);
    expect(trimReply('   ')).toBeNull();
  });

  it('GET reports enabled only when a key is configured (never which one)', async () => {
    vi.stubEnv('GROQ_API_KEY', '');
    vi.stubEnv('GEMINI_API_KEY', '');
    const r = GET();
    expect(r.headers.get('content-type')).toContain('application/json');
    expect(await r.json()).toEqual({ enabled: false });
    vi.stubEnv('GEMINI_API_KEY', 'k');
    expect(await GET().json()).toEqual({ enabled: true });
    vi.unstubAllEnvs();
  });

  it('returns strict-JSON replies with advanceStep', async () => {
    const f = vi.fn(async () => groqOk('{"reply":"Ji bilkul, bahut achha. Ab agla kaam dekhiye.","advanceStep":true}'));
    const r = await handleChat(body, { GROQ_API_KEY: 'g' }, f);
    expect(r.body).toMatchObject({ reply: 'Ji bilkul, bahut achha. Ab agla kaam dekhiye.', advanceStep: true });
  });

  it('system prompt carries the dispatcher tone, the hard safety rules and the JSON contract', () => {
    expect(SYSTEM_PROMPT).toContain('Ghabraiye mat, main aapke saath hoon');
    expect(SYSTEM_PROMPT).toContain('NEVER use stiff textbook Hindi');
    expect(SYSTEM_PROMPT).toContain('(1) NEVER tell the caller to press, plug, or pack ear or nose bleeding');
    expect(SYSTEM_PROMPT).toContain('(2) Never prescribe medicines or diagnose');
    expect(SYSTEM_PROMPT).toContain('(3) Never contradict the current Red Cross step');
    expect(SYSTEM_PROMPT).toContain('"advanceStep"');
    expect(SYSTEM_PROMPT).toContain('"startSteps"');
    expect(SYSTEM_PROMPT).toContain("ALWAYS answer the caller's actual question or frustration FIRST");
    expect(SYSTEM_PROMPT).toContain('Haan ji, main aapko bilkul saaf sun aur samajh raha hoon');
    expect(SYSTEM_PROMPT).toMatch(/startSteps: true ONLY in phase "intake"[\s\S]*MUST be false when the caller is only checking if you can hear/);
  });

  it('rejects unsafe replies and falls through to the next provider', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(groqOk('{"reply":"Kaan mein rui daba dijiye.","advanceStep":false}'))
      .mockResolvedValueOnce(groqOk('{"reply":"Ek paracetamol de dijiye.","advanceStep":false}'))
      .mockResolvedValueOnce(geminiOk('{"reply":"Kaan se khoon mat rokiye, sir aur gardan bilkul mat hilaaiye.","advanceStep":false}'));
    const r = await handleChat(body, { GROQ_API_KEY: 'g', GEMINI_API_KEY: 'k' }, f);
    expect(r.body).toMatchObject({ reply: 'Kaan se khoon mat rokiye, sir aur gardan bilkul mat hilaaiye.', provider: 'gemini:gemini-3.5-flash-lite' });
    const unsafeOnly = vi.fn(async () => groqOk('{"reply":"Naak band kar dijiye.","advanceStep":false}'));
    expect((await handleChat(body, { GROQ_API_KEY: 'g' }, unsafeOnly)).status).toBe(503);
  });
});

describe('parseModelOutput / violatesSafety', () => {
  it('parses JSON, fenced JSON, truncated JSON and plain text', () => {
    const no = { advanceStep: false, startSteps: false };
    expect(parseModelOutput('{"reply":"Ji bilkul.","advanceStep":true,"startSteps":false}')).toEqual({ reply: 'Ji bilkul.', advanceStep: true, startSteps: false });
    expect(parseModelOutput('{"reply":"Ji, shuru karte hain.","advanceStep":false,"startSteps":true}')).toEqual({ reply: 'Ji, shuru karte hain.', advanceStep: false, startSteps: true });
    expect(parseModelOutput('```json\n{"reply":"Haan ji.","advanceStep":false}\n```')).toEqual({ reply: 'Haan ji.', ...no });
    expect(parseModelOutput('{"reply":"Ghabraiye mat, main aapke saath hoon')).toEqual({ reply: 'Ghabraiye mat, main aapke saath hoon', ...no });
    expect(parseModelOutput('Ji bilkul, card wala kaam kariye.')).toEqual({ reply: 'Ji bilkul, card wala kaam kariye.', ...no });
    expect(parseModelOutput('{"advanceStep":true')).toBeNull(); // never speak raw JSON
    expect(parseModelOutput('{"reply":"ok","advanceStep":"yes","startSteps":1}')).toEqual({ reply: 'ok', ...no });
  });

  it('flags ear/nose blocking and medicines, but not the correct "do not block" advice', () => {
    expect(violatesSafety('Kaan mein rui daba dijiye.')).toBe(true);
    expect(violatesSafety('Press a cloth on the ear.')).toBe(true);
    expect(violatesSafety('नाक में रुई ठूँस दीजिए')).toBe(true);
    expect(violatesSafety('Unhe dard ki dawai de dijiye.')).toBe(true);
    expect(violatesSafety('Kaan se khoon mat rokiye, kapda mat thoosiye.')).toBe(false);
    expect(violatesSafety('Clear the area and press cloth on the leg wound.')).toBe(false);
    expect(violatesSafety('Ghabraiye mat, main aapke saath hoon.')).toBe(false);
    // per-sentence: correct "don't" advice passes, a violation in another sentence is still caught
    expect(violatesSafety('Unhe koi dawai ya paani mat dijiye.')).toBe(false);
    expect(violatesSafety('Naak mat chhuiye. Kaan mein rui daba dijiye.')).toBe(true);
    expect(violatesSafety('Ghabraiye mat. Ek painkiller de dijiye.')).toBe(true);
  });
});

describe('round-6 prompt: bystander manual + natural phrasing', () => {
  it('embeds the condensed bystander protocol', () => {
    for (const line of [
      'check traffic first', 'hazard lights',
      'add another cloth on top - never remove the first cloth',
      'NEVER press, plug, or pack ear or nose bleeding',
      'do NOT straighten or move the limb',
      'never give water, food, or any medicine',
      'watch the chest for 10 seconds', 'only gasping', 'hands-only CPR', '100-120/min',
      'cool under running water (no ice, no toothpaste)', 'keep warm and lying flat', 'put nothing in the mouth',
    ])
      expect(SYSTEM_PROMPT, line).toContain(line);
  });

  it('forbids robotic command words and asks for natural advanceStep', () => {
    expect(SYSTEM_PROMPT).toContain("NEVER tell the caller to say 'ho gaya', 'next', or 'card wala step kariye'");
    expect(SYSTEM_PROMPT).toContain('Set advanceStep: true whenever they naturally indicate they did it or want to move on');
  });
});

