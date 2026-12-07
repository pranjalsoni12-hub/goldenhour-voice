import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeId } from '../../utils/id';
import { StoreCore } from '../storeCore';

/**
 * Two StoreCores in one process talk over Node's real BroadcastChannel,
 * standing in for two browser tabs.
 */
const memory = new Map<string, string>();
const memoryStorage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, String(v)),
  removeItem: (k: string) => void memory.delete(k),
  clear: () => memory.clear(),
};

beforeAll(() => {
  const g = globalThis as unknown as { window?: unknown };
  if (!g.window) g.window = { addEventListener: () => undefined, removeEventListener: () => undefined };
  // Shared across both "tabs", like a real browser origin.
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage, configurable: true, writable: true });
});

beforeEach(() => memory.clear());

const flushChannel = () => new Promise((r) => setTimeout(r, 30));
const stores: StoreCore[] = [];

function tab(): StoreCore {
  const s = new StoreCore(() => undefined, makeId()); // each "tab" gets its own id
  s.setLocal({ online: true });
  stores.push(s);
  return s;
}

afterEach(() => {
  stores.splice(0).forEach((s) => s.disconnect());
});

describe('cross-tab sync', () => {
  it('broadcasts actions live between tabs', async () => {
    const a = tab();
    const b = tab();
    a.connect();
    b.connect();
    a.dispatch({ type: 'START', caseId: 'GH-LIVE' });
    a.dispatch({ type: 'ADD_FLAGS', flags: ['severe_bleeding'] });
    await flushChannel();
    expect(b.getState().caseId).toBe('GH-LIVE');
    expect(b.getState().flags).toEqual(['severe_bleeding']);
  });

  it('a late-opened tab gets the live case via REQUEST_SYNC', async () => {
    const bystanderTab = tab();
    bystanderTab.connect();
    bystanderTab.dispatch({ type: 'START', caseId: 'GH-LATE' });
    bystanderTab.dispatch({ type: 'ADD_FLAGS', flags: ['unconscious', 'helmet_on'] });

    memory.clear(); // force the REQUEST_SYNC path (no snapshot to hydrate from)
    const emtTab = tab(); // opened after the emergency started
    expect(emtTab.getState().started).toBe(false);
    emtTab.connect(); // sends REQUEST_SYNC
    await flushChannel();
    expect(emtTab.getState().caseId).toBe('GH-LATE');
    expect(emtTab.getState().flags).toEqual(['unconscious', 'helmet_on']);
  });

  it('a late tab hydrates instantly from the localStorage snapshot', () => {
    const a = tab();
    a.connect();
    a.dispatch({ type: 'START', caseId: 'GH-SNAP' });
    const late = tab();
    expect(late.getState().caseId).toBe('GH-SNAP');
  });

  it('holds actions while offline and delivers them on reconnect', async () => {
    const a = tab();
    const b = tab();
    a.connect();
    b.connect();
    a.dispatch({ type: 'START', caseId: 'GH-OFF' });
    await flushChannel();

    a.setLocal({ simulateOffline: true });
    a.dispatch({ type: 'ADD_FLAGS', flags: ['not_breathing'] });
    await flushChannel();
    expect(b.getState().flags).toEqual([]); // not delivered while offline

    a.setLocal({ simulateOffline: false }); // auto-flush
    await flushChannel();
    expect(b.getState().flags).toEqual(['not_breathing']);
  });
});

describe('snapshot guard', () => {
  it('an older case never replaces a newer live case; the same or a newer case may', async () => {
    const { isOlderCase } = await import('../storeCore');
    const { createInitialState } = await import('../reducer');
    const live = { ...createInitialState(), started: true, caseId: 'NEW', crashTime: 2000 };
    expect(isOlderCase({ ...live, caseId: 'OLD', crashTime: 1000 }, live)).toBe(true);
    expect(isOlderCase({ ...live, caseId: 'NEW', crashTime: 2000, updatedAt: 9 }, live)).toBe(false);
    expect(isOlderCase({ ...live, caseId: 'NEWER', crashTime: 3000 }, live)).toBe(false);
    expect(isOlderCase({ ...live, caseId: 'OLD', crashTime: 1000 }, createInitialState())).toBe(false);
  });
});
