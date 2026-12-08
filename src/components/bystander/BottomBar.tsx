import { useStore } from '../../state/store';
import { useRef } from 'react';
import { useEngines, useMicState, useSpeaking } from '../../hooks/useEngines';
import { cn } from '../../utils/misc';
import { CameraIcon, MicIcon, MicOffIcon } from '../ui/Icons';

/** Feminine, Devanagari-only status lines (standard Hindi / Bundeli). */
const STATUS = {
  hi: {
    handoff: 'एम्बुलेंस टीम ने संभाल लिया है · माइक बंद',
    muted: 'माइक बंद है · बोलने के लिए माइक दबाइए',
    speaking: 'मैं बोल रही हूँ… (माइक रुका है)',
    interrupt: 'रोकें',
    listening: 'मैं सुन रही हूँ, बताइए क्या हुआ?',
    idle: 'आप बोल सकते हैं…',
  },
  bun: {
    handoff: 'एम्बुलेंस वारे सम्हार लए · माइक बंद',
    muted: 'माइक बंद है · बोलबे खों माइक दबाओ',
    speaking: 'हम बोल रए हैं… (माइक रुको है)',
    interrupt: 'रुको',
    listening: 'हम सुन रए हैं, बताओ का भओ?',
    idle: 'तुम बोल सकत हो…',
  },
} as const;

/**
 * Native-WhatsApp-style bar: camera on the left, a read-only status pill
 * (voice only - deliberately no text input), and the green mic on the right.
 * "Call 108" lives on the phone icon in the green header.
 */
export function BottomBar() {
  const { bystander } = useEngines();
  const mic = useMicState(bystander);
  const speaking = useSpeaking();
  const fileRef = useRef<HTMLInputElement>(null);

  // Feminine, Devanagari-only status lines (the bot is a woman's voice).
  const { state, local } = useStore();
  const handedOff = state.handoffAt !== null;
  const t = STATUS[local.dialect === 'bun' ? 'bun' : 'hi'];
  const status = handedOff ? t.handoff : !mic.on ? t.muted : speaking ? t.speaking : mic.listening ? t.listening : t.idle;

  return (
    <div className="shrink-0 bg-wa-bar px-2 pb-2.5 pt-2">
      {mic.error && <p className="mb-1 text-center text-[11px] font-medium text-red-600">{mic.error}</p>}
      <div className="flex items-center gap-2">
        <div className="flex h-12 min-w-0 flex-1 items-center gap-2 rounded-full bg-white pl-2 pr-4 shadow-sm">
          {/* Basic phone: no WhatsApp to send a photo on (the EMT takes the photos). */}
          {state.whatsappAvailable !== false && (
            <button
              type="button"
              aria-label="Send photo"
              onClick={() => fileRef.current?.click()}
              className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-wa-teal"
            >
              <CameraIcon className="h-6 w-6" />
            </button>
          )}
          <span
            className={cn('min-w-0 flex-1 truncate text-[14px]', mic.on && mic.listening && !speaking ? 'text-wa-teal' : 'text-slate-400')}
            aria-live="polite"
          >
            {status}
          </span>
          {speaking && !handedOff && (
            <button
              type="button"
              data-testid="interrupt-speech"
              aria-label="Interrupt"
              onClick={() => bystander.interrupt()}
              className="shrink-0 rounded-full bg-slate-800 px-3 py-1.5 text-[13px] font-semibold text-white active:scale-95"
            >
              {t.interrupt}
            </button>
          )}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0] ?? null;
            if (file) void bystander.handlePhoto(file);
            e.target.value = '';
          }}
        />

        <button
          type="button"
          aria-pressed={mic.on}
          aria-label={mic.on ? 'Mute microphone' : 'Unmute microphone'}
          disabled={handedOff}
          onClick={() => bystander.toggleMic()}
          className={cn(
            'relative grid h-24 w-24 shrink-0 place-items-center rounded-full text-white shadow-lg transition active:scale-95 disabled:opacity-40',
            mic.on ? 'bg-wa-green' : 'bg-wa-teal/70',
          )}
        >
          {mic.on && mic.listening && !speaking && <span className="absolute inset-0 animate-ping rounded-full bg-wa-green/40" />}
          {mic.on ? <MicIcon className="relative h-10 w-10" /> : <MicOffIcon className="relative h-10 w-10" />}
        </button>
      </div>
    </div>
  );
}
