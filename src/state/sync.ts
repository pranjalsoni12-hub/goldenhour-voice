import type { SharedState } from '../types';
import { makeId } from '../utils/id';
import type { SharedAction } from './actions';

export const CHANNEL_NAME = 'goldenhour-sync';
const STATE_KEY = 'goldenhour-state';
const QUEUE_KEY = 'goldenhour-queue';

/** Default id for this browser tab; used to ignore our own echoes and address snapshots. */
export const TAB_ID = makeId();

export type SyncEnvelope =
  | { kind: 'ACTION'; from: string; action: SharedAction }
  /** Sent by a tab on mount so a late-opened EMT tab gets the live case immediately. */
  | { kind: 'REQUEST_SYNC'; from: string }
  | { kind: 'SNAPSHOT'; from: string; to: string; state: SharedState };

export class SyncBus {
  private channel: BroadcastChannel | null = null;

  constructor(onMessage: (env: SyncEnvelope) => void, tabId: string = TAB_ID) {
    if (typeof BroadcastChannel === 'undefined') return;
    this.channel = new BroadcastChannel(CHANNEL_NAME);
    this.channel.onmessage = (e: MessageEvent<SyncEnvelope>) => {
      const env = e.data;
      if (!env || typeof env !== 'object' || env.from === tabId) return;
      onMessage(env);
    };
  }

  get available(): boolean {
    return this.channel !== null;
  }

  post(env: SyncEnvelope): void {
    try {
      this.channel?.postMessage(env);
    } catch (err) {
      console.warn('[goldenhour-sync] post failed', err);
    }
  }

  close(): void {
    this.channel?.close();
    this.channel = null;
  }
}

// ---------- localStorage persistence (all access guarded) ----------

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** A saved case older than this is a stale session (a call timer once read 7:45:42) - never restored. */
export const STALE_SNAPSHOT_MS = 2 * 60 * 60_000;

/** Latest known case - lets a freshly opened tab hydrate even with no peers. */
export function loadSnapshot(now = Date.now()): SharedState | null {
  const s = readJson<SharedState>(STATE_KEY);
  if (!s || typeof s !== 'object' || !Array.isArray(s.messages)) return null;
  if (typeof s.updatedAt !== 'number' || now - s.updatedAt > STALE_SNAPSHOT_MS) {
    try {
      localStorage.removeItem(STATE_KEY);
    } catch {
      // ignore
    }
    return null;
  }
  return s;
}

export function saveSnapshot(state: SharedState): void {
  if (writeJson(STATE_KEY, state)) return;
  // Quota exceeded (large photos): retry without image payloads.
  writeJson(STATE_KEY, {
    ...state,
    messages: state.messages.map((m) => (m.imageUrl ? { ...m, imageUrl: undefined } : m)),
  });
}

/** Offline queue of actions (the EMT brief) waiting to be broadcast. */
export function loadQueue(): SharedAction[] {
  const q = readJson<SharedAction[]>(QUEUE_KEY);
  return Array.isArray(q) ? q : [];
}

export function saveQueue(queue: SharedAction[]): void {
  if (queue.length === 0) {
    try {
      localStorage.removeItem(QUEUE_KEY);
    } catch {
      // ignore
    }
    return;
  }
  writeJson(QUEUE_KEY, queue);
}
