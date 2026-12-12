import { useEngines } from '../hooks/useEngines';
import { PRIMARY_VIEWS } from '../logic/views';
import { useStore } from '../state/store';
import { cn } from '../utils/misc';
import { DemoMenu } from './DemoMenu';
import { LiveVoicePill } from './LiveVoicePill';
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
      <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
        <div className="mr-auto flex min-w-0 items-center gap-2.5">
          <SunIcon className="h-8 w-8 shrink-0" />
          <div className="min-w-0">
            <div className="font-semibold leading-tight">GoldenHour Voice</div>
            <div className="hidden text-[11px] font-medium leading-tight text-slate-300 2xl:block">108 Road-Accident Voice Helper · Live Ambulance &amp; ER Sync</div>
          </div>
          {/* Presenter mute sits with the brand - well away from Demo ▾ (a live test hit it by accident). */}
          <MuteButton />
        </div>

        {/* One row everywhere: on a phone the tabs scroll sideways inside the bar (never the page). */}
        <nav className="flex w-full flex-nowrap overflow-x-auto rounded-full bg-slate-800 p-1 text-[13px] sm:w-auto sm:text-sm" aria-label="View">
          {PRIMARY_VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              aria-pressed={local.view === v.id}
              aria-label={v.label}
              onClick={() => {
                if (local.inspector) closeInspector();
                handle.setLocal({ view: v.id, tracker: false });
              }}
              className={cn(
                'shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 font-medium transition',
                local.view === v.id ? 'bg-white text-slate-900 shadow' : 'text-slate-300 hover:text-white',
              )}
            >
              <span className="hidden sm:inline">{v.label}</span>
              <span className="sm:hidden">{v.short}</span>
              {v.id === 'hub' && hubUnread > 0 && (
                <span data-testid="hub-badge" className="ml-1.5 inline-grid h-5 min-w-5 place-items-center rounded-full bg-emerald-500 px-1 text-[11px] font-bold text-white">
                  {hubUnread}
                </span>
              )}
            </button>
          ))}
        </nav>

        <LiveVoicePill />
        <SyncIndicator />
        {/* AI / voice diagnostics and the Eval Inspector live inside Demo: the header stays clinical. */}
        <DemoMenu />
      </div>
    </header>
  );
}
