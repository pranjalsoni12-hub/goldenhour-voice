import { useEffect } from 'react';
import { useEngines } from '../hooks/useEngines';
import { bystanderCallVisible } from '../logic/callScreens';
import { LINES } from '../logic/firstAid';
import { useStore } from '../state/store';
import { startRingtone, stopRingtone } from '../voice/ringtone';
import { PhoneIcon } from './ui/Icons';

/**
 * The bystander's call start: after Reset Demo the bystander phone rings with the 108
 * GoldenHour Voice call-back. Answer starts the live call (same as "Start Live Voice & Share
 * GPS"); Decline leaves the normal start screen. Only ever on the Bystander screen - the EMT / ER
 * dashboards get a slim dispatch banner instead (DispatchAlertBanner).
 */
export function IncomingCallOverlay() {
  const { state, local, handle } = useStore();
  const { startEmergency } = useEngines();
  const open = bystanderCallVisible(local, state);

  useEffect(() => {
    if (open) startRingtone();
    else stopRingtone();
    return stopRingtone;
  }, [open]);

  if (!open) return null;
  const close = () => {
    stopRingtone();
    handle.setLocal({ incomingCall: false });
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm" role="dialog" aria-label="Incoming call">
      <div className="flex w-[340px] max-w-full flex-col items-center gap-4 rounded-[32px] bg-gradient-to-b from-slate-800 to-slate-950 px-6 pb-8 pt-10 text-center text-white shadow-2xl ring-1 ring-white/10">
        <div className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-400">Incoming call…</div>
        <div className="relative grid h-20 w-20 place-items-center rounded-full bg-red-600 text-3xl font-black shadow-lg">
          <span className="absolute inset-0 animate-ping rounded-full bg-red-500/50" />
          <span className="relative">108</span>
        </div>
        <div>
          <div className="text-xl font-bold">GoldenHour Voice</div>
          <div className="text-sm text-slate-300">108 emergency call-back</div>
        </div>
        <p className="rounded-2xl bg-white/5 px-3 py-2 text-[13px] leading-snug text-slate-200">{LINES.callback.en}</p>
        <div className="mt-2 flex w-full justify-around">
          <button
            type="button"
            onClick={close}
            aria-label="Decline"
            className="grid h-16 w-16 rotate-[135deg] place-items-center rounded-full bg-red-600 shadow-lg hover:brightness-110"
          >
            <PhoneIcon className="h-7 w-7" />
          </button>
          <button
            type="button"
            onClick={() => {
              close();
              startEmergency();
            }}
            aria-label="Answer"
            className="grid h-16 w-16 animate-bounce place-items-center rounded-full bg-emerald-500 shadow-lg hover:brightness-110"
          >
            <PhoneIcon className="h-7 w-7" />
          </button>
        </div>
      </div>
    </div>
  );
}
