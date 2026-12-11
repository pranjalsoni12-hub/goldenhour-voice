import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiReplier, AiResult } from '../../ai/chatClient';
import { ignoreReason } from '../../logic/ambient';
import { ignoredTurns, resetIgnoredLog } from '../../logic/ignoredLog';
import { StoreCore } from '../../state/storeCore';
import { BystanderEngine } from '../bystanderEngine';
import { EmtEngine } from '../emtEngine';
import { ErEngine } from '../erEngine';

/**
 * Pass G - the airport recording (2:25 PM): a PA "Final boarding call for IndiGo." became a
 * bystander turn; "So here we go." / "Okay." / "Okay." got "To admit here, say accept patient…"
 * twice and a command menu; a Telugu-script "ఎంబులెన్స్." got "Which hospital should I refer to?".
 */
beforeEach(() => {
  vi.useFakeTimers();
  resetIgnoredLog();
});
afterEach(() => vi.useRealTimers());

const aiSaying = (r: Partial<AiResult>): AiReplier & { calls: number } => {
  const ai = {
    calls: 0,
    status: () => 'on' as const,
    ask: async (): Promise<AiResult> => {
      ai.calls += 1;
      return { reply: '', advanceStep: false, startSteps: false, ...r };
    },
  };
  return ai;
};

describe('deterministic background filter', () => {
  it('PA, travel announcements, other Indic scripts and bare filler are ignored; real speech never is', () => {
    for (const t of ['Good morning everyone, boarding gate 4', 'Final boarding call for IndiGo.', 'Attention please, flight 6E 245 is now boarding', 'ఎంబులెన్స్.', 'ஆம்புலன்ஸ்', 'Okay.', 'So here we go.', 'um', 'Yeah.'])
      expect(ignoreReason(t), t).not.toBeNull();
    for (const t of ['SpO2 90', 'हाँ', 'refer to Electronic City', 'साँस नहीं आ रही', 'Accept patient', 'send the report to the Doctor\'s hub', 'एम्बुलेंस आ गई'])
      expect(ignoreReason(t), t).toBeNull();
    // With a reading awaiting "confirm", "okay" / "ठीक है" is the answer, not filler.
    expect(ignoreReason('Okay.', { pending: true })).toBeNull();
    expect(ignoreReason('ठीक है', { pending: true })).toBeNull();
  });
});

function erSetup(ai?: AiReplier) {
  const store = new StoreCore(() => undefined, 'er-g', { ephemeral: true });
  store.setLocal({ online: true, simulateOffline: false, view: 'er' });
  const er = new ErEngine(store, ai ? { ai } : {});
  store.dispatch({ type: 'START', caseId: 'GH-ER-G' });
  store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury', 'unconscious'] });
  const bots = () => store.getState().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);
  return { store, er, bots };
}

describe('ER: no command menu on chatter', () => {
  it('"So here we go." / "Okay." / "Okay." / Telugu noise: silent, nothing logged as the doctor, Heard muted', async () => {
    const ai = aiSaying({ reply: 'Accepted.', command: 'accept' });
    const { store, er, bots } = erSetup(ai);
    await vi.advanceTimersByTimeAsync(0);
    const before = bots().length;
    const humans = store.getState().transcript.filter((t) => t.speaker === 'er').length;
    for (const t of ['So here we go.', 'Okay.', 'Okay.', 'ఎంబులెన్స్.', 'Good morning everyone, boarding gate 4']) {
      er.handleUtterance(t, 1);
      await vi.advanceTimersByTimeAsync(0);
      expect(er.getSnapshot()).toMatchObject({ lastHeard: t, ignored: true });
    }
    expect(bots().length).toBe(before);
    expect(store.getState().transcript.filter((t) => t.speaker === 'er').length).toBe(humans);
    expect(ai.calls).toBe(0); // dropped before the AI: 0 ms, no tokens
    expect(store.getState().erDecision.acceptedHospitalId).toBeNull();
    expect(ignoredTurns()).toHaveLength(5);
  });

  it('the AI\'s {"ignore": true} on side talk the filter did not know: silence, no state change', async () => {
    const ai = aiSaying({ ignore: true });
    const { store, er, bots } = erSetup(ai);
    await vi.advanceTimersByTimeAsync(0);
    const before = bots().length;
    er.handleUtterance('did you see the match last night', 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(ai.calls).toBe(1);
    expect(bots().length).toBe(before);
    expect(er.getSnapshot().ignored).toBe(true);
    expect(store.getState().destinationId).toBeNull();
  });

  it('the same help line is never spoken twice in a row', async () => {
    const { er, bots } = erSetup();
    await vi.advanceTimersByTimeAsync(0);
    er.handleUtterance('blue green purple', 1);
    er.handleUtterance('blue green purple', 1);
    const menu = bots().filter((b) => /^Say accept, refer/.test(b));
    expect(menu).toHaveLength(1);
    expect(er.getSnapshot().hint).toMatch(/^Say accept, refer/);
  });
});

describe('EMT: filler only matters when something is pending', () => {
  it('"Okay." with nothing pending is ignored; with SpO2 awaiting confirm it confirms', () => {
    const store = new StoreCore(() => undefined);
    store.dispatch({ type: 'START', caseId: 'GH-EMT-G' });
    const emt = new EmtEngine(store);
    emt.handleUtterance('Okay.', 1);
    expect(emt.getSnapshot().ignored).toBe(true);
    emt.handleUtterance('SpO2 90', 1);
    emt.handleUtterance('Okay.', 1);
    expect(store.getState().vitals.spo2).toBe(90);
  });
});

describe('Bystander: a PA announcement is not the caller', () => {
  it('"Final boarding call for IndiGo." posts no bubble and gets no reply', () => {
    const store = new StoreCore(() => undefined);
    store.setLocal({ online: true, simulateOffline: false });
    const b = new BystanderEngine(store);
    void b.start({ demo: true });
    const msgs = store.getState().messages.length;
    b.handleUtterance('Final boarding call for IndiGo.', 0.9);
    expect(store.getState().messages.length).toBe(msgs);
    expect(store.getState().phase).toBe('intake');
    b.stopAll();
  });
});
