import { useState } from 'react';
import { useEngines, useMicState, useSpeaking } from '../../hooks/useEngines';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { Card } from '../ui/Card';
import { MicIcon, MicOffIcon } from '../ui/Icons';

const EXAMPLE = 'Collar on, SpO2 90, BP 95 by 60, RR 28, eyes open to pain, incomprehensible sounds, withdraws from pain.';

export function EmtVoicePanel() {
  const { state } = useStore();
  const { emt } = useEngines();
  const mic = useMicState(emt);
  const speaking = useSpeaking();
  const [draft, setDraft] = useState('');

  return (
    <Card title="EMT voice handoff · en-IN">
      <div className="flex items-start gap-3">
        <button
          type="button"
          aria-pressed={mic.on}
          aria-label={mic.on ? 'Mute EMT mic' : 'Unmute EMT mic'}
          onClick={() => emt.toggleMic()}
          className={cn(
            'relative grid h-16 w-16 shrink-0 place-items-center rounded-full text-white shadow transition active:scale-95',
            mic.on ? 'bg-emerald-600' : 'bg-slate-500',
          )}
        >
          {mic.on && mic.listening && !speaking && <span className="absolute inset-0 animate-ping rounded-full bg-emerald-400/40" />}
          {mic.on ? <MicIcon className="relative h-7 w-7" /> : <MicOffIcon className="relative h-7 w-7" />}
        </button>
        <div className="min-w-0 text-sm">
          <div className="font-semibold text-slate-800">
            {mic.on ? (speaking ? 'Reading back… mic paused' : mic.listening ? 'Listening…' : 'Mic on') : 'Mic muted'}
          </div>
          <p className="text-xs text-slate-500">
            Say e.g. “{EXAMPLE}” then <b>“confirm”</b>. Hindi numbers work too (nabbe = 90, sau = 100, assii = 80).
          </p>
          {mic.error && <p className="mt-1 text-xs font-medium text-red-600">{mic.error}</p>}
          {mic.hint && (
            <div role="status" className="mt-2 flex items-start gap-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-900 ring-1 ring-amber-200">
              <span className="flex-1">{mic.hint}</span>
              <button type="button" onClick={() => emt.dismissHint()} aria-label="Dismiss hint" className="font-bold text-amber-700 hover:text-amber-900">
                ×
              </button>
            </div>
          )}
          {mic.lastHeard && (
            <p className="mt-1 truncate text-xs text-slate-600">
              Heard: <span className="italic">“{mic.lastHeard}”</span>
            </p>
          )}
        </div>
      </div>

      {state.readback && (
        <div className="mt-3 rounded-xl bg-amber-50 p-3 ring-1 ring-amber-200">
          <div className="text-[11px] font-bold uppercase tracking-wide text-amber-700">Read-back · not saved yet</div>
          <p className="mt-0.5 font-semibold text-slate-900">{state.readback}</p>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={() => emt.confirm()} className="rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-emerald-700">
              Confirm (haan)
            </button>
            <button type="button" onClick={() => emt.discard()} className="rounded-lg bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50">
              Discard
            </button>
          </div>
        </div>
      )}

      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!draft.trim()) return;
          emt.handleUtterance(draft, 1);
          setDraft('');
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Type a handoff to test without a mic…"
          className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100"
        />
        <button type="submit" className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-700">
          Parse
        </button>
      </form>
      <button type="button" onClick={() => setDraft(EXAMPLE)} className="mt-1.5 text-xs font-medium text-emerald-700 hover:underline">
        Use sample handoff
      </button>
    </Card>
  );
}
