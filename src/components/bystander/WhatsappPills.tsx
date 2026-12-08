import { useEngines } from '../../hooks/useEngines';
import { useStore } from '../../state/store';

/**
 * "क्या आपके पास WhatsApp है?" - quick Yes / No answer under the pinned card, shown until the
 * bystander answers (by voice or here). "No" switches the call to voice-only coaching.
 */
export function WhatsappPills() {
  const { state } = useStore();
  const { bystander } = useEngines();
  if (!state.started || state.handoffAt !== null || state.whatsappAvailable !== null) return null;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-black/5 bg-white/90 px-3 py-1.5" data-testid="whatsapp-check">
      <span className="min-w-0 flex-1 text-[12.5px] font-semibold text-slate-700">क्या आपके पास WhatsApp है?</span>
      <span className="flex gap-1.5">
        <button
          type="button"
          data-testid="whatsapp-pill-yes"
          onClick={() => bystander.setWhatsapp(true)}
          className="rounded-full bg-wa-green px-3 py-1 text-[12px] font-bold text-white shadow-sm hover:brightness-105"
        >
          WhatsApp: Yes
        </button>
        <button
          type="button"
          data-testid="whatsapp-pill-no"
          onClick={() => bystander.setWhatsapp(false)}
          className="rounded-full bg-slate-700 px-3 py-1 text-[12px] font-bold text-white shadow-sm hover:bg-slate-600"
        >
          No
        </button>
      </span>
    </div>
  );
}
