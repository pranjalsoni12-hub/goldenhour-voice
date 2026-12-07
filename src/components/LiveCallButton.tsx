import { useEngines } from '../hooks/useEngines';
import { useStore } from '../state/store';
import { formatTime } from '../utils/time';

/** "Start Live Call": dispatch-alert call via Twilio when configured, else the in-app simulation. */
export function LiveCallButton() {
  const { state } = useStore();
  const { companion } = useEngines();
  const call = state.alertCall;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={!state.started}
        onClick={() => companion.startLiveCall()}
        className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-3.5 py-1.5 text-sm font-bold text-white shadow hover:bg-emerald-500 disabled:opacity-40"
      >
        📞 Start Live Call
      </button>
      {call && (
        <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">
          {call.mode === 'twilio' ? 'Call placed via Twilio' : 'Simulated incoming call'} · {call.trigger} · {formatTime(call.at)}
        </span>
      )}
    </div>
  );
}
