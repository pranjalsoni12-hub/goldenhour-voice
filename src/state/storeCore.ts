import type { LocalState, SharedState } from '../types';
import { makeId } from '../utils/id';
import type { SharedAction, SharedActionBody } from './actions';
import { createInitialState, reducer } from './reducer';
import { mirrorDemoFallbacks } from '../demo/fallbackSwitches';
import { loadQueue, loadSnapshot, saveQueue, saveSnapshot, STALE_SNAPSHOT_MS, SyncBus, TAB_ID, type SyncEnvelope } from './sync';

export interface StoreHandle {
  getState(): SharedState;
  getLocal(): LocalState;
  dispatch(action: SharedActionBody): void;
  setLocal(patch: Partial<LocalState>): void;
  subscribe(listener: (action: SharedAction) => void): () => void;
  /** Per-tab UI state changes (view switches, toggles) - never synced. */
  subscribeLocal(listener: (next: LocalState, prev: LocalState) => void): () => void;
}

/**
 * Framework-free store. State lives in a plain field and is updated
 * synchronously, so engines can dispatch and immediately read fresh state.
 *
 * Sync model:
 *  - online:  every local action is broadcast on BroadcastChannel('goldenhour-sync')
 *  - offline (simulated or navigator.onLine === false): actions queue in
 *    localStorage ("Queued" badge) and flush automatically when back online
 *  - on mount: hydrate from the localStorage snapshot, then send REQUEST_SYNC;
 *    any tab holding a live case replies with a full SNAPSHOT.
 */
/** `incoming` is a different, earlier case than the live one in `current`. */
export function isOlderCase(incoming: SharedState, current: SharedState): boolean {
  return (
    current.started &&
    incoming.caseId !== current.caseId &&
    (incoming.crashTime ?? 0) < (current.crashTime ?? 0)
  );
}

export class StoreCore implements StoreHandle {
  /** Identity of this tab on the channel. */
  readonly tabId: string;
  private state: SharedState;
  private local: LocalState;
  private applied = new Set<string>();
  private actionListeners = new Set<(a: SharedAction) => void>();
  private localListeners = new Set<(next: LocalState, prev: LocalState) => void>();
  private bus: SyncBus | null = null;
  private onChange: () => void;

  /** Ephemeral stores (evaluation runs) never read or write the shared snapshot / offline queue. */
  private ephemeral: boolean;

  constructor(onChange: () => void, tabId: string = TAB_ID, opts: { ephemeral?: boolean } = {}) {
    this.onChange = onChange;
    this.tabId = tabId;
    this.ephemeral = Boolean(opts.ephemeral);
    // Merge over a fresh state so snapshots saved by an older build gain new fields.
    const saved = this.ephemeral ? null : loadSnapshot();
    this.state = saved ? { ...createInitialState(), ...saved } : createInitialState();
    mirrorDemoFallbacks(this.state.demoFallbacks);
    this.local = {
      view: 'bystander',
      simulateBlurry: false,
      simulateOffline: false,
      online: this.ephemeral || typeof navigator === 'undefined' ? true : navigator.onLine,
      queued: this.ephemeral ? 0 : loadQueue().length,
      demo: null,
      highNoise: false,
      noiseTest: false,
      dismissedCallAt: null,
      // First load rings the 108 call-back on the bystander phone (never during a running case).
      incomingCall: !this.ephemeral,
      dialect: 'hi',
      inspector: false,
      tracker: false,
      erOptions: null,
    };
  }

  // ----- public API (arrow fns: stable references for React + engines) -----

  getState = (): SharedState => this.state;
  getLocal = (): LocalState => this.local;

  dispatch = (body: SharedActionBody): void => {
    const action = { ...body, id: makeId(), at: Date.now() } as SharedAction;
    this.apply(action);
    if (this.ephemeral) return;
    if (this.isOffline()) {
      const queue = loadQueue();
      queue.push(action);
      saveQueue(queue);
      this.local = { ...this.local, queued: queue.length };
      this.onChange();
    } else {
      this.bus?.post({ kind: 'ACTION', from: this.tabId, action });
    }
  };

  setLocal = (patch: Partial<LocalState>): void => {
    const wasOffline = this.isOffline();
    const prev = this.local;
    this.local = { ...this.local, ...patch };
    if (wasOffline && !this.isOffline() && !this.ephemeral) this.flush();
    this.localListeners.forEach((l) => l(this.local, prev));
    this.onChange();
  };

  subscribeLocal = (listener: (next: LocalState, prev: LocalState) => void): (() => void) => {
    this.localListeners.add(listener);
    return () => {
      this.localListeners.delete(listener);
    };
  };

  subscribe = (listener: (a: SharedAction) => void): (() => void) => {
    this.actionListeners.add(listener);
    return () => {
      this.actionListeners.delete(listener);
    };
  };

  isOffline = (): boolean => this.local.simulateOffline || !this.local.online;

  // ----- lifecycle -----

  connect(): void {
    this.bus = new SyncBus((env) => this.onEnvelope(env), this.tabId);
    window.addEventListener('online', this.handleOnline);
    window.addEventListener('offline', this.handleOffline);
    if (!this.isOffline()) {
      this.bus.post({ kind: 'REQUEST_SYNC', from: this.tabId });
      this.flush();
    }
  }

  disconnect(): void {
    window.removeEventListener('online', this.handleOnline);
    window.removeEventListener('offline', this.handleOffline);
    this.bus?.close();
    this.bus = null;
  }

  // ----- internals -----

  private handleOnline = () => this.setLocal({ online: true });
  private handleOffline = () => this.setLocal({ online: false });

  private apply(action: SharedAction) {
    if (this.applied.has(action.id)) return;
    this.applied.add(action.id);
    this.state = reducer(this.state, action);
    mirrorDemoFallbacks(this.state.demoFallbacks);
    if (!this.isOffline() && !this.ephemeral) saveSnapshot(this.state);
    this.actionListeners.forEach((l) => l(action));
    this.onChange();
  }

  private flush() {
    const queue = loadQueue();
    if (queue.length) {
      for (const action of queue) this.bus?.post({ kind: 'ACTION', from: this.tabId, action });
      saveQueue([]);
    }
    saveSnapshot(this.state);
    this.local = { ...this.local, queued: 0 };
    this.onChange();
  }

  private onEnvelope(env: SyncEnvelope) {
    switch (env.kind) {
      case 'ACTION':
        this.apply(env.action);
        break;
      case 'REQUEST_SYNC':
        if (!this.isOffline() && this.state.started) {
          this.bus?.post({ kind: 'SNAPSHOT', from: this.tabId, to: env.from, state: this.state });
        }
        break;
      case 'SNAPSHOT':
        // Never let an older case replace a newer live one started in this tab.
        if (env.to === this.tabId && isOlderCase(env.state, this.state)) break;
        // A tab left open for hours must not hand its stale case (and call timer) to a new tab.
        if (Date.now() - env.state.updatedAt > STALE_SNAPSHOT_MS) break;
        if (env.to === this.tabId && (!this.state.started || env.state.updatedAt > this.state.updatedAt)) {
          this.state = { ...createInitialState(), ...env.state };
          mirrorDemoFallbacks(this.state.demoFallbacks);
          saveSnapshot(this.state);
          this.onChange();
        }
        break;
    }
  }
}
