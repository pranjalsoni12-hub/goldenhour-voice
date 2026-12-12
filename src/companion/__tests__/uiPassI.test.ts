import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mediaView, voiceCaptions } from '../companionView';
import { BystanderEngine } from '../../engine/bystanderEngine';
import { StoreCore } from '../../state/storeCore';

/**
 * Pass I - Tab 1 split: a keypad phone gets audio CPR only (no visual CPR screen - the caller has
 * no screen); a smartphone gets the compact Live Companion (captions strip, 1-tap GPS / photo,
 * tracker, CPR guide only while CPR runs). An approximate fallback point is never shown as a
 * shared pin (the badge said "approx." while a pin card sat next to it).
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('Smartphone Live Companion', () => {
  it('an approximate fallback point is not a shared pin; "Share GPS pin" shares one', async () => {
    const store = new StoreCore(() => undefined);
    const b = new BystanderEngine(store);
    void b.start({ demo: true }); // the scripted demo has only the approximate corridor
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getState().gps?.source).toBe('fallback');
    expect(mediaView(store.getState()).some((e) => e.message.kind === 'gps')).toBe(false);
    b.shareLocation();
    expect(store.getState().gps?.source).toBe('demo');
    expect(mediaView(store.getState()).some((e) => e.message.kind === 'gps')).toBe(true);
    b.stopAll();
  });

  it('captions follow the call language: English mode captions the English that is spoken', () => {
    const msgs = [{ id: '1', from: 'bot' as const, kind: 'text' as const, text: 'Ghabraiye mat.', subtitle: 'Don’t panic.', ts: 1 }];
    expect(voiceCaptions(msgs, 'hi', 'hi')[0].text).toBe('Ghabraiye mat.');
    expect(voiceCaptions(msgs, 'hi', 'en')[0].text).toBe('Don’t panic.');
  });

  it('basic phone mid-CPR: no CPR guide card anywhere (audio count only)', async () => {
    const store = new StoreCore(() => undefined);
    const b = new BystanderEngine(store);
    void b.start({ demo: true });
    await vi.advanceTimersByTimeAsync(1000);
    b.setSmartphone(false);
    b.chip('not_breathing');
    expect(store.getState().phase).toBe('cpr');
    expect(store.getState().messages.some((m) => m.kind === 'guide')).toBe(false);
    b.stopAll();
  });
});
