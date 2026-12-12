import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GROQ_MODELS, SYSTEM_PROMPT } from '../../../api/chat';
import { LINES } from '../../logic/firstAid';
import { parseGearApplied } from '../../logic/gear';
import { crewQuestionAnswer, RR_EXPLAINED, vitalGlossary } from '../../logic/clinicalQa';
import { isArrivalConfirm, isBasicPhone } from '../../logic/keywords';
import { extractLandmark } from '../../logic/landmarks';
import { locationLocked } from '../../logic/media';
import { parseSpecialistNote } from '../../logic/orders';
import { StoreCore } from '../../state/storeCore';
import { CLOUD_BACKOFF_MS, transientTtsFailure } from '../../voice/tts';
import { BystanderEngine } from '../bystanderEngine';

/**
 * Pass J polish - the small things a live run still caught: paused CPR swallowing the caller,
 * "हो गया, आ गई सांस" handing a CPR call off, a clipped "हनुमान मंदिर", ghost "Give" drug orders,
 * an EMT "what is RR?" answered with "didn't catch a number", and the dead llama tier.
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function call() {
  const store = new StoreCore(() => undefined);
  const b = new BystanderEngine(store);
  void b.start({ demo: true });
  await vi.advanceTimersByTimeAsync(2000);
  const botsEn = () => store.getState().messages.filter((m) => m.from === 'bot').map((m) => m.subtitle ?? m.text ?? '');
  const say = async (t: string, ms = 50) => {
    const n = botsEn().length;
    b.handleUtterance(t, 0.9);
    await vi.advanceTimersByTimeAsync(ms);
    return botsEn().slice(n);
  };
  return { store, b, botsEn, say };
}

async function pausedCall() {
  const c = await call();
  c.b.chip('not_breathing');
  await vi.advanceTimersByTimeAsync(3000);
  await c.say('CPR बंद कर दीजिए');
  expect(c.store.getState().cprPausedAt).not.toBeNull();
  return c;
}

describe('paused CPR never traps the caller', () => {
  it.each(['सीपीआर देना नहीं आता', 'कैसे देते हैं?', 'सिखाइए'])('"%s" -> the one-sentence how-to', async (t) => {
    const { say } = await pausedCall();
    expect(await say(t)).toContain(LINES.cprPausedTeach.en);
    expect(LINES.cprPausedTeach.dev).toContain('कोहनी सीधी रखें');
  });

  it('"क्या आप मुझे सुन पा रही हैं?" is answered while paused', async () => {
    const { say } = await pausedCall();
    expect(await say('क्या आप मुझे सुन पा रही हैं?')).toContain(LINES.hearingOk.en);
  });
});

describe('only explicit ambulance words hand the call off', () => {
  it('"हो गया, आ गई सांस" is never an arrival confirmation', () => {
    for (const t of ['हो गया, आ गई सांस', 'हो गया', 'आ गई सांस', 'done, breathing now']) expect(isArrivalConfirm(t), t).toBe(false);
    for (const t of ['एम्बुलेंस आ गई', 'हाँ पहुँच गई है', 'ambulance arrived', 'हाँ']) expect(isArrivalConfirm(t), t).toBe(true);
  });

  it('after "has it reached you?", "हो गया, आ गई सांस" keeps the call', async () => {
    const { store, b, say } = await call();
    (b as unknown as { liveCall: boolean }).liveCall = true; // a real call: nothing dispatched yet -> "has it reached you?"
    expect(await say('एम्बुलेंस आ गई')).toContain(LINES.arrivalCheck.en);
    await say('हो गया, आ गई सांस');
    expect(store.getState().handoffAt).toBeNull();
  });
});

describe('landmarks', () => {
  it('"हनुमान मंदिर व्हाइट फील्ड के पास" is kept whole (vowel signs are part of a word)', () => {
    expect(extractLandmark('हनुमान मंदिर व्हाइट फील्ड के पास हुआ है')?.text).toBe('हनुमान मंदिर व्हाइट फील्ड');
    expect(extractLandmark('HP petrol pump ke paas')?.text).toBe('HP petrol pump');
  });

  it('a landmark and a basic phone in one sentence: locked, dispatched AND voice-only', async () => {
    expect(isBasicPhone('9 नंबर वाला फोन है')).toBe(true);
    const { store, say } = await call();
    await say('एचएसआर लेआउट में हुई है, 9 नंबर वाला फोन है');
    const s = store.getState();
    expect(locationLocked(s)).toBe(true);
    expect(s.spokenLocation?.text ?? '').toMatch(/HSR Layout/);
    expect(s.ambulance?.dispatchedAt).toBe(s.locationLockedAt);
    expect(s.smartphone).toBe(false);
  });
});

describe('Doctor’s Hub: no ghost drugs, NPO understood', () => {
  it.each(['give advisory', 'give them medicine', 'give painkiller', 'advisory give do', 'give injection', 'give tablet'])('"%s" is never a drug order', (t) => {
    expect(parseSpecialistNote(t).orders).toEqual([]);
  });

  it.each(['not oral', 'no oral medication', 'nothing by mouth', 'keep him NPO'])('"%s" -> No oral medication (NPO)', (t) => {
    expect(parseSpecialistNote(t).dont).toEqual([{ key: 'npo', text: 'No oral medication (NPO)' }]);
  });

  it('real drugs still parse', () => {
    expect(parseSpecialistNote('Give mannitol 20% IV 100 ml').orders.map((o) => o.key)).toContain('mannitol');
  });
});

describe('EMT', () => {
  it.each(['put tourniquet', 'torning laga diya', 'टूर्निकेट लगा दिया'])('"%s" ticks the tourniquet', (t) => {
    expect(parseGearApplied(t)?.items).toContain('Tourniquet');
  });

  it.each(['what is RR', 'RR क्या होता है', 'difference between HR and RR', 'RR ka matlab kya hai'])('"%s" -> what RR means', (t) => {
    expect(vitalGlossary(t)).toBe(RR_EXPLAINED);
  });

  it('a reading is never a glossary question', () => {
    expect(vitalGlossary('RR 28')).toBeNull();
    expect(crewQuestionAnswer('what is RR', { started: true } as never)).toBe(RR_EXPLAINED);
  });
});

describe('AI + voice cleanups', () => {
  it('no dead llama tier; 134A named; the ear rule never "हल्का दबाव डालें"; the closed-link answer', () => {
    expect(GROQ_MODELS).toEqual(['openai/gpt-oss-20b']);
    expect(SYSTEM_PROMPT).toContain('धारा 134A');
    expect(SYSTEM_PROMPT).toContain('NEVER "108 के तहत"');
    expect(SYSTEM_PROMPT).toContain('ज़ोर से दबाव न डालें, सिर्फ़ हल्के से साफ़ कपड़ा रखें');
    expect(SYSTEM_PROMPT).toContain('tap the same 108 link in their SMS inbox again');
  });

  it('TTS: a 429 / 5xx is retried once, a timeout never; one blip pauses Sarvam for 10 s at most', () => {
    for (const r of ['http_429', 'http_503', 'sarvam_http_429', 'sarvam_http_500']) expect(transientTtsFailure(r), r).toBe(true);
    for (const r of ['sarvam_timeout', 'client_timeout', 'no_key', 'sarvam_down_simulated', 'sarvam_http_401']) expect(transientTtsFailure(r), r).toBe(false);
    expect(CLOUD_BACKOFF_MS).toBeLessThanOrEqual(10_000);
  });
});
