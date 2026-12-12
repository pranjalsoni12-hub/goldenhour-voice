import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiReplier, AiResult } from '../../ai/chatClient';
import { bystanderCallVisible } from '../../logic/callScreens';
import { STEPS } from '../../logic/firstAid';
import { bloodOnlyFromHead, detectFlags, whatsappReply } from '../../logic/keywords';
import { StoreCore } from '../../state/storeCore';
import { BystanderEngine } from '../bystanderEngine';

/** Fixes from the 12:52 live recording (Bystander screen). */
function setup(ai?: AiReplier) {
  const store = new StoreCore(() => undefined);
  store.setLocal({ online: true, simulateOffline: false });
  const bystander = new BystanderEngine(store, { ai });
  return { store, bystander };
}
const stub = (res: Partial<AiResult>): AiReplier => ({
  status: () => 'on',
  ask: vi.fn(async () => ({ reply: 'ठीक है।', advanceStep: false, startSteps: false, ...res }) as AiResult),
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('"not breathing" on the very first try (CPR at once, never bleeding pressure)', () => {
  it('Chrome\'s "साथ नहीं आ रही" mishearing and other variants all mean not breathing', () => {
    for (const t of ['और साथ नहीं आ रही है', 'सांस नहीं आ रही है', 'साँस नहीं चल रही', 'स्वास नहीं आ रही', 'saath nahi aa rahi', 'swas nahi aa rahi', 'breathing nahi hai', 'सांस नहीं ले रहा']) {
      expect(detectFlags(t), t).toContain('not_breathing');
    }
    // A vehicle / person as the subject is not a breathing report.
    expect(detectFlags('एम्बुलेंस साथ नहीं आ रही')).not.toContain('not_breathing');
    expect(detectFlags('कोई साथ नहीं आ रहा')).not.toContain('not_breathing');
  });

  it('starts CPR synchronously, before (and regardless of) the AI', () => {
    const ai = stub({ reply: 'एम्बुलेंस 5 मिनट में पहुँच जाएगी, अभी घाव पर दबाव बनाए रखें।' });
    const { store, bystander } = setup(ai);
    void bystander.start({ demo: true });
    bystander.handleUtterance('और साथ नहीं आ रही है', 0.9);
    expect(store.getState().phase).toBe('cpr');
    expect(store.getState().flags).toContain('not_breathing');
    bystander.stopAll();
  });
});

describe('WhatsApp answer is final', () => {
  it('हाँ है / हां / है / WhatsApp है / मेरे पास व्हाट्सएप है are a yes; नहीं है is a no', () => {
    for (const t of ['हाँ है', 'हां', 'है', 'WhatsApp hai', 'व्हाट्सएप है', 'हाँ, मेरे पास व्हाट्सएप है', 'I have WhatsApp']) expect(whatsappReply(t), t).toBe(true);
    for (const t of ['नहीं है', "I don't have WhatsApp", 'मेरे पास कीपैड फ़ोन है']) expect(whatsappReply(t), t).toBe(false);
  });

  it('the phone question is never asked on the call (the SMS live link replaces it)', async () => {
    const { store, bystander } = setup();
    const run = bystander.start({ demo: true });
    await vi.advanceTimersByTimeAsync(10);
    await run;
    bystander.handleUtterance('सर फटा हुआ है', 0.9);
    bystander.handleUtterance('अब क्या करूं', 0.9);
    expect(store.getState().messages.some((m) => m.lineKey && /askWhatsapp|whatsapp/i.test(m.lineKey))).toBe(false);
    bystander.stopAll();
  });
});

describe('injury first - no step-1 loop', () => {
  it('"सर फटा हुआ है, कान से खून… अब क्या करूं" coaches the head injury at once, then moves on', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('अच्छा अब यह मैं क्या करूं इसका सर फटा हुआ है कान से खून निकल रहा है', 0.9);
    let s = store.getState();
    expect(s.steps[s.stepIndex].id).toBe('head');
    expect(s.flags).toEqual(['suspected_head_injury']);
    expect(s.flags).not.toContain('severe_bleeding');
    const said = s.messages[s.messages.length - 1].text ?? '';
    expect(said).toContain('Sadak se hatkar');
    expect(said).toContain(STEPS.head.roman);
    expect(said).not.toContain(STEPS.safety.roman);
    bystander.handleUtterance('आप क्या करूं', 0.9); // Chrome's "अब क्या करूं"
    s = store.getState();
    expect(s.steps[s.stepIndex].id).toBe('spine');
    const traffic = s.messages.filter((m) => m.text === STEPS.safety.roman);
    expect(traffic).toHaveLength(0); // step 1 never read out word for word
    bystander.stopAll();
  });

  it('an AI "severe bleeding" flag for an ear / nose bleed is dropped (pressing on it is wrong)', async () => {
    expect(bloodOnlyFromHead('कान से खून निकल रहा है')).toBe(true);
    expect(bloodOnlyFromHead('कान से खून और पैर से भी खून बह रहा है')).toBe(false);
    const ai = stub({ flags: ['severe_bleeding'], reply: 'सिर स्थिर रखिए।' });
    const { store, bystander } = setup(ai);
    void bystander.start({ demo: true });
    bystander.handleUtterance('कान से खून निकल रहा है', 0.9);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().flags).not.toContain('severe_bleeding');
    expect(store.getState().steps.map((x) => x.id)).not.toContain('bleeding');
    bystander.stopAll();
  });
});

describe('call screen + GPS', () => {
  it('the 108 call-back rings on first load (bystander only, never during a case)', () => {
    const store = new StoreCore(() => undefined);
    expect(store.getLocal().incomingCall).toBe(true);
    expect(bystanderCallVisible(store.getLocal(), store.getState())).toBe(true);
    expect(bystanderCallVisible({ ...store.getLocal(), view: 'emt' }, store.getState())).toBe(false);
    expect(new StoreCore(() => undefined, 'eval', { ephemeral: true }).getLocal().incomingCall).toBe(false);
  });

  it('a live call never assumes a location: the corridor stays approximate (no pin, no dispatch) until the caller gives one', () => {
    const { store, bystander } = setup();
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition: vi.fn() } });
    void bystander.start();
    expect(store.getState().gps).toMatchObject({ lat: 12.8452, lng: 77.6602, source: 'fallback' });
    expect(store.getState().messages.some((m) => m.kind === 'gps')).toBe(false);
    expect(store.getState().ambulance).toBeNull();
    bystander.stopAll();
    vi.unstubAllGlobals();
  });
});
