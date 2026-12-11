import { useState } from 'react';
import { useEngines, useMicState } from '../../hooks/useEngines';
import { useStore } from '../../state/store';
import { HandsFreePill } from '../HandsFreePill';
import { SttLangToggle } from '../SttLangToggle';
import { Card } from '../ui/Card';
import { HeardLine } from '../voice/HeardLine';
import { NoisyVenueToggle } from '../voice/NoisyVenueToggle';

const EXAMPLE = 'Collar on, SpO2 90, BP 95 by 60, RR 28, eyes open to pain, incomprehensible sounds, withdraws from pain.';
const TREND_EXAMPLE = 'SpO2 is dropping rapidly, it was 90 now 80';

export function EmtVoicePanel() {
  const { state } = useStore();
  const { emt } = useEngines();
  const mic = useMicState(emt);
  const [draft, setDraft] = useState('');

  return (
    <Card title="EMT voice assistant · hands-free · Hindi / English">
      <div className="flex flex-wrap items-center gap-2">
        <HandsFreePill engine={emt} role="EMT" />
        <SttLangToggle screen="emt" />
      </div>
      <div className="mt-2 min-w-0 text-sm">
        <p className="text-xs text-slate-500">
          Just talk — no tap needed. Trends save instantly and alert the ER (e.g. “{TREND_EXAMPLE}”; say <b>“undo”</b> to correct). Plain
          readings are read back first, then <b>“confirm”</b> (e.g. “{EXAMPLE}”). Ask “what’s the ETA?” or “what’s still missing?”. Say{' '}
          <b>“stop”</b> or <b>“mute”</b> to pause. Hindi numbers work too (nabbe = 90, assii = 80).
        </p>
        {mic.error && mic.supported && <p className="mt-1 text-xs font-medium text-red-600">{mic.error}</p>}
        {mic.hint && (
          <div role="status" className="mt-2 flex items-start gap-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-900 ring-1 ring-amber-200">
            <span className="flex-1">{mic.hint}</span>
            <button type="button" onClick={() => emt.dismissHint()} aria-label="Dismiss hint" className="font-bold text-amber-700 hover:text-amber-900">
              ×
            </button>
          </div>
        )}
<HeardLine mic={mic} />
        <div className="mt-1.5"><NoisyVenueToggle /></div>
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
