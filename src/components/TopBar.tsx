import { useStore } from '../state/store';
import type { View } from '../types';
import { cn } from '../utils/misc';
import { DemoMenu } from './DemoMenu';
import { SyncIndicator } from './SyncIndicator';
import { VoiceEngineChip } from './VoiceEngineChip';
import { SunIcon } from './ui/Icons';

const VIEWS: Array<{ id: View; label: string }> = [
  { id: 'bystander', label: 'Bystander WhatsApp' },
  { id: 'emt', label: 'EMT Dashboard' },
  { id: 'er', label: 'ER Trauma Bay' },
];

export function TopBar() {
  const { local, handle } = useStore();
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
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              aria-pressed={local.view === v.id}
              onClick={() => handle.setLocal({ view: v.id })}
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
        <SyncIndicator />
        <DemoMenu />
      </div>
    </header>
  );
}
