import { useEngines } from '../hooks/useEngines';
import { PRIMARY_VIEWS } from '../logic/views';
import { useStore } from '../state/store';
import { cn } from '../utils/misc';
import { DemoMenu } from './DemoMenu';
import { SyncIndicator } from './SyncIndicator';
import { VoiceEngineChip } from './VoiceEngineChip';
import { AiStatusPill } from './AiStatusPill';
import { SunIcon } from './ui/Icons';

export function TopBar() {
  const { local, handle } = useStore();
  const { toggleInspector, closeInspector } = useEngines();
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
            </button>
          ))}
        </nav>

        <VoiceEngineChip />
        <AiStatusPill />
        <SyncIndicator />
        <DemoMenu />
        {/* Engineering verification layer - deliberately low-contrast and outside the clinical navigation. */}
        <button
          type="button"
          role="switch"
          aria-checked={local.inspector}
          onClick={toggleInspector}
          title="Eval Inspector: zero-key verification of the whole journey (Shift+E)"
          className="inline-flex items-center gap-1.5 rounded-full px-1.5 py-1 text-[11px] font-medium text-slate-400 transition hover:text-slate-200"
        >
          <span className={cn('relative h-3.5 w-6 rounded-full transition', local.inspector ? 'bg-violet-500/80' : 'bg-slate-700')}>
            <span className={cn('absolute top-0.5 h-2.5 w-2.5 rounded-full bg-slate-200 transition-all', local.inspector ? 'left-3' : 'left-0.5')} />
          </span>
          Eval Inspector
        </button>
      </div>
    </header>
  );
}
