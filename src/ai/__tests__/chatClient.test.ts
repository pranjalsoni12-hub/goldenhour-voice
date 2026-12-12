import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultAi, HttpAiClient, sanitizeReply } from '../chatClient';

const jsonRes = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('AI chat client', () => {
  it('is disabled outside the browser', () => {
    expect(createDefaultAi().status()).toBe('off');
  });

  it('turns on only for JSON {enabled:true}', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ enabled: true })));
    const on = new HttpAiClient();
    await on.probe();
    expect(on.status()).toBe('on');

    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ enabled: false }))); // Docker / nginx
    const off = new HttpAiClient();
    await off.probe();
    expect(off.status()).toBe('off');

    vi.stubGlobal('fetch', vi.fn(async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }))); // vite dev
    const html = new HttpAiClient();
    await html.probe();
    expect(html.status()).toBe('off');
    expect(await html.ask({ utterance: 'x', role: 'bystander', memoryContext: '{}' })).toBeNull();
  });

  it('returns null (never throws) on network errors and sanitises replies', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonRes({ enabled: true })).mockRejectedValueOnce(new Error('offline')));
    const c = new HttpAiClient();
    await c.probe();
    expect(await c.ask({ utterance: 'x', role: 'bystander', memoryContext: '{}' })).toBeNull();
    expect(sanitizeReply('**Haan.** Card dekhiye. Teesra.')).toBe('Haan. Card dekhiye.');
  });

  it('returns { reply, advanceStep } from /api/chat', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(jsonRes({ enabled: true })).mockResolvedValueOnce(jsonRes({ reply: 'जी बिल्कुल।', advanceStep: true, startSteps: true })),
    );
    const c = new HttpAiClient();
    await c.probe();
    expect(await c.ask({ utterance: 'kar liya', role: 'bystander', memoryContext: '{}' })).toEqual({ reply: 'जी बिल्कुल।', advanceStep: true, startSteps: true });
  });
});

