import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SharedAction, SharedActionBody } from '../../state/actions';
import { createInitialState, reducer } from '../../state/reducer';
import { AI_CONTEXT_MAX_CHARS, buildAiContext, contextNumbers } from '../aiContext';
import { ASK_TIMEOUT_MS, FAILS_BEFORE_FALLBACK_PILL, HttpAiClient, providerLabel, sanitizeReply, stripFiller } from '../chatClient';
import { bystanderReplyOk, clinicalReplyOk, coachesCpr, groundedVitals, numbersIn } from '../guards';

const jsonRes = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const T0 = 1_800_000_000_000;
let n = 0;
const run = (steps: SharedActionBody[]) => steps.reduce((s, a) => reducer(s, { ...a, id: `c${n++}`, at: T0 } as SharedAction), createInitialState());
const liveCase = () =>
  run([
    { type: 'START', caseId: 'GH-AI' },
    { type: 'LOCK_LOCATION', source: 'spoken_landmark', text: 'Silk Board flyover' }, // located: dispatched
    { type: 'ADD_FLAGS', flags: ['suspected_head_injury', 'unconscious'] },
    { type: 'ADD_SCENE_PHOTO', photo: { id: 'p1', tag: 'scene', dataUrl: 'data:image/png;base64,AA' } },
  ]);

describe('AI client: 3300 ms timeout, steady connection status, role fields', () => {
  it('a slow /api/chat is abandoned at 3300 ms (null); the pill shows the fallback only after 3 in a row', async () => {
    vi.useFakeTimers();
    const rejections: unknown[] = [];
    const onRej = (e: unknown) => rejections.push(e);
    process.on('unhandledRejection', onRej);
    const hang = (_u: string, init: RequestInit) => new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonRes({ enabled: true, aiStatus: 'connected' })).mockImplementation(hang));
    const c = new HttpAiClient();
    const seen: string[] = [];
    c.subscribe(() => seen.push(c.connection()));
    expect(c.connection()).toBe('checking');
    await c.probe();
    expect(c.connection()).toBe('connected');
    for (let i = 1; i <= FAILS_BEFORE_FALLBACK_PILL; i++) {
      const p = c.ask({ utterance: 'x', role: 'bystander', memoryContext: '{}' });
      await vi.advanceTimersByTimeAsync(ASK_TIMEOUT_MS);
      expect(await p).toBeNull();
      expect(c.failureReason()).toBe('client_timeout');
      expect(c.connection()).toBe(i < FAILS_BEFORE_FALLBACK_PILL ? 'connected' : 'fallback'); // one slow turn never flips the pill
    }
    expect(ASK_TIMEOUT_MS).toBe(3300);
    expect(seen.filter((x, i) => x !== seen[i - 1])).toEqual(['connected', 'fallback']);
    process.off('unhandledRejection', onRej);
    expect(rejections).toEqual([]);
  });

  it('{enabled:false} (Docker), HTML (preview) and invalid JSON all mean the scripted fallback', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ enabled: false })));
    const off = new HttpAiClient();
    await off.probe();
    expect(off.connection()).toBe('fallback');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } })));
    const html = new HttpAiClient();
    await html.probe();
    expect(html.connection()).toBe('fallback');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonRes({ enabled: true })).mockImplementation(async () => new Response('{bad', { headers: { 'content-type': 'application/json' } })));
    const bad = new HttpAiClient();
    await bad.probe();
    for (let i = 0; i < FAILS_BEFORE_FALLBACK_PILL; i++) expect(await bad.ask({ utterance: 'x', role: 'er', memoryContext: '{}' })).toBeNull();
    expect(bad.failureReason()).toBe('bad_json');
    expect(bad.connection()).toBe('fallback');
  });

  it('a live reply carries the role fields and names the provider (Groq / Gemini) for the pill', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn()
        .mockResolvedValueOnce(jsonRes({ enabled: true }))
        .mockResolvedValueOnce(jsonRes({ reply: 'ठीक है।', consciousAnswer: false, flags: ['severe_bleeding', 7], intent: 'qa', provider: 'groq:openai/gpt-oss-20b' }))
        .mockResolvedValueOnce(jsonRes({ reply: 'Reading options.', command: 'find', targetHospitalId: 'ecity-trauma', provider: 'gemini:gemini-3.6-flash' })),
    );
    const c = new HttpAiClient();
    await c.probe();
    const req = { utterance: 'x', role: 'bystander' as const, memoryContext: '{}', context: { awaitingConscious: true } };
    expect(await c.ask(req)).toMatchObject({ reply: 'ठीक है।', consciousAnswer: false, flags: ['severe_bleeding'], intent: 'qa' });
    expect(JSON.parse(((vi.mocked(fetch).mock.calls[1] as unknown) as [string, RequestInit])[1].body as string).context).toEqual({ awaitingConscious: true });
    expect([c.connection(), c.provider()]).toEqual(['connected', 'Groq']);
    expect(await c.ask({ ...req, role: 'er' })).toMatchObject({ command: 'find', targetHospitalId: 'ecity-trauma' });
    expect(c.provider()).toBe('Gemini');
    expect(providerLabel(undefined)).toBeNull();
  });
});

describe('filler / sign-off filter (deterministic backstop for every AI reply)', () => {
  it('drops sign-offs and empty openers, keeps the useful part', () => {
    expect(sanitizeReply('Got it, EMT: awaiting your next update.')).toBeNull();
    expect(sanitizeReply('Got it. EMT awaiting your next update.')).toBeNull();
    expect(sanitizeReply('Noted. SpO2 90 saved, still need RR. Let me know if you need anything.')).toBe('SpO2 90 saved, still need RR.');
    expect(sanitizeReply('Got it, collar and suction are ready; BVM is still open.')).toBe('Collar and suction are ready; BVM is still open.');
    expect(sanitizeReply('समझ गई, नोट कर लिया है। एम्बुलेंस 4 मिनट में पहुँचेगी।')).toBe('एम्बुलेंस 4 मिनट में पहुँचेगी।');
    expect(sanitizeReply('समझ गई, नोट कर लिया है।')).toBeNull();
    expect(stripFiller('Standing by.')).toBeNull();
    // Real content that merely starts with a common word stays.
    expect(sanitizeReply('Okay, not keeping him here - divert to Electronic City, 5 minutes more?')).toBe('Not keeping him here - divert to Electronic City, 5 minutes more?');
    expect(sanitizeReply('ठीक है।')).toBe('ठीक है।');
  });
});

describe('live context snapshot', () => {
  it('carries state, live telemetry, hospitals with live minutes, photos and recent turns, within the cap', () => {
    let s = liveCase();
    for (let i = 0; i < 30; i++) s = reducer(s, { type: 'ADD_TRANSCRIPT', entry: { speaker: i % 2 ? 'bot' : 'bystander', text: `turn ${i}` }, id: `t${i}`, at: T0 + i } as SharedAction);
    const ctx = buildAiContext(s, { role: 'er', now: T0 + 60_000, plannedInstruction: 'Say accept or divert.', erOptions: { ids: ['ecity-trauma'], at: T0 } });
    expect(ctx).toMatchObject({ role: 'er', phase: 'intake', destinationId: 'hosur-road-general', erOptions: ['ecity-trauma'], scenePhotos: { count: 1 }, plannedInstruction: 'Say accept or divert.' });
    expect(ctx.capabilityGaps).toEqual(expect.arrayContaining(['Neurosurgery']));
    expect((ctx.ambulance as { toScene: { minutes: number } }).toScene.minutes).toBeGreaterThan(0);
    expect((ctx.hospitals as Array<{ id: string; extraMinutes: number }>).find((h) => h.id === 'ecity-trauma')!.extraMinutes).toBeGreaterThan(0);
    const turns = ctx.recentTurns as Array<{ text: string }>;
    expect(turns.length).toBeLessThanOrEqual(10);
    expect(turns[turns.length - 1].text).toBe('turn 29');
    expect(JSON.stringify(ctx).length).toBeLessThanOrEqual(AI_CONTEXT_MAX_CHARS);
    expect(contextNumbers(ctx).has((ctx.ambulance as { toScene: { minutes: number } }).toScene.minutes)).toBe(true);
  });
});

describe('reply guards (run before anything is spoken)', () => {
  const s = liveCase();
  const ctx = buildAiContext(s, { role: 'bystander', now: T0 + 60_000 });
  const amb = ctx.ambulance as { toScene: { km: number; minutes: number } };
  const g = (utterance = 'एम्बुलेंस कब आएगी?') => ({ utterance, ctx });

  it('bystander: unsafe, Roman, male, over-long and wrong live ETA replies fail; first-aid counts pass', () => {
    expect(bystanderReplyOk(`एम्बुलेंस करीब ${amb.toScene.minutes} मिनट में पहुँच जाएगी।`, g())).toEqual({ ok: true });
    expect(bystanderReplyOk('एम्बुलेंस 3 मिनट में पहुँच जाएगी।', g()).ok).toBe(amb.toScene.minutes >= 2 && amb.toScene.minutes <= 4);
    expect(bystanderReplyOk('एम्बुलेंस 19 मिनट में पहुँचेगी।', g())).toMatchObject({ ok: false, reason: expect.stringMatching(/ambulance number 19/) });
    expect(bystanderReplyOk('धीरे-धीरे छाती दबाइए।', g()).ok).toBe(false);
    expect(bystanderReplyOk('Ghabraiye mat.', g()).ok).toBe(false);
    expect(bystanderReplyOk('मैं सुन रहा हूँ।', g()).ok).toBe(false);
    expect(bystanderReplyOk(`${'घबराइए मत '.repeat(20)}।`, g()).ok).toBe(false);
    expect(bystanderReplyOk('कपड़ा 10 मिनट तक ज़ोर से दबाए रखिए।', g()).ok).toBe(true); // a first-aid count, not an ETA
    expect(bystanderReplyOk('हाँ, 2 साल पुराना फ़ोन भी ठीक है, मैं यहाँ से बताती रहूँगी।', g('मेरा फ़ोन 2 साल पुराना है')).ok).toBe(true);
  });

  it('bystander on a basic phone: any link / picture mention fails; WhatsApp never passes at all', () => {
    const vo = { utterance: 'नहीं', ctx: { ...ctx, smartphone: false } };
    expect(bystanderReplyOk('लिंक पर तरीका दिख रहा है।', vo).ok).toBe(false);
    expect(bystanderReplyOk('ठीक है, मैं फ़ोन पर ही बताती रहूँगी।', vo).ok).toBe(true);
    expect(bystanderReplyOk('लिंक पर तरीका दिख रहा है।', { ...vo, ctx }).ok).toBe(true); // live link open: fine
    expect(bystanderReplyOk('मैंने व्हाट्सऐप पर तरीका भेजा है।', { ...vo, ctx }).ok).toBe(false);
  });

  it('clinical: every number must be in the live context or the utterance', () => {
    const er = buildAiContext(s, { role: 'er', now: T0 + 60_000 });
    const ecity = (er.hospitals as Array<{ id: string; extraMinutes: number }>).find((h) => h.id === 'ecity-trauma')!;
    expect(clinicalReplyOk(`Electronic City Trauma Centre is ${ecity.extraMinutes} more minutes.`, { utterance: 'options?', ctx: er }).ok).toBe(true);
    expect(clinicalReplyOk('SpO2 is 77 now.', { utterance: 'status?', ctx: er })).toMatchObject({ ok: false });
    expect(clinicalReplyOk('Saved SpO2 84 and HR 130.', { utterance: 'SpO2 dropped to 84, pulse 130', ctx: er }).ok).toBe(true);
    expect(clinicalReplyOk('1 scene photo is attached, open it on screen.', { utterance: 'photos?', ctx: er }).ok).toBe(true);
    expect(clinicalReplyOk('मैं देख रहा हूँ।', { utterance: 'x', ctx: er }).ok).toBe(false);
  });

  it('vitals from the model are kept only when the crew said them; CPR coaching is recognised', () => {
    expect(groundedVitals({ spo2: 84, hr: 130, sbp: 90 }, 'SpO2 dropped to eighty four, pulse 130')).toEqual({ spo2: 84, hr: 130 });
    expect(numbersIn('नब्बे और ९५')).toEqual(expect.arrayContaining([95]));
    expect(coachesCpr('छाती के बीच ज़ोर से दबाइए।')).toBe(true);
    expect(coachesCpr('साँस देखिए, सीना ऊपर-नीचे हो रहा है?')).toBe(false);
  });
});
