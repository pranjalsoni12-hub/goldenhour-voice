import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiReplier, AiResult } from '../../ai/chatClient';
import { LINES } from '../../logic/firstAid';
import { detectFlags, isAmbulanceEtaQuestion, isCountRequest, isCprUnknown, isPhotoOffer } from '../../logic/keywords';
import { StoreCore } from '../../state/storeCore';
import { BystanderEngine } from '../bystanderEngine';

/**
 * Fixes from the 9:46 PM live recording (Bystander screen):
 *  0:55 "इसके सांस भी नहीं आ रही है" got the ear-bleed step and a breathing question (CPR 35 s late);
 *  1:50 "फिर से नहीं आ रही साँस" got "उसे फिर से देखें, हिलाइए मत" (no CPR restart);
 *  2:05 "मुझे CPR देना नहीं आता" got one sentence (no count); 2:20 "आप गिनती गिनिए" got the
 *  "समझ गई, नोट कर लिया है" filler; the WhatsApp question stayed pinned after a photo was sent.
 */
function setup(ai?: AiReplier) {
  const store = new StoreCore(() => undefined);
  store.setLocal({ online: true, simulateOffline: false });
  const bystander = new BystanderEngine(store, { ai });
  return { store, bystander };
}
const aiStub = (): AiReplier & { calls: number } => {
  const ai = {
    calls: 0,
    status: () => 'on' as const,
    ask: async (): Promise<AiResult> => {
      ai.calls += 1;
      return { reply: 'उसे फिर से देखें, हिलाइए मत।', advanceStep: false, startSteps: false };
    },
  };
  return ai;
};
const bots = (store: StoreCore) => store.getState().messages.filter((m) => m.from === 'bot').map((m) => m.text);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('not breathing, however it is said', () => {
  it('fillers between the words, verb first, re-arrest and English all mean not breathing', () => {
    for (const t of [
      'कान से खून निकल रहा है, इसके सांस भी नहीं आ रही है।',
      'फिर से नहीं आ रही साँस।',
      'सांस फिर रुक गई',
      'saans to bilkul nahi aa rahi',
      'he stopped breathing again',
    ]) expect(detectFlags(t), t).toContain('not_breathing');
    for (const t of ['सांस आ गई', 'हाँ सांस चल रही है', 'सांस ठीक से ले रहा है', 'एम्बुलेंस साथ नहीं आ रही']) expect(detectFlags(t), t).not.toContain('not_breathing');
    expect(isCprUnknown('मुझे CPR देना नहीं आता है।')).toBe(true);
    expect(isCountRequest('आप गिनती गिनिए।')).toBe(true);
    expect(isPhotoOffer('अच्छा, मैं आपको photo भेजूं क्या?')).toBe(true);
    // "कितना time है ambulance को आने में?" is an ETA question (answered from live telemetry, not the AI).
    expect(isAmbulanceEtaQuestion('कितना time है ambulance को आने में?')).toBe(true);
  });

  it('"इसके सांस भी नहीं आ रही" with an ear bleed: CPR at once, with the AI on and never asked', async () => {
    const ai = aiStub();
    const { store, bystander } = setup(ai);
    void bystander.start({ demo: true });
    await vi.advanceTimersByTimeAsync(0);
    const before = ai.calls;
    bystander.handleUtterance('अच्छा मुझे बताइए क्या करें? कान से खून निकल रहा है, इसके सांस भी नहीं आ रही है।', 0.9);
    expect(store.getState().phase).toBe('cpr');
    await vi.advanceTimersByTimeAsync(0);
    expect(ai.calls).toBe(before);
    bystander.stopAll();
  });

  it('re-arrest "फिर से नहीं आ रही साँस" restarts CPR: breathing-back cleared, ER told, card posted again', async () => {
    const ai = aiStub();
    const { store, bystander } = setup(ai);
    void bystander.start({ demo: true });
    bystander.handleUtterance('saans nahi chal rahi', 0.9);
    bystander.reportBreathingReturned();
    expect(store.getState().phase).toBe('monitoring');
    expect(store.getState().flags).toContain('breathing_restored');
    bystander.handleUtterance('फिर से नहीं आ रही साँस।', 0.9);
    const s = store.getState();
    expect(s.phase).toBe('cpr');
    expect(s.breathing).toBe('no');
    expect(s.flags).toContain('not_breathing');
    expect(s.flags).not.toContain('breathing_restored');
    expect(s.erUpdates.some((u) => u.critical && /Re-arrest/.test(u.text))).toBe(true);
    expect(s.messages.filter((m) => m.kind === 'guide' && m.guide === 'cpr')).toHaveLength(2);
    expect(bots(store)).not.toContain('उसे फिर से देखें, हिलाइए मत।');
    bystander.stopAll();
  });
});

describe('CPR by voice for someone who has never done it', () => {
  it('"मुझे CPR देना नहीं आता" starts CPR with the counting intro', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('मुझे CPR देना नहीं आता है।', 0.9);
    expect(store.getState().phase).toBe('cpr');
    expect(LINES.cprIntro.dev).toContain('मैं अभी एक, दो, तीन, चार गिनूँगी');
    bystander.stopAll();
  });

  it('"आप गिनती गिनिए": during CPR the count goes on with a short reply; while breathing, check first', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('saans nahi chal rahi', 0.9);
    bystander.handleUtterance('आप गिनती गिनिए।', 0.9);
    const asides = (bystander as unknown as { cprAsides: Array<{ dev: string }> }).cprAsides.map((l) => l.dev);
    expect(asides).toContain(LINES.cprCountNow.dev);
    bystander.reportBreathingReturned();
    bystander.handleUtterance('आप गिनती गिनिए।', 0.9);
    expect(store.getState().phase).toBe('monitoring');
    expect(store.getState().pendingQuestion).toBe('breathing');
    bystander.stopAll();
  });

  it('no "noted" filler is ever said in monitoring', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('saans nahi chal rahi', 0.9);
    bystander.reportBreathingReturned();
    bystander.handleUtterance('ठीक है', 0.9);
    bystander.handleUtterance('अच्छा', 0.9);
    for (const t of bots(store)) expect(t).not.toMatch(/note kar liya|नोट कर लिया/i);
    bystander.stopAll();
  });
});

describe('photos come only from the SMS live link', () => {
  it('"मैं आपको photo भेजूं क्या?" is told to use "Send Photo" in the link', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('अच्छा, मैं आपको photo भेजूं क्या?', 0.9);
    expect(bots(store)).toContain(LINES.photoOffer.roman);
    bystander.stopAll();
  });

  it('a photo actually sent means the link is open (smartphone)', async () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    await bystander.handlePhoto(null);
    expect(store.getState().smartphone).toBe(true);
    bystander.stopAll();
  });
});

describe('the ambulance reaches the scene (telemetry)', () => {
  it('a live call is told and handed to the crew - never "ambulance aa rahi hai" after it arrived', async () => {
    const { store, bystander } = setup();
    void bystander.start();
    bystander.handleUtterance('सिल्क बोर्ड के पास', 0.9); // the place locks the dispatch
    expect(store.getState().handoffAt).toBeNull();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    const s = store.getState();
    expect(s.handoffAt).not.toBeNull();
    expect(bots(store)).toContain(LINES.ambulanceAtScene.roman);
    bystander.stopAll();
  });
});
