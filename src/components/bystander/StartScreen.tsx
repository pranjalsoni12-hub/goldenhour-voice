import { useEngines, useMicState } from '../../hooks/useEngines';
import { useNow } from '../../hooks/useNow';
import { LINES } from '../../logic/firstAid';
import { formatTime } from '../../utils/time';
import { MicIcon, PinIcon } from '../ui/Icons';

/**
 * Pre-start state: looks like the WhatsApp chat the bystander receives right
 * after their 108 call - an incoming bot message plus a native green action.
 */
export function StartScreen() {
  const { startEmergency, bystander } = useEngines();
  const mic = useMicState(bystander);
  const now = useNow(30_000);

  return (
    <div className="wa-pattern flex min-h-0 flex-1 flex-col overflow-y-auto px-2.5 py-3">
      <div className="mx-auto w-fit rounded-md bg-white/90 px-2.5 py-0.5 text-[11px] font-medium text-slate-500 shadow-sm">TODAY</div>
      <div className="mx-auto mt-1.5 max-w-[88%] rounded-md bg-amber-50 px-3 py-1.5 text-center text-[11px] leading-snug text-amber-900 shadow-sm">
        🔒 Messages are end-to-end encrypted. Section 134A protects Good Samaritans who help crash victims.
      </div>

      <div className="mr-auto mt-3 max-w-[86%] rounded-lg rounded-tl-none bg-white px-2.5 py-1.5 text-[14.5px] leading-snug text-slate-900 shadow-sm">
        <p>{LINES.callback.roman}</p>
        <p className="mt-0.5 text-[12px] leading-snug text-slate-500">{LINES.callback.en}</p>
        <span className="float-right ml-2 mt-1 text-[10px] text-slate-500">{formatTime(now)}</span>
        <span className="block h-1" />

        {/* Native WhatsApp-style action button inside the message */}
        <div className="-mx-2.5 mt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={startEmergency}
            className="flex w-full items-center justify-center gap-2 px-3 pt-2 text-[15px] font-semibold text-wa-teal hover:bg-slate-50"
          >
            <MicIcon className="h-4 w-4" />
            Start Live Voice &amp; Share GPS
          </button>
        </div>
      </div>

      <div className="mt-auto pt-6">
        <button
          type="button"
          onClick={startEmergency}
          className="flex w-full items-center justify-center gap-2 rounded-full bg-wa-green px-5 py-3.5 text-base font-semibold text-white shadow-md transition hover:brightness-105 active:scale-[0.98]"
        >
          <PinIcon className="h-5 w-5" />
          Start Live Voice &amp; Share GPS
        </button>
        <p className="mt-2 px-4 text-center text-[11px] leading-snug text-slate-500">
          Chrome will ask for microphone + location.
          {!mic.supported && ' This browser has no speech recognition - use Demo ▾ above.'} No mic? Try <b>Demo ▾</b>.
        </p>
      </div>
    </div>
  );
}
