export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Tiny className joiner. */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/** Minimal observable used by engines so React can subscribe via useSyncExternalStore. */
export class Emitter<T> {
  protected snap: T;
  private listeners = new Set<() => void>();

  constructor(initial: T) {
    this.snap = initial;
  }

  getSnapshot = (): T => this.snap;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  protected setSnap(patch: Partial<T>): void {
    this.snap = { ...this.snap, ...patch };
    this.listeners.forEach((l) => l());
  }
}
