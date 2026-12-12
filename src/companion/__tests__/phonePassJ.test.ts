import { describe, expect, it } from 'vitest';
import { createInitialState, reducer } from '../../state/reducer';
import type { SharedActionBody } from '../../state/actions';
import type { SharedState } from '../../types';
import { LINES } from '../../logic/firstAid';
import { voiceCaptions } from '../companionView';
import { audioCprActive, callElapsed, cprModuleVisible, KEYPAD, phoneView, smsBannerVisible, trackerVisible } from '../phoneScreen';

/**
 * Pass J - Tab 1 is ONE phone: the 108 call on a numeric keypad (every caller; the only screen on
 * a basic phone) and, after the SMS link is opened, the 108 Live Browser Companion in the same
 * phone. No WhatsApp anywhere; the tracker only after the location is locked; CPR visuals only
 * while CPR runs and never on a basic phone.
 */
const T0 = 1_765_000_000_000;
let n = 0;
const run = (actions: SharedActionBody[], s: SharedState = createInitialState()) =>
  actions.reduce((acc, a, i) => reducer(acc, { ...a, id: `p${++n}`, at: T0 + i * 1000 } as never), s);
const started = () => run([{ type: 'START', caseId: 'GH-P1' }]);

describe('one phone screen', () => {
  it('the keypad has 1-9, *, 0, # (key 1 = CPR)', () => {
    expect(KEYPAD.map((k) => k.key).join('')).toBe('123456789*0#');
    expect(KEYPAD[0].sub).toBe('CPR');
  });

  it('the SMS banner shows from the call connecting until the link is opened; never on a basic phone', () => {
    const s = started();
    expect(smsBannerVisible(s, false)).toBe(true);
    expect(smsBannerVisible(s, true)).toBe(false); // dismissed
    expect(smsBannerVisible(run([{ type: 'SET_SMARTPHONE', available: true }], s), false)).toBe(false);
    expect(smsBannerVisible(run([{ type: 'SET_DEMO_FALLBACKS', fallbacks: { sarvamDown: false, aiDown: false, noGps: false, basicPhone: true } }], s), false)).toBe(false);
  });

  it('the browser companion opens only after the link; a basic phone (said or forced mid-call) returns to the keypad at once', () => {
    const s = started();
    expect(phoneView(s, 'companion')).toBe('keypad'); // link not opened: the chat never starts
    const link = run([{ type: 'SET_SMARTPHONE', available: true }], s);
    expect(phoneView(link, 'companion')).toBe('companion');
    expect(phoneView(link, 'keypad')).toBe('keypad'); // "← Keypad Call"
    const forced = run([{ type: 'SET_DEMO_FALLBACKS', fallbacks: { sarvamDown: false, aiDown: false, noGps: false, basicPhone: true } }], link);
    expect(phoneView(forced, 'companion')).toBe('keypad');
    // The browser page stays open when the call drops: its Reconnect Call button is reachable.
    expect(phoneView(run([{ type: 'SET_CALL_ENDED', ended: true }], link), 'companion')).toBe('companion');
  });

  it('CPR: the module only while CPR runs and before the handoff, never on a basic phone; the audio count bar never on a basic phone', () => {
    const cpr = run([{ type: 'SET_SMARTPHONE', available: true }, { type: 'SET_PHASE', phase: 'cpr' }], started());
    expect(cprModuleVisible(cpr)).toBe(true);
    expect(audioCprActive(cpr)).toBe(true);
    const basic = run([{ type: 'SET_PHASE', phase: 'cpr' }, { type: 'SET_SMARTPHONE', available: false }], started());
    expect(cprModuleVisible(basic)).toBe(false);
    expect(audioCprActive(basic)).toBe(false); // pure audio on a clean keypad
    expect(cprModuleVisible(run([{ type: 'SET_PHASE', phase: 'monitoring' }], cpr))).toBe(false);
    expect(cprModuleVisible(run([{ type: 'HANDOFF', by: 'emt' }], cpr))).toBe(false);
    expect(cprModuleVisible(run([{ type: 'RESET' }], cpr))).toBe(false);
  });

  it('the ETA tracker only after the location is locked', () => {
    const s = started();
    expect(trackerVisible(s)).toBe(false);
    expect(trackerVisible(run([{ type: 'LOCK_LOCATION', source: 'spoken_landmark', text: 'Silk Board' }], s))).toBe(true);
  });

  it('the call clock freezes at the handoff and when the call ends', () => {
    expect(callElapsed({ crashTime: 1000, handoffAt: null, callEndedAt: 61_000 }, 500_000)).toBe(60_000);
    expect(callElapsed({ crashTime: 1000, handoffAt: 31_000 }, 500_000)).toBe(30_000);
  });
});

describe('captions', () => {
  it('script lines are captioned in Devanagari (what was said), never the romanised copy; English mode in English', () => {
    const msgs = [{ id: 'a', from: 'bot' as const, kind: 'text' as const, text: LINES.askResponse.roman, subtitle: LINES.askResponse.en, lineKey: 'LINES.askResponse', ts: 1 }];
    expect(voiceCaptions(msgs)[0].text).toBe(LINES.askResponse.dev);
    expect(voiceCaptions(msgs, 'bun')[0].text).toBe(LINES.askResponse.bun);
    expect(voiceCaptions(msgs, 'hi', 'en')[0].text).toBe(LINES.askResponse.en);
    const eta = [{ id: 'b', from: 'bot' as const, kind: 'text' as const, text: 'Ambulance ki khabar: abhi 4 km door hai.', dev: 'एम्बुलेंस की खबर: अभी 4 किलोमीटर दूर है।', subtitle: 'Ambulance update', ts: 2 }];
    expect(voiceCaptions(eta)[0].text).toBe('एम्बुलेंस की खबर: अभी 4 किलोमीटर दूर है।'); // generated lines too
  });
});
