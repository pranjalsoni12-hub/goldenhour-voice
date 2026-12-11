import { useNow } from '../../hooks/useNow';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { formatTime } from '../../utils/time';
import { orderStatusLabel } from './HubView';

const ACK_DUE_MS = 60_000;

/**
 * Doctor's Hub orders on the EMT (mode 'emt': Acknowledge / Started) and the ER (mode 'er',
 * read-only strip). A red do-not-give banner sits on top; conflicting orders say "hold".
 */
export function SpecialistOrdersCard({ mode }: { mode: 'emt' | 'er' }) {
  const { state, handle } = useStore();
  const now = useNow(5000);
  const orders = state.specialistOrders.filter((o) => o.status !== 'superseded');
  if (!state.started || (!orders.length && !state.doNotGive.length)) return null;
  const fresh = orders.filter((o) => o.status === 'new');
  const overdue = fresh.some((o) => now - o.at > ACK_DUE_MS);
  const handedOver = state.ambulance?.status === 'at_hospital';
  return (
    <section
      data-testid={mode === 'emt' ? 'emt-specialist-orders' : 'er-specialist-orders'}
      className={cn('rounded-2xl bg-white p-3 shadow-sm ring-2', mode === 'emt' && overdue ? 'animate-pulse ring-red-500' : 'ring-violet-300')}
    >
      {state.doNotGive.length > 0 && (
        <div data-testid="do-not-give" className="mb-2 rounded-xl bg-red-600 px-3 py-2 text-sm font-bold text-white">
          ⛔ DO NOT GIVE: {state.doNotGive.map((d) => d.text.replace(/^NO /, '')).join(' · ')}
          <span className="block text-[11px] font-medium text-red-100">
            {state.doNotGive[0].by} · {formatTime(state.doNotGive[0].at)}
            {state.doNotGive.every((d) => d.ackAt) && <span data-testid="dont-ack"> · ✓ Acknowledged by EMT · {formatTime(Math.max(...state.doNotGive.map((d) => d.ackAt!)))}</span>}
          </span>
        </div>
      )}
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-bold uppercase tracking-wide text-violet-800">{mode === 'emt' ? "Specialist orders · Doctor's Hub" : "Specialist Hub orders"}</h3>
        {mode === 'emt' && fresh.length > 0 && !handedOver && (
          <button
            type="button"
            data-testid="ack-orders"
            onClick={() => handle.dispatch({ type: 'ORDER_STATUS', ids: null, status: 'acknowledged' })}
            className="rounded-full bg-violet-600 px-3 py-1 text-xs font-bold text-white shadow hover:bg-violet-500"
          >
            Acknowledge
          </button>
        )}
        {mode === 'emt' && handedOver && <span className="text-[11px] font-semibold text-slate-500">Patient handed over — orders now with the ER</span>}
        {mode === 'emt' && overdue && !handedOver && <span className="text-[11px] font-bold text-red-700">Awaiting your acknowledgement</span>}
      </div>
      <ul className="space-y-1.5">
        {orders.map((o) => (
          <li
            key={o.id}
            data-testid="specialist-order"
            data-status={o.status}
            className={cn('flex flex-wrap items-center gap-2 rounded-xl px-3 py-1.5 ring-1', o.status === 'conflict' ? 'bg-amber-50 ring-amber-400' : 'bg-violet-50/60 ring-violet-200')}
          >
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-slate-900">{o.text}</span>
              <span className="text-[11px] text-slate-500">
                {o.by} · {formatTime(o.at)}
                {o.status === 'conflict' && <b className="text-amber-800"> · CONFLICT — hold, Hub confirming</b>}
              </span>
              {o.caution && (
                <span data-testid="order-caution" className="mt-0.5 block w-fit rounded-md bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900">
                  ⚠ {o.caution}
                </span>
              )}
            </span>
            <span
              className={cn(
                'rounded-full px-2 py-0.5 text-[10.5px] font-bold uppercase',
                o.status === 'started' ? 'bg-emerald-600 text-white' : o.status === 'acknowledged' ? 'bg-sky-600 text-white' : o.status === 'conflict' ? 'bg-amber-500 text-white' : 'bg-slate-200 text-slate-700',
              )}
            >
              {mode === 'er' ? orderStatusLabel(o) : o.status === 'started' ? `Started · ${formatTime(o.startedAt!)}` : o.status === 'acknowledged' ? `Acknowledged · ${formatTime(o.ackAt!)}` : o.status}
            </span>
            {mode === 'emt' && !handedOver && (o.status === 'new' || o.status === 'acknowledged') && (
              <button
                type="button"
                onClick={() => handle.dispatch({ type: 'ORDER_STATUS', ids: [o.id], status: 'started' })}
                className="rounded-full bg-emerald-600 px-2.5 py-0.5 text-[11px] font-bold text-white hover:bg-emerald-500"
              >
                Started
              </button>
            )}
          </li>
        ))}
      </ul>
      {mode === 'emt' && <p className="mt-1.5 text-[11px] text-slate-500">Say “orders acknowledged”, “ऑर्डर मिल गया” or “Mannitol started”.</p>}
    </section>
  );
}
