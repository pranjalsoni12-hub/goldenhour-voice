import { useEngines, useMicState, useSpeaking } from '../../hooks/useEngines';
import { ArrowLeftIcon, CrossIcon, DotsIcon, PhoneIcon } from '../ui/Icons';

export function ChatHeader() {
  const { bystander } = useEngines();
  const mic = useMicState(bystander);
  const speaking = useSpeaking();
  const activity = speaking
    ? 'speaking…'
    : mic.on && mic.stage === 'transcribing'
      ? 'सुन लिया · transcribing…'
      : mic.on && mic.stage === 'thinking'
        ? 'thinking…'
        : mic.on && mic.listening
          ? 'listening…'
          : null;
  const status = activity ? `Live call companion · ${activity}` : 'Live call companion · only GoldenHour Voice sends here';

  return (
    <div className="flex shrink-0 items-center gap-2.5 bg-wa-dark px-2.5 py-2.5 text-white">
      <ArrowLeftIcon className="h-5 w-5 opacity-90" />
      <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white">
        <CrossIcon className="h-6 w-6 text-red-600" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate font-semibold leading-tight">GoldenHour Voice</div>
        <div className="truncate text-xs leading-tight text-emerald-100">{status}</div>
      </div>
      {/* Native WhatsApp phone icon = Call 108 */}
      <a
        href="tel:108"
        onClick={() => bystander.call108()}
        aria-label="Call 108"
        title="Call 108"
        className="grid h-9 w-9 place-items-center rounded-full hover:bg-white/10"
      >
        <PhoneIcon className="h-5 w-5" />
      </a>
      <DotsIcon className="h-5 w-5 opacity-90" />
    </div>
  );
}
