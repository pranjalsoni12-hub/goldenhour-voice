import { LIVE_LINK } from '../../companion/phoneScreen';

/**
 * The SMS a smartphone caller gets as the call connects: one tap opens the 108 Live Browser
 * Companion in the same phone (no app, no WhatsApp). Dismissible; never on a basic phone.
 */
export function SmsBanner({ onOpen, onDismiss }: { onOpen: () => void; onDismiss: () => void }) {
  return (
    <div data-testid="sms-banner" role="status" className="absolute inset-x-2 top-2 z-20 rounded-2xl bg-white/95 px-3 py-2.5 text-slate-900 shadow-xl ring-1 ring-black/10 backdrop-blur">
      <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500">
        <span className="flex items-center gap-1.5">
          <span className="grid h-4 w-4 place-items-center rounded bg-emerald-500 text-[9px] font-black text-white">✉</span>
          SMS · 108 Emergency
        </span>
        <button type="button" aria-label="Dismiss SMS" onClick={onDismiss} className="rounded px-1 text-slate-400 hover:text-slate-700">
          ✕
        </button>
      </div>
      <p className="mt-1 text-[13px] leading-snug">
        Open live link — <span className="font-semibold text-emerald-700">{LIVE_LINK}</span>
      </p>
      <p className="text-[11.5px] text-slate-500">Send your location, a photo or a video. The call stays on.</p>
      <button
        type="button"
        data-testid="open-link"
        onClick={onOpen}
        className="mt-2 w-full rounded-full bg-emerald-600 py-1.5 text-[13px] font-bold text-white shadow-sm hover:bg-emerald-500"
      >
        Open Link
      </button>
    </div>
  );
}
