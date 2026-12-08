import { useEffect, useState } from 'react';
import { alertFromState, alertSpeech, alertSummaryEn } from '../logic/dispatchAlert';
import { useNow } from '../hooks/useNow';
import { useStore } from '../state/store';
import { startRingtone, stopRingtone } from '../voice/ringtone';
import { cancelSpeech, speak } from '../voice/tts';
import { PhoneIcon } from './ui/Icons';

/** A simulated call rings for this long before it counts as missed. */
const RING_WINDOW_MS = 120_000;

/**
 * Zero-key / no-signal fallback for the live dispatch-alert call: an incoming-call screen
 * with a ringtone, shown on the EMT / ER screens (the people the alert is for). Answer
 * reads out the same Hindi alert the Twilio call would.
 */
export function IncomingCallOverlay() {
  const { state, local, handle } = useStore();
  const now = useNow(1000);
  const [answered, setAnswered] = useState<number | null>(null);
  const call = state.alertCall;
  const ringing =
    call !== null &&
    call.mode === 'simulated' &&
    local.view !== 'bystander' &&
    !local.inspector &&
    local.dismissedCallAt !== call.at &&
    now - call.at < RING_WINDOW_MS;
  const open = ringing || (answered !== null && call?.at === answered && local.dismissedCallAt !== answered);
  const isRinging = open && answered !== call?.at;

  useEffect(() => {
    if (isRinging) startRingtone();
    else stopRingtone();
    return stopRingtone;
  }, [isRinging]);

  if (!open || !call) return null;
  const alert = alertFromState(state);
  const hangUp = () => {
    cancelSpeech();
    stopRingtone();
    handle.setLocal({ dismissedCallAt: call.at });
    setAnswered(null);
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm" role="dialog" aria-label="Incoming call">
      <div className="flex w-[340px] max-w-full flex-col items-center gap-4 rounded-[32px] bg-gradient-to-b from-slate-800 to-slate-950 px-6 pb-8 pt-10 text-center text-white shadow-2xl ring-1 ring-white/10">
        <div className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-400">
          {isRinging ? 'Incoming call…' : 'On call'}
          {call.trigger === 'fallback' && ' · no signal, in-app'}
        </div>
        <div className="relative grid h-20 w-20 place-items-center rounded-full bg-red-600 text-3xl font-black shadow-lg">
          {isRinging && <span className="absolute inset-0 animate-ping rounded-full bg-red-500/50" />}
          <span className="relative">108</span>
        </div>
        <div>
          <div className="text-xl font-bold">GoldenHour Voice</div>
          <div className="text-sm text-slate-300">Dispatch alert · case {state.caseId ?? '-'}</div>
        </div>
        <p className="rounded-2xl bg-white/5 px-3 py-2 text-[13px] leading-snug text-slate-200">{alertSummaryEn(alert)}</p>
        {!isRinging && <p className="text-[13px] leading-snug text-emerald-200">{alertSpeech(alert)}</p>}
        <div className="mt-2 flex w-full justify-around">
          <button
            type="button"
            onClick={hangUp}
            aria-label={isRinging ? 'Decline' : 'Hang up'}
            className="grid h-16 w-16 rotate-[135deg] place-items-center rounded-full bg-red-600 shadow-lg hover:brightness-110"
          >
            <PhoneIcon className="h-7 w-7" />
          </button>
          {isRinging && (
            <button
              type="button"
              onClick={() => {
                stopRingtone();
                setAnswered(call.at);
                void speak(alertSpeech(alert), 'hi-IN', undefined, { role: 'emt' }); // standard Hindi, no dialect
              }}
              aria-label="Answer"
              className="grid h-16 w-16 animate-bounce place-items-center rounded-full bg-emerald-500 shadow-lg hover:brightness-110"
            >
              <PhoneIcon className="h-7 w-7" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
