import { useEngines, useMicState } from '../../hooks/useEngines';
import { MicIcon, PinIcon } from '../ui/Icons';

/**
 * Pre-start state: the WhatsApp chat before the call starts - no scripted message, just a
 * note that the live transcript will arrive here, and the native green action.
 */
export function StartScreen() {
  const { startEmergency, bystander } = useEngines();
  const mic = useMicState(bystander);

  return (
    <div className="wa-pattern flex min-h-0 flex-1 flex-col overflow-y-auto px-2.5 py-3">
      <div className="mx-auto w-fit rounded-md bg-white/90 px-2.5 py-0.5 text-[11px] font-medium text-slate-500 shadow-sm">TODAY</div>
      <div className="mx-auto mt-1.5 max-w-[88%] rounded-md bg-amber-50 px-3 py-1.5 text-center text-[11px] leading-snug text-amber-900 shadow-sm">
        🔒 Messages are end-to-end encrypted. Section 134A protects Good Samaritans who help crash victims.
      </div>

      {/* Nothing scripted before the call: the live transcript arrives here once it starts. */}
      <div data-testid="transcript-placeholder" className="mx-auto mt-3 w-fit max-w-[88%] rounded-md bg-white/90 px-3 py-1.5 text-center text-[12.5px] leading-snug text-slate-600 shadow-sm">
        <MicIcon className="mr-1 inline h-3.5 w-3.5 -translate-y-px text-wa-teal" />
        Live transcript will be sent here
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
