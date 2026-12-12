import { useEngines } from '../../hooks/useEngines';
import { PhoneIcon } from '../ui/Icons';

/** Before the call: the phone's dialer with 108 typed in - one green key places the call. */
export function StartScreen() {
  const { startEmergency } = useEngines();
  return (
    <div data-testid="start-screen" className="flex min-h-0 flex-1 flex-col items-center bg-gradient-to-b from-slate-800 via-slate-900 to-black px-6 pb-10 pt-16 text-white">
      <div className="text-[13px] font-medium text-slate-400">Emergency</div>
      <div className="mt-2 text-[56px] font-light tracking-[0.2em]">108</div>
      <p className="mt-2 max-w-[17rem] text-center text-[12.5px] leading-snug text-slate-400">
        Road crash? Call 108. You are protected under the Good Samaritan law (Section 134A).
      </p>
      <div className="mt-auto flex flex-col items-center gap-2">
        <button
          type="button"
          onClick={startEmergency}
          aria-label="Start Live Voice — call 108"
          className="grid h-[4.5rem] w-[4.5rem] place-items-center rounded-full bg-emerald-500 shadow-lg transition hover:brightness-110 active:scale-95"
        >
          <PhoneIcon className="h-8 w-8" />
        </button>
        <span className="text-[12px] font-semibold text-slate-300">Start Live Voice · Call 108</span>
      </div>
    </div>
  );
}
