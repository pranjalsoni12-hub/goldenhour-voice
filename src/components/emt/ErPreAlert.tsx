import { useEngines } from '../../hooks/useEngines';
import { useNow } from '../../hooks/useNow';
import { useStore } from '../../state/store';
import { formatTime } from '../../utils/time';

/** Red "ER Pre-Alert" button until sent; then a green "Sent · Trauma Bay Notified" pill with ETA controls. */
export function ErPreAlert() {
  const { state } = useStore();
  const { emt } = useEngines();
  const now = useNow(1000);
  const alert = state.erAlert;

  if (!alert) {
    return (
      <div className="flex items-center gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-red-50 px-3 py-1.5 text-xs font-bold text-red-700 ring-1 ring-red-200">
          <span className="h-2 w-2 rounded-full bg-red-500" />
          ER not alerted
        </span>
        <button
          type="button"
          disabled={!state.started}
          onClick={() => emt.sendErAlert()}
          className="rounded-xl bg-red-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-red-700 disabled:opacity-40"
        >
          ER Pre-Alert
        </button>
      </div>
    );
  }

  const etaLeft = alert.etaAt - now;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span
        className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white shadow-sm"
        title={alert.reasons.join(' · ')}
      >
        <span className="relative flex h-2 w-2">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white opacity-70" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-white" />
        </span>
        ER Pre-Alert Sent · Trauma Bay Notified
      </span>
      <span className="text-[11px] text-slate-500">
        {alert.mode === 'auto' ? 'Auto' : 'Manual'} {formatTime(alert.sentAt)} · ETA {etaLeft > 0 ? `~${Math.ceil(etaLeft / 60_000)} min` : 'due'}
      </span>
      {!state.ambulance && (
      <span className="inline-flex overflow-hidden rounded-lg ring-1 ring-slate-200">
        <button type="button" onClick={() => emt.adjustEta(-5)} className="px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100">
          −5m
        </button>
        <button type="button" onClick={() => emt.adjustEta(5)} className="border-l border-slate-200 px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100">
          +5m
        </button>
      </span>
      )}
    </div>
  );
}
