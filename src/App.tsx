import { BystanderView } from './components/bystander/BystanderView';
import { EmtDashboard } from './components/emt/EmtDashboard';
import { ErTraumaBay } from './components/er/ErTraumaBay';
import { IncomingCallOverlay } from './components/IncomingCallOverlay';
import { TopBar } from './components/TopBar';
import { EnginesProvider } from './hooks/useEngines';
import { StoreProvider, useStore } from './state/store';

function Shell() {
  const { local } = useStore();
  return (
    <div className="flex h-dvh flex-col bg-slate-100 text-slate-900">
      <TopBar />
      <main className="min-h-0 flex-1 overflow-y-auto">
        {local.view === 'bystander' ? <BystanderView /> : local.view === 'emt' ? <EmtDashboard /> : <ErTraumaBay />}
      </main>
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
