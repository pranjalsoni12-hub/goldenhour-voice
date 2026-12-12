import { useEffect, useState } from 'react';
import { alertFromState, alertSpeech, alertSummaryEn } from '../logic/dispatchAlert';
import { dispatchBannerVisible } from '../logic/callScreens';
import { useStore } from '../state/store';
import { cancelSpeech, speak } from '../voice/tts';
import { formatTime } from '../utils/time';

/**
 * The crew's dispatch alert on the EMT / ER screens: a slim, non-blocking banner (never a modal
 * over a dashboard being presented). Play reads the same Hindi alert the Twilio call would.
 */
export function DispatchAlertBanner() {
  const { state, local, handle } = useStore();
  const [playing, setPlaying] = useState(false);
  const visible = dispatchBannerVisible(local, state) && Boolean(state.alertCall);
  const callAt = state.alertCall?.at ?? null;
  // Seen once is enough: it clears itself after 15 s (it sat over the ER header for minutes).
  useEffect(() => {
    if (!visible || playing || callAt === null) return;
    const t = setTimeout(() => handle.setLocal({ dismissedCallAt: callAt }), 15_000);
    return () => clearTimeout(t);
  }, [visible, playing, callAt, handle]);
  if (!visible || !state.alertCall) return null;
  const call = state.alertCall;
  const alert = alertFromState(state);
  const dismiss = () => {
    if (playing) cancelSpeech();
    handle.setLocal({ dismissedCallAt: call.at });
  };
  return (
    <div
      data-testid="dispatch-banner"
      role="status"
      className="mx-auto mt-3 flex max-w-[1400px] flex-wrap items-center gap-x-3 gap-y-1.5 rounded-2xl bg-slate-900 px-3 py-2 text-sm text-white shadow ring-1 ring-red-500/40 sm:mx-4"
    >
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-red-600 text-[11px] font-black">108</span>
      <span className="min-w-0 flex-1">
        <b>Dispatch alert received</b> · {formatTime(call.at)}
        <span className="block truncate text-xs text-slate-300">{alertSummaryEn(alert)}</span>
      </span>
      <button
        type="button"
        data-testid="dispatch-play"
        onClick={() => {
          setPlaying(true);
          void speak(alertSpeech(alert), 'hi-IN', undefined, { role: 'emt' }).finally(() => setPlaying(false));
        }}
        className="rounded-full bg-emerald-500 px-3 py-1 text-xs font-bold hover:brightness-110"
      >
        {playing ? 'Playing…' : '▶ Play'}
      </button>
      <button type="button" onClick={dismiss} aria-label="Dismiss dispatch alert" className="rounded-full px-2 py-1 text-xs text-slate-300 hover:text-white">
        ✕
      </button>
    </div>
  );
}
