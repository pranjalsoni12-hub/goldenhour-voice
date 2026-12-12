import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BystanderEngine } from '../../engine/bystanderEngine';
import { alertFromState, alertSpeech, shouldAutoAlertCall } from '../../logic/dispatchAlert';
import { StoreCore } from '../../state/storeCore';
import type { GuideId } from '../../types';
import { CallCompanion, type CompanionApi } from '../callCompanion';
import { BOT_PREFIX, BYSTANDER_PREFIX, companionView, whatsappText } from '../companionView';

function fakeApi(opts: { call?: boolean; wa?: boolean; callOk?: boolean } = {}) {
  const calls: unknown[] = [];
  const sent: Array<{ text: string; guide?: GuideId }> = [];
  const api: CompanionApi = {
    probe: async () => undefined,
    callEnabled: () => Boolean(opts.call),
    whatsappEnabled: () => Boolean(opts.wa),
    triggerCall: async (a) => {
      calls.push(a);
      return opts.callOk ?? true;
    },
    sendWhatsApp: async (text, guide) => {
      sent.push({ text, guide });
      return true;
    },
  };
  return { api, calls, sent };
}

function setup(api: CompanionApi, owner = true) {
  const store = new StoreCore(() => undefined);
  const bystander = new BystanderEngine(store);
  const companion = new CallCompanion(store, api, () => owner && bystander.ownsCase);
  return { store, bystander, companion };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('sole-sender WhatsApp companion feed', () => {
  it('every entry is incoming from GoldenHour Voice; bystander words are relayed with "मददगार:"', () => {
    const { store, bystander } = setup(fakeApi().api);
    void bystander.start({ demo: true });
    bystander.handleUtterance('bhaiya khoon beh raha hai', 0.9);
    void bystander.handlePhoto(null);
    bystander.quickReply(true);
    const view = companionView(store.getState().messages);
    expect(view.length).toBeGreaterThan(3);
    expect(view.every((e) => e.incoming && e.sender === 'GoldenHour Voice')).toBe(true);
    const relayed = view.filter((e) => e.message.from === 'bystander' && e.message.kind === 'text');
    expect(relayed.length).toBeGreaterThan(0);
    expect(relayed.every((e) => e.speaker === 'bystander' && e.prefix === 'मददगार:')).toBe(true);
    expect(view.filter((e) => e.message.from === 'bot').every((e) => e.prefix === BOT_PREFIX)).toBe(true);
    // The GPS pin is shared by the app itself.
    expect(view.find((e) => e.message.kind === 'gps')?.prefix).toBe(BOT_PREFIX);
    bystander.stopAll();
  });

  it('English label mode and EMT photos', () => {
    const msgs = [
      { id: '1', from: 'bystander' as const, kind: 'text' as const, text: 'help', ts: 1 },
      { id: '2', from: 'emt' as const, kind: 'photo' as const, imageUrl: 'x', ts: 2 },
    ];
    const view = companionView(msgs, 'en');
    expect(view).toHaveLength(1); // clinical EMT photos never reach the bystander's chat
    expect(view[0].prefix).toBe(BYSTANDER_PREFIX.en);
    expect(whatsappText(view[0])).toBe('Bystander: help');
  });
});

describe('live dispatch-alert call', () => {
  it('no keys: first critical flag rings the in-app simulation once per case', () => {
    const { api, calls } = fakeApi();
    const { store, bystander } = setup(api);
    void bystander.start({ demo: true });
    expect(store.getState().alertCall).toBeNull();
    bystander.handleUtterance('saans nahi chal rahi', 0.9);
    const first = store.getState().alertCall;
    expect(first).toMatchObject({ mode: 'simulated', trigger: 'auto' });
    bystander.chip('bleeding');
    expect(store.getState().alertCall).toBe(first); // no second automatic call
    expect(calls).toHaveLength(0);
    bystander.stopAll();
  });

  it('Twilio configured: places the call with the live alert (location, injury, CPR)', async () => {
    const { api, calls } = fakeApi({ call: true });
    const { store, bystander } = setup(api);
    void bystander.start({ demo: true });
    bystander.handleUtterance('sir mein chot hai aur saans nahi chal rahi', 0.9);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().alertCall).toMatchObject({ mode: 'twilio', trigger: 'auto' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ cpr: true, flags: expect.arrayContaining(['not_breathing', 'suspected_head_injury']) });
    bystander.stopAll();
  });

  it('Twilio failure (no signal) falls back to the in-app incoming call', async () => {
    const { api } = fakeApi({ call: true, callOk: false });
    const { store, bystander } = setup(api);
    void bystander.start({ demo: true });
    bystander.chip('not_breathing');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().alertCall).toMatchObject({ mode: 'simulated', trigger: 'fallback' });
    bystander.stopAll();
  });

  it('only the tab that owns the case auto-calls; "Start Live Call" works from any tab', () => {
    const { api } = fakeApi();
    const { store, bystander, companion } = setup(api, false);
    void bystander.start({ demo: true });
    bystander.chip('not_breathing');
    expect(store.getState().alertCall).toBeNull();
    companion.startLiveCall();
    expect(store.getState().alertCall).toMatchObject({ mode: 'simulated', trigger: 'manual' });
    bystander.stopAll();
  });

  it('auto trigger rules and the spoken alert', () => {
    const base: Parameters<typeof shouldAutoAlertCall>[0] = { started: true, handoffAt: null, alertCall: null, flags: [], erAlert: null };
    expect(shouldAutoAlertCall(base)).toBe(false);
    expect(shouldAutoAlertCall({ ...base, flags: ['severe_bleeding'] })).toBe(true);
    expect(shouldAutoAlertCall({ ...base, flags: ['not_breathing'], handoffAt: 1 })).toBe(false);
    const speech = alertSpeech(
      alertFromState({ caseId: 'GH-1', gps: { lat: 12.9, lng: 77.6, accuracy: null, source: 'fallback', ts: 0 }, flags: ['unconscious'], phase: 'monitoring', breathing: 'yes' }),
    );
    expect(speech).toContain('बेहोश');
    expect(speech).not.toMatch(/[A-Za-z]/);
  });
});

describe('real WhatsApp mirror (Twilio sandbox)', () => {
  it('forwards media only (pin, guide, tracking) - never a spoken line of the call - once each', async () => {
    const { api, sent } = fakeApi({ wa: true });
    const { bystander } = setup(api);
    void bystander.start({ demo: true });
    bystander.handleUtterance('khoon beh raha hai', 0.9);
    await vi.advanceTimersByTimeAsync(0);
    const texts = sent.map((s) => s.text);
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.every((t) => /^GoldenHour Voice: (?:📍|🎬|🚑|📷)/.test(t))).toBe(true);
    expect(texts).not.toContain('मददगार: khoon beh raha hai');
    expect(texts.some((t) => t.startsWith('GoldenHour Voice: 📍'))).toBe(true);
    expect(new Set(texts).size).toBe(texts.length);
    bystander.stopAll();
  });

  it('stays silent when the sandbox is not configured', async () => {
    const { api, sent } = fakeApi();
    const { bystander } = setup(api);
    void bystander.start({ demo: true });
    bystander.handleUtterance('khoon beh raha hai', 0.9);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(0);
    bystander.stopAll();
  });
});

describe('guide clips in the WhatsApp mirror', () => {
  it('a CPR guide is forwarded with its guide id (MediaUrl added server-side)', async () => {
    const { api, sent } = fakeApi({ wa: true });
    const { bystander } = setup(api);
    void bystander.start({ demo: true });
    bystander.chip('not_breathing');
    await vi.advanceTimersByTimeAsync(0);
    const g = sent.find((s) => s.guide === 'cpr');
    expect(g?.text.startsWith('GoldenHour Voice: 🎬 सीपीआर गाइड')).toBe(true);
    bystander.stopAll();
  });
});
