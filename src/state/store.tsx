import { createContext, useContext, useEffect, useReducer, useRef, type ReactNode } from 'react';
import type { LocalState, SharedState } from '../types';
import { StoreCore } from './storeCore';

interface StoreContextValue {
  state: SharedState;
  local: LocalState;
  handle: StoreCore;
}

const StoreContext = createContext<StoreContextValue | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [, force] = useReducer((n: number) => n + 1, 0);
  const coreRef = useRef<StoreCore | null>(null);
  if (!coreRef.current) coreRef.current = new StoreCore(force);
  const core = coreRef.current;

  useEffect(() => {
    core.connect();
    return () => core.disconnect();
  }, [core]);

  return (
    <StoreContext.Provider value={{ state: core.getState(), local: core.getLocal(), handle: core }}>
      {children}
    </StoreContext.Provider>
  );
}

export function useStore(): StoreContextValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used inside <StoreProvider>');
  return ctx;
}
