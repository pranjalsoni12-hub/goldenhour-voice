import { useEngines } from '../../hooks/useEngines';
import { useStore } from '../../state/store';
import { formatTime } from '../../utils/time';

/** "Send Report to Doctor's Hub": the live case bundle to the specialists (also by voice). */
export function SendToHubButton() {
  const { state, handle } = useStore();
  const { er } = useEngines();
  if (!state.started) return null;
  const sent = state.hubReport;
  const orders = state.specialistOrders.filter((o) => o.status !== 'superseded').length;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-violet-50 px-3 py-2 ring-1 ring-violet-200">
      <button
        type="button"
        data-testid="send-to-hub"
        onClick={() => er.sendHubReport()}
        className="rounded-full bg-violet-600 px-4 py-2 text-sm font-bold text-white shadow hover:bg-violet-500"
      >
        {sent ? "Send updated report to Doctor's Hub" : "Send Report to Doctor's Hub"}
      </button>
      <span className="text-xs text-violet-900">
        {sent ? `Sent ${formatTime(sent.sentAt)} · ${orders} order${orders === 1 ? '' : 's'} back` : 'Neurosurgery, trauma surgery and ICU specialists · say “send report to Doctor’s Hub”'}
      </span>
      {sent && (
        <button type="button" onClick={() => handle.setLocal({ view: 'hub' })} className="ml-auto text-xs font-semibold text-violet-700 underline">
          Open Doctor's Hub
        </button>
      )}
    </div>
  );
}
