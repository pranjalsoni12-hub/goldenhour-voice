import { useStore } from '../state/store';
import { cn } from '../utils/misc';

export function SyncIndicator() {
  const { local } = useStore();
  const offline = local.simulateOffline || !local.online;
  const queued = offline || local.queued > 0;
  const title = offline
    ? `Offline - ${local.queued} update(s) queued in localStorage; auto-sync when back online`
    : 'Live sync across tabs via BroadcastChannel("goldenhour-sync")';

  return (
    <div
      title={title}
      className={cn(
        'flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-semibold ring-1',
        queued ? 'bg-amber-400/15 text-amber-300 ring-amber-400/40' : 'bg-emerald-400/10 text-emerald-300 ring-emerald-400/30',
      )}
    >
      <span className="relative flex h-2.5 w-2.5">
        {!queued && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />}
        <span className={cn('relative inline-flex h-2.5 w-2.5 rounded-full', queued ? 'bg-amber-400' : 'bg-emerald-400')} />
      </span>
      {/* Calm when all is well (the Live Voice pill is the one to watch); loud when queued. */}
      {queued ? `Queued${local.queued ? ` (${local.queued})` : ''}` : <span className="text-[11px]">Sync</span>}
    </div>
  );
}
