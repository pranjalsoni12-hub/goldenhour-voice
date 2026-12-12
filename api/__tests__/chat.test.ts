import { describe, expect, it, vi } from 'vitest';
import { ER_PROMPT, EMT_PROMPT, FIRST_ATTEMPT_MS, GET, GROQ_MODELS, handleChat, parseModelOutput, SYSTEM_PROMPT, TOTAL_BUDGET_MS, trimReply, violatesPersona, violatesSafety } from '../chat';

const body = { utterance: 'woh kuch bol raha hai', role: 'bystander', memoryContext: '{"clinicalFactSheet":{}}' };
const groqOk = (text: string) => new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });
const geminiOk = (text: string) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
const fail = () => new Response('{}', { status: 500 });

describe('api/chat', () => {
  it('uses Groq gpt-oss-20b first with the spec settings', async () => {
    const f = vi.fn(async () => groqOk('हाँ जी। अब ऊपर लिखा काम करिए।'));
    const r = await handleChat(body, { GROQ_API_KEY: 'g' }, f);
    expect(r).toEqual({ status: 200, body: { reply: 'हाँ जी। अब ऊपर लिखा काम करिए।', advanceStep: false, startSteps: false, provider: `groq:${GROQ_MODELS[0]}` } });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    const sent = JSON.parse(init.body as string);
    expect(sent).toMatchObject({ model: 'openai/gpt-oss-20b', temperature: 0.25, max_tokens: 400, reasoning_effort: 'low', response_format: { type: 'json_object' } });
    expect(sent.messages[0]).toEqual({ role: 'system', content: SYSTEM_PROMPT });
    expect(sent.messages[1].content).toContain('clinicalFactSheet');
  });

  it('tiers: Groq gpt-oss-20b -> Gemini 3.6 flash (JSON by MIME type, no responseSchema) -> Groq llama last (no reasoning param)', async () => {
    const f = vi.fn().mockResolvedValueOnce(fail()).mockResolvedValueOnce(geminiOk('घबराइए मत।'));
    const r = await handleChat(body, { GROQ_API_KEY: 'g', GEMINI_API_KEY: 'k' }, f);
    expect(f.mock.calls[1][0]).toContain('gemini-3.6-flash:generateContent');
    expect((f.mock.calls[1] as [string, RequestInit])[1].headers).toMatchObject({ 'x-goog-api-key': 'k' });
    const gem = JSON.parse((f.mock.calls[1] as [string, RequestInit])[1].body as string);
    expect(gem.generationConfig).toEqual({ temperature: 0.25, maxOutputTokens: 400, responseMimeType: 'application/json' }); // bystander: 0.25
    expect(JSON.stringify(gem)).not.toContain('responseSchema');
    expect(r.body).toEqual({ reply: 'घबराइए मत।', advanceStep: false, startSteps: false, provider: 'gemini:gemini-3.6-flash' });
    const g = vi.fn().mockResolvedValueOnce(fail()).mockResolvedValueOnce(fail()).mockResolvedValueOnce(groqOk('ठीक है।'));
    const last = await handleChat(body, { GROQ_API_KEY: 'g', GEMINI_API_KEY: 'k' }, g);
    const third = JSON.parse((g.mock.calls[2] as [string, RequestInit])[1].body as string);
    expect(third.model).toBe('llama-3.3-70b-versatile');
    expect(third).not.toHaveProperty('reasoning_effort');
    expect(third.response_format).toEqual({ type: 'json_object' });
    expect(last.body.provider).toBe('groq:llama-3.3-70b-versatile');
  });

  it('uses Gemini alone when only GEMINI_API_KEY is set (model overridable)', async () => {
    const f = vi.fn(async () => geminiOk('ठीक है।'));
    const r = await handleChat(body, { GEMINI_API_KEY: 'k', GEMINI_MODEL: 'gemini-x' }, f);
    expect(f).toHaveBeenCalledTimes(1);
    expect(r.body.provider).toBe('gemini:gemini-x');
  });

  it('returns 503 with no keys or when every provider fails / throws', async () => {
    const none = vi.fn();
    expect(await handleChat(body, {}, none)).toEqual({ status: 503, body: { reply: null, reason: 'no_key' } });
    expect(none).not.toHaveBeenCalled();
    const boom = vi.fn(async () => Promise.reject(new Error('network')));
    expect(await handleChat(body, { GROQ_API_KEY: 'g', GEMINI_API_KEY: 'k' }, boom)).toEqual({
      status: 503,
      body: { reply: null, reason: 'groq:openai/gpt-oss-20b=network,gemini:gemini-3.6-flash=network,groq:llama-3.3-70b-versatile=network' },
    });
  });

  it('a 503 names why each provider failed (rate limit, timeout) - never a key', async () => {
    const f = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 429 })).mockResolvedValueOnce(new Response('{}', { status: 500 }));
    const r = await handleChat(body, { GROQ_API_KEY: 'secret-g' }, f);
    expect(r).toEqual({ status: 503, body: { reply: null, reason: 'groq:openai/gpt-oss-20b=http_429,groq:llama-3.3-70b-versatile=http_500' } });
    expect(JSON.stringify(r)).not.toContain('secret');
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
    expect(await r.json()).toEqual({ enabled: false, aiStatus: 'fallback' });
    vi.stubEnv('GEMINI_API_KEY', 'k');
    expect(await GET().json()).toEqual({ enabled: true, aiStatus: 'connected' });
    vi.unstubAllEnvs();
  });

  it('returns strict-JSON replies with advanceStep', async () => {
    const f = vi.fn(async () => groqOk('{"reply":"जी बिल्कुल, बहुत अच्छा। अब अगला काम देखिए।","advanceStep":true}'));
    const r = await handleChat(body, { GROQ_API_KEY: 'g' }, f);
    expect(r.body).toMatchObject({ reply: 'जी बिल्कुल, बहुत अच्छा। अब अगला काम देखिए।', advanceStep: true });
  });

  it('system prompt carries the dispatcher tone, the hard safety rules and the JSON contract', () => {
    expect(SYSTEM_PROMPT).toContain('घबराइए मत, मैं आपके साथ हूँ');
    expect(SYSTEM_PROMPT).toContain('NEVER use stiff textbook Hindi');
    expect(SYSTEM_PROMPT).toContain('(1) NEVER tell the caller to press, plug, or pack ear or nose bleeding');
    expect(SYSTEM_PROMPT).toContain('(2) Never prescribe medicines or diagnose');
    expect(SYSTEM_PROMPT).toContain('(3) Never contradict the current Red Cross step');
    expect(SYSTEM_PROMPT).toContain('"advanceStep"');
    expect(SYSTEM_PROMPT).toContain('"startSteps"');
    expect(SYSTEM_PROMPT).toContain("ALWAYS answer the caller's actual question or frustration FIRST");
    expect(SYSTEM_PROMPT).toContain('हाँ जी, मैं सुन रही हूँ, बताइए क्या हुआ?');
    expect(SYSTEM_PROMPT).toMatch(/startSteps: true ONLY in phase "intake"[\s\S]*MUST be false when the caller is only checking if you can hear/);
  });

  it('rejects unsafe replies and falls through to the next provider', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(groqOk('{"reply":"कान में रुई दबा दीजिए।","advanceStep":false}'))
      .mockResolvedValueOnce(geminiOk('{"reply":"कान से खून मत रोकिए, सिर और गर्दन बिल्कुल मत हिलाइए।","advanceStep":false}'));
    const r = await handleChat(body, { GROQ_API_KEY: 'g', GEMINI_API_KEY: 'k' }, f);
    expect(r.body).toMatchObject({ reply: 'कान से खून मत रोकिए, सिर और गर्दन बिल्कुल मत हिलाइए।', provider: 'gemini:gemini-3.6-flash' });
    const unsafeOnly = vi.fn(async () => groqOk('{"reply":"नाक बंद कर दीजिए।","advanceStep":false}'));
    expect((await handleChat(body, { GROQ_API_KEY: 'g' }, unsafeOnly)).status).toBe(503);
  });
});

describe('parseModelOutput / violatesSafety', () => {
  it('parses JSON, fenced JSON, truncated JSON and plain text', () => {
    const no = { advanceStep: false, startSteps: false };
    expect(parseModelOutput('{"reply":"Ji bilkul.","advanceStep":true,"startSteps":false}')).toEqual({ reply: 'Ji bilkul.', advanceStep: true, startSteps: false });
    expect(parseModelOutput('{"reply":"Ji, shuru karte hain.","advanceStep":false,"startSteps":true}')).toEqual({ reply: 'Ji, shuru karte hain.', advanceStep: false, startSteps: true });
    expect(parseModelOutput('```json\n{"reply":"Haan ji.","advanceStep":false}\n```')).toEqual({ reply: 'Haan ji.', ...no });
    // Cut off by the token limit: only complete sentences are kept, a fragment is never spoken.
    expect(parseModelOutput('{"reply":"Ghabraiye mat, main aapke saath hoon')).toBeNull();
    expect(parseModelOutput('{"reply":"Ghabraiye mat. Main aapke saath')).toEqual({ reply: 'Ghabraiye mat.', ...no });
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
    // "खून क्यों न दबाऊँ?" - explaining WHY not is the answer, never an instruction to press.
    expect(violatesSafety('कान का खून दबाने से अंदर दबाव बढ़ सकता है, उसे बाहर बहने दीजिए।')).toBe(false);
    expect(violatesSafety('Pressing the ear can push blood back inside.')).toBe(false);
    expect(violatesSafety('कान को कपड़े से दबाइए।')).toBe(true);
  });
});

describe('prompt: bystander manual + natural phrasing', () => {
  it('embeds the condensed bystander protocol', () => {
    for (const line of [
      'check traffic first', 'hazard lights',
      'add another cloth on top - never remove the first cloth',
      'NEVER press hard, plug, or pack the ear, nose or a split skull - only lay a clean cloth gently',
      'Firm, continuous direct pressure with a clean cloth is ONLY for arm / leg / body wounds',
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

describe('CPR pacing + feminine Devanagari persona', () => {
  it('prompt states fast continuous CPR, the feminine persona and Devanagari output', () => {
    expect(SYSTEM_PROMPT).toContain(
      "CPR is FAST and CONTINUOUS (about 2 pushes every second, 100–120 per minute) with full chest recoil—NEVER say 'dheere-dheere' (slowly) and NEVER tell the caller to hold pressure for 1–2 seconds.",
    );
    expect(SYSTEM_PROMPT).toContain('FEMININE first-person Hindi');
    expect(SYSTEM_PROMPT).toContain('जी, मैं समझ गई');
    expect(SYSTEM_PROMPT).toContain('मैं आपको साफ़ सुन रही हूँ');
    expect(SYSTEM_PROMPT).toContain('NEVER use male forms ("समझ गया", "सुन रहा हूँ"');
    expect(SYSTEM_PROMPT).toContain('"आ रही हो"');
    expect(SYSTEM_PROMPT).toContain('write "reply" in Devanagari Hindi ONLY - zero Roman/Latin letters');
    expect(SYSTEM_PROMPT).not.toContain('samajh raha hoon');
  });

  it('backstop rejects slow or held CPR, allows fast CPR and the breathing check', () => {
    expect(violatesSafety('धीरे-धीरे छाती दबाइए।')).toBe(true);
    expect(violatesSafety('CPR dheere dheere kariye.')).toBe(true);
    expect(violatesSafety('Chhaati ko 2 second daba ke rakhiye.')).toBe(true);
    expect(violatesSafety('Press and hold the chest for 2 seconds.')).toBe(true);
    expect(violatesSafety('धीरे नहीं, तेज़ दबाइए।')).toBe(false);
    expect(violatesSafety('छाती दस सेकंड देखिए।')).toBe(false);
    expect(violatesSafety('Chhaati ke beech zor se aur tez dabaiye, ek second mein do baar.')).toBe(false);
    expect(violatesSafety('जी, मैं समझ गई। एम्बुलेंस आ रही है।')).toBe(false);
  });
});

describe('feminine Devanagari-only persona backstop', () => {
  it('prompt enforces feminine first person and Devanagari even for Roman/Hinglish callers', () => {
    expect(SYSTEM_PROMPT).toContain('"मैं सुन रही हूँ", "मैं समझ रही हूँ"');
    expect(SYSTEM_PROMPT).toContain('"समझ रहा हूँ"');
    expect(SYSTEM_PROMPT).toContain('even when the caller writes or speaks in Roman/Hinglish');
    // No Roman Hindi examples left in the prompt that a model could copy.
    for (const slip of ['Haan ji', 'Ji bilkul', 'Ghabraiye mat', 'main aapke saath', 'sun aur samajh', 'behosh? khoon? saans?']) {
      expect(SYSTEM_PROMPT).not.toContain(slip);
    }
  });

  it('rejects Roman-script and male-form replies, accepts calm feminine Devanagari', () => {
    for (const bad of [
      'Haan ji, main aapko sun rahi hoon.',
      'mai appko sun raha hoon',
      'जी, मैं सुन रहा हूँ।',
      'मैं आपको साफ़ सुन रहा हूं, बताइए।',
      'जी, समझ गया। अब अगला काम।',
      'मैं समझ गया हूँ।',
      'मैं एक-एक काम बताऊँगा।',
      'मैं मदद करूँगा।',
      'मैं डायग्नोस नहीं कर सकता हूँ।',
      'जी, CPR शुरू करिए।',
    ]) {
      expect(violatesPersona(bad), bad).toBe(true);
    }
    for (const good of [
      'हाँ जी, मैं सुन रही हूँ, बताइए क्या हुआ?',
      'जी, मैं समझ रही हूँ। घबराइए मत, एम्बुलेंस आ रही है।',
      'जी, मैं समझ गई। मैं एक-एक काम बताती हूँ।',
      'मैं स्टेप-बाय-स्टेप मदद करूँगी।',
      'क्या खून बह रहा है? 108 की टीम रास्ते में है।',
      'छाती के बीच ज़ोर से और तेज़ दबाइए, सीपीआर रुकना नहीं चाहिए।',
    ]) {
      expect(violatesPersona(good), good).toBe(false);
    }
  });

  it('a Roman or male reply falls through to the next provider, then to the scripted reply (503)', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(groqOk('{"reply":"Haan ji, main sun raha hoon. Bataiye kya hua?","advanceStep":false}'))
      .mockResolvedValueOnce(geminiOk('{"reply":"हाँ जी, मैं सुन रही हूँ, बताइए क्या हुआ?","advanceStep":false}'));
    const r = await handleChat(body, { GROQ_API_KEY: 'g', GEMINI_API_KEY: 'k' }, f);
    expect(r.body).toMatchObject({ reply: 'हाँ जी, मैं सुन रही हूँ, बताइए क्या हुआ?', provider: 'gemini:gemini-3.6-flash' });
    const romanOnly = vi.fn(async () => groqOk('{"reply":"Ji, main sun rahi hoon.","advanceStep":false}'));
    expect((await handleChat(body, { GROQ_API_KEY: 'g' }, romanOnly))).toMatchObject({ status: 503, body: { reply: null, reason: expect.stringContaining('rejected_reply') } });
  });
});

describe('Bundeli dialect (bystander only)', () => {
  it('appends the Bundeli few-shot only for a bystander in Bundeli mode', async () => {
    const { systemPromptFor } = await import('../chat');
    const { BUNDELI_PROMPT } = await import('../../src/logic/bundelkhandiLexicon');
    expect(systemPromptFor({ role: 'bystander', dialect: 'hi' })).toBe(SYSTEM_PROMPT);
    expect(systemPromptFor({ role: 'bystander', dialect: 'bun' })).toBe(`${SYSTEM_PROMPT}\n${BUNDELI_PROMPT}`);
    const { EMT_PROMPT, ER_PROMPT } = await import('../chat');
    expect(systemPromptFor({ role: 'emt', dialect: 'bun' })).toBe(EMT_PROMPT); // EMT / ER: clinical English, never a dialect
    expect(systemPromptFor({ role: 'er', dialect: 'hi' })).toBe(ER_PROMPT);
  });

  it('sends the Bundeli prompt and accepts a natural Bundeli reply (not rejected as a slip)', async () => {
    const f = vi.fn(async () => groqOk('{"reply":"हओ, हम सुन रए हैं। व्हाट्सऐप पे तरीका भेज दओ है, देख लओ।","advanceStep":false}'));
    const r = await handleChat({ ...body, dialect: 'bun' }, { GROQ_API_KEY: 'g' }, f);
    expect(r.status).toBe(200);
    expect(r.body.reply).toContain('भेज दओ है');
    const sent = JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(sent.messages[0].content).toContain('DIALECT: the caller chose Bundeli');
    expect(sent.messages[1].content).toContain('Reply language: Bundeli');
  });

  it('safety still applies to Bundeli replies', async () => {
    const f = vi.fn(async () => groqOk('{"reply":"कान में रुई ठूँस दो।","advanceStep":false}'));
    expect((await handleChat({ ...body, dialect: 'bun' }, { GROQ_API_KEY: 'g' }, f)).status).toBe(503);
  });
});

describe('role schemas, live context and the time budget', () => {
  const groqJson = (o: unknown) => groqOk(JSON.stringify(o));

  it('bystander: consciousAnswer / flags / intent are passed through only when valid; no WhatsApp field any more', async () => {
    const f = vi.fn(async () =>
      groqJson({ reply: 'ठीक है, मैं फ़ोन पर ही बताती रहूँगी।', whatsappAnswer: false, consciousAnswer: 'no', flags: ['severe_bleeding', 'made_up', 'severe_bleeding'], intent: 'qa', vitalsPatch: { spo2: 80 } }),
    );
    const r = await handleChat({ ...body, context: { locationLocked: false, basicPhoneMode: false } }, { GROQ_API_KEY: 'g' }, f);
    expect(r.body).toEqual({ reply: 'ठीक है, मैं फ़ोन पर ही बताती रहूँगी।', advanceStep: false, startSteps: false, flags: ['severe_bleeding'], intent: 'qa', provider: `groq:${GROQ_MODELS[0]}` });
    const sent = JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(sent.messages[1].content).toContain('Live context (JSON): {"locationLocked":false,"basicPhoneMode":false}');
    expect(sent.messages[0].content).not.toContain('whatsappAnswer');
    expect(sent.messages[0].content).toContain('never mention WhatsApp');
  });

  it('emt: vitalsPatch is bounded, flags are known ids, intent is checked', async () => {
    const f = vi.fn(async () =>
      groqJson({ reply: 'Saved. ER updated.', vitalsPatch: { spo2: 84, hr: 130, gcs: 2, sbp: '95', rr: 999 }, flags: ['suspected_head_injury', 'bogus'], intent: 'vitals_update' }),
    );
    const r = await handleChat({ ...body, role: 'emt' }, { GROQ_API_KEY: 'g' }, f);
    expect(r.body).toMatchObject({ vitalsPatch: { spo2: 84, hr: 130, sbp: 95 }, flags: ['suspected_head_injury'], intent: 'vitals_update' });
    expect(JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).messages[0].content).toBe(EMT_PROMPT);
  });

  it('er: command enum and a real hospital id only', async () => {
    const ok = vi.fn(async () => groqJson({ reply: 'Reading the nearest options.', command: 'find', targetHospitalId: null }));
    expect((await handleChat({ ...body, role: 'er' }, { GROQ_API_KEY: 'g' }, ok)).body).toMatchObject({ command: 'find' });
    const bad = vi.fn(async () => groqJson({ reply: 'Diverting.', command: 'teleport', targetHospitalId: 'mars-general' }));
    const r = await handleChat({ ...body, role: 'er' }, { GROQ_API_KEY: 'g' }, bad);
    expect(r.body).not.toHaveProperty('command');
    expect(r.body).not.toHaveProperty('targetHospitalId');
    const named = vi.fn(async () => groqJson({ reply: 'Diverting.', command: 'divert', targetHospitalId: 'ecity-trauma' }));
    expect((await handleChat({ ...body, role: 'er' }, { GROQ_API_KEY: 'g' }, named)).body).toMatchObject({ command: 'divert', targetHospitalId: 'ecity-trauma' });
    expect(ER_PROMPT).toMatch(/negated command[\s\S]*always qa/);
  });

  it('old-shape requests (no context) still work; an oversized context is refused', async () => {
    const f = vi.fn(async () => groqOk('जी।'));
    expect((await handleChat(body, { GROQ_API_KEY: 'g' }, f)).status).toBe(200);
    expect(JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).messages[1].content).not.toContain('Live context');
    expect((await handleChat({ ...body, context: { blob: 'x'.repeat(13000) } }, { GROQ_API_KEY: 'g' }, f)).status).toBe(400);
  });

  it('a hanging primary is cut at 1.7 s and the fallback still answers inside the 3 s budget', async () => {
    vi.useFakeTimers();
    try {
      const hang = (_url: string, init: RequestInit) =>
        new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
      const f = vi.fn().mockImplementationOnce(hang).mockImplementationOnce(async () => groqOk('घबराइए मत।'));
      const p = handleChat(body, { GROQ_API_KEY: 'g' }, f);
      await vi.advanceTimersByTimeAsync(FIRST_ATTEMPT_MS - 1);
      expect(f).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      const r = await p;
      expect(r.body).toMatchObject({ reply: 'घबराइए मत।', provider: 'groq:llama-3.3-70b-versatile' });
      expect(FIRST_ATTEMPT_MS).toBe(1700);
      expect(TOTAL_BUDGET_MS).toBe(3000);

      // Everything hangs: the whole request ends by the budget with a 503 (scripted reply in the app).
      const all = vi.fn().mockImplementation(hang);
      const q = handleChat(body, { GROQ_API_KEY: 'g', GEMINI_API_KEY: 'k' }, all);
      await vi.advanceTimersByTimeAsync(TOTAL_BUDGET_MS);
      expect(await q).toMatchObject({ status: 503, body: { reply: null, reason: expect.stringContaining('timeout') } });
      expect(all.mock.calls.length).toBeLessThanOrEqual(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('prompts ask for human replies, not filler', () => {
  it('answer first, no generic openers, short', async () => {
    const { SYSTEM_PROMPT, EMT_PROMPT, ER_PROMPT } = await import('../chat');
    expect(SYSTEM_PROMPT).toContain('the FIRST words of your reply are the answer');
    expect(SYSTEM_PROMPT).toContain('NEVER open with filler');
    expect(SYSTEM_PROMPT).toMatch(/कितनी देर में आ रही है\?" -> "एम्बुलेंस/);
    for (const p of [EMT_PROMPT, ER_PROMPT]) expect(p).toContain('SOUND HUMAN: the first words answer the question');
  });
});
