import { describe, expect, it, vi } from 'vitest';
import { GET, GROQ_MODELS, handleChat, SYSTEM_PROMPT, trimReply } from '../chat';

const body = { utterance: 'woh kuch bol raha hai', role: 'bystander', memoryContext: '{"clinicalFactSheet":{}}' };
const groqOk = (text: string) => new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });
const geminiOk = (text: string) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
const fail = () => new Response('{}', { status: 500 });

describe('api/chat', () => {
  it('uses Groq gpt-oss-20b first with the spec settings', async () => {
    const f = vi.fn(async () => groqOk('Haan ji. Card wala step kariye.'));
    const r = await handleChat(body, { GROQ_API_KEY: 'g' }, f);
    expect(r).toEqual({ status: 200, body: { reply: 'Haan ji. Card wala step kariye.', provider: `groq:${GROQ_MODELS[0]}` } });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    const sent = JSON.parse(init.body as string);
    expect(sent).toMatchObject({ model: 'openai/gpt-oss-20b', temperature: 0.2, max_tokens: 120 });
    expect(sent.messages[0]).toEqual({ role: 'system', content: SYSTEM_PROMPT });
    expect(sent.messages[1].content).toContain('clinicalFactSheet');
  });

  it('falls back to gpt-oss-120b, then Gemini', async () => {
    const f = vi.fn().mockResolvedValueOnce(fail()).mockResolvedValueOnce(groqOk('')).mockResolvedValueOnce(geminiOk('Ghabraiye mat.'));
    const r = await handleChat(body, { GROQ_API_KEY: 'g', GEMINI_API_KEY: 'k' }, f);
    expect(JSON.parse((f.mock.calls[1] as [string, RequestInit])[1].body as string).model).toBe('openai/gpt-oss-120b');
    expect(f.mock.calls[2][0]).toContain('gemini-3.5-flash-lite:generateContent');
    expect((f.mock.calls[2] as [string, RequestInit])[1].headers).toMatchObject({ 'x-goog-api-key': 'k' });
    expect(r.body).toEqual({ reply: 'Ghabraiye mat.', provider: 'gemini:gemini-3.5-flash-lite' });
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
});
