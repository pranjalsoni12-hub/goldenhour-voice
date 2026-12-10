import { useEngines } from '../hooks/useEngines';
import { PRIMARY_VIEWS } from '../logic/views';
import { useStore } from '../state/store';
import { cn } from '../utils/misc';
import { DemoMenu } from './DemoMenu';
import { MuteButton } from './MuteButton';
import { SyncIndicator } from './SyncIndicator';
import { SunIcon } from './ui/Icons';

export function TopBar() {
  const { state, local, handle } = useStore();
  // Doctor's Hub unread: group activity newer than what this tab last saw on the Hub screen.
  const hubLatest = Math.max(state.hubReport?.sentAt ?? 0, ...state.hubMessages.map((m) => m.at));
  const hubUnread = local.view !== 'hub' && hubLatest > (local.hubSeenAt ?? 0) ? state.hubMessages.filter((m) => m.at > (local.hubSeenAt ?? 0)).length : 0;
  const { closeInspector } = useEngines();
  return (
    <header className="z-30 shrink-0 bg-slate-900 text-white shadow-md">
      <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
        <div className="mr-auto flex items-center gap-2.5">
          <SunIcon className="h-8 w-8" />
          <div>
            <div className="font-semibold leading-tight">GoldenHour Voice</div>
            <div className="text-[11px] font-medium leading-tight text-slate-200">108 Road-Accident Voice Helper · Live Ambulance &amp; ER Sync</div>
          </div>
        </div>

        <nav className="flex flex-wrap rounded-full bg-slate-800 p-1 text-sm" aria-label="View">
          {PRIMARY_VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              aria-pressed={local.view === v.id}
              onClick={() => {
                if (local.inspector) closeInspector();
                handle.setLocal({ view: v.id, tracker: false });
              }}
              className={cn(
                'rounded-full px-3 py-1.5 font-medium transition',
                local.view === v.id ? 'bg-white text-slate-900 shadow' : 'text-slate-300 hover:text-white',
              )}
            >
              {v.label}
              {v.id === 'hub' && hubUnread > 0 && (
                <span data-testid="hub-badge" className="ml-1.5 inline-grid h-5 min-w-5 place-items-center rounded-full bg-emerald-500 px-1 text-[11px] font-bold text-white">
                  {hubUnread}
                </span>
              )}
            </button>
          ))}
        </nav>

        <SyncIndicator />
        <MuteButton />
        {/* AI / voice diagnostics and the Eval Inspector live inside Demo: the header stays clinical. */}
        <DemoMenu />
      </div>
    </header>
  );
}
