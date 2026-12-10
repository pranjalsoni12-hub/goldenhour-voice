import { lazy, Suspense, useEffect } from 'react';
import { BystanderView } from './components/bystander/BystanderView';
import { EmtDashboard } from './components/emt/EmtDashboard';
import { ErTraumaBay } from './components/er/ErTraumaBay';
import { HubView } from './components/hub/HubView';
import { DispatchAlertBanner } from './components/DispatchAlertBanner';
import { IncomingCallOverlay } from './components/IncomingCallOverlay';
import { LiveTrackerView } from './components/LiveTrackerView';
import { TopBar } from './components/TopBar';
import { EnginesProvider, useEngines } from './hooks/useEngines';
import { StoreProvider, useStore } from './state/store';

/** Loaded on demand: the evaluation harness never weighs on the clinical screens. */
const EvalDashboard = lazy(() => import('./components/EvalDashboard'));

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));

function Shell() {
  const { local, handle } = useStore();
  const { toggleInspector, closeInspector } = useEngines();

  // Shift+E toggles the Eval Inspector; Escape closes it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.shiftKey && (e.key === 'E' || e.key === 'e')) {
        e.preventDefault();
        toggleInspector();
      } else if (e.key === 'Escape' && local.inspector) closeInspector();
      else if (e.key === 'Escape' && local.tracker) handle.setLocal({ tracker: false });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleInspector, closeInspector, local.inspector, local.tracker, handle]);

  return (
    <div className="flex h-dvh flex-col bg-slate-100 text-slate-900">
      <TopBar />
      <div className="relative min-h-0 flex-1">
        <main className="absolute inset-0 overflow-y-auto" aria-hidden={local.inspector || undefined}>
          {(local.view === 'emt' || local.view === 'er') && <DispatchAlertBanner />}
          {local.view === 'bystander' ? <BystanderView /> : local.view === 'emt' ? <EmtDashboard /> : local.view === 'hub' ? <HubView /> : <ErTraumaBay />}
        </main>
        {local.tracker && !local.inspector && <LiveTrackerView />}
        {local.inspector && (
          <Suspense fallback={<div className="absolute inset-0 z-40 bg-[#0b0e14]" />}>
            <EvalDashboard />
          </Suspense>
        )}
      </div>
      <IncomingCallOverlay />
    </div>
  );
}

export default function App() {
  return (
    <StoreProvider>
      <EnginesProvider>
        <Shell />
      </EnginesProvider>
    </StoreProvider>
  );
}
