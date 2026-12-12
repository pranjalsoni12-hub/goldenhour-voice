import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guideLive, mediaView } from '../companionView';
import { callElapsed } from '../../components/bystander/CallStrip';
import { BystanderEngine } from '../../engine/bystanderEngine';
import { StoreCore } from '../../state/storeCore';
import { loadSnapshot, saveSnapshot, STALE_SNAPSHOT_MS } from '../../state/sync';
import { PRIMARY_VIEWS } from '../../logic/views';

/**
 * Pass H - Tab 1 is ONE 108 call screen. The second phone mirrored every spoken line as WhatsApp
 * bubbles, the CPR guide card stayed after breathing came back and after the handoff, and a
 * stale session's call timer read 7:45:42.
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  const store = new StoreCore(() => undefined);
  const bystander = new BystanderEngine(store);
  return { store, bystander };
}

describe('Tab 1: one call screen, WhatsApp Media only', () => {
  it('the tab is "108 Bystander Call"', () => {
    expect(PRIMARY_VIEWS[0]).toEqual({ id: 'bystander', label: '108 Bystander Call', short: '108 Call' });
  });

  it('the media card never carries a spoken line - only pin / photo / tracking / live guide', async () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('khoon beh raha hai', 0.9);
    bystander.chip('not_breathing');
    await vi.advanceTimersByTimeAsync(0);
    const s = store.getState();
    expect(s.messages.some((m) => m.kind === 'text')).toBe(true);
    const media = mediaView(s);
    expect(media.length).toBeGreaterThan(0);
    expect(media.every((e) => e.message.kind !== 'text')).toBe(true);
    expect(media.some((e) => e.message.kind === 'guide' && e.message.guide === 'cpr')).toBe(true);
    bystander.stopAll();
  });

  it('the CPR guide card disappears the moment breathing returns, and every card at handoff', async () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.chip('not_breathing');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().phase).toBe('cpr');
    bystander.reportBreathingReturned();
    await vi.advanceTimersByTimeAsync(0);
    expect(mediaView(store.getState()).some((e) => e.message.guide === 'cpr')).toBe(false);
    store.dispatch({ type: 'HANDOFF', by: 'emt' });
    expect(mediaView(store.getState()).some((e) => e.message.kind === 'guide')).toBe(false);
    bystander.stopAll();
  });

  it('guideLive: bleeding guide until that step is done or could not be done', () => {
    const base = { phase: 'steps' as const, handoffAt: null, bystanderStepStatus: [] };
    expect(guideLive('bleeding', base)).toBe(true);
    expect(guideLive('bleeding', { ...base, bystanderStepStatus: [{ stepId: 'bleeding', status: 'unable' as const, label: 'Bleeding pressure', at: 1 }] })).toBe(false);
    expect(guideLive('cpr', base)).toBe(false);
    expect(guideLive('recovery', { ...base, handoffAt: 5 })).toBe(false);
  });
});

describe('call timer', () => {
  it('freezes at the handoff', () => {
    expect(callElapsed({ crashTime: 1_000, handoffAt: 61_000 }, 9_999_999)).toBe(60_000);
    expect(callElapsed({ crashTime: 1_000, handoffAt: null }, 31_000)).toBe(30_000);
    expect(callElapsed({ crashTime: null, handoffAt: null }, 31_000)).toBe(0);
  });

  it('a saved session older than 2 h is never restored (no 7:45:42 timer)', () => {
    const mem = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    });
    const store = new StoreCore(() => undefined, 'snap', { ephemeral: true });
    store.dispatch({ type: 'START', caseId: 'GH-OLD' });
    const s = store.getState();
    saveSnapshot(s);
    expect(loadSnapshot(s.updatedAt + 60_000)?.caseId).toBe('GH-OLD');
    expect(loadSnapshot(s.updatedAt + STALE_SNAPSHOT_MS + 1)).toBeNull();
    expect(mem.size).toBe(0);
  });
});
