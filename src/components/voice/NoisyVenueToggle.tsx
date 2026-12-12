import { useEffect, useSyncExternalStore } from 'react';
import { installPttKeys, onPttChange, pttDown, pttEnabled, pttHeld, pttUp, setPttEnabled } from '../../audio/ptt';

const snapshot = () => `${pttEnabled() ? 1 : 0}${pttHeld() ? 1 : 0}`;

/** Live push-to-talk state for React. */
export function usePtt(): { enabled: boolean; held: boolean } {
  const s = useSyncExternalStore(onPttChange, snapshot, snapshot);
  useEffect(() => installPttKeys(), []);
  return { enabled: s[0] === '1', held: s[1] === '1' };
}

/** The press-and-hold talk button (touch screens) - only while the presenter's Hall PTT is on. */
export function PttHoldButton() {
  const { enabled, held } = usePtt();
  if (!enabled) return null;
  return (
    <button
      type="button"
      data-testid="ptt-hold"
      onPointerDown={(e) => {
        e.preventDefault();
        pttDown();
      }}
      onPointerUp={() => pttUp()}
      onPointerLeave={() => pttUp()}
      onPointerCancel={() => pttUp()}
      className={`select-none rounded-full px-3 py-1 text-[11px] font-bold ring-1 transition ${held ? 'bg-violet-600 text-white ring-violet-600' : 'bg-white text-violet-700 ring-violet-300'}`}
    >
      {held ? 'Talking…' : 'Hold to talk (or Space)'}
    </button>
  );
}

/**
 * "Demo Hall Backup: Hold Space" - a PRESENTER tool for very loud halls, only in Demo ▾ (never a
 * bystander button; hands-free stays the default). When on, Space / the hold button gates the mic
 * and a held segment skips the 7 dB near-field gate.
 */
export function NoisyVenueToggle() {
  const { enabled } = usePtt();
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="noisy-venue">
      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-slate-600">
        <input type="checkbox" className="h-3.5 w-3.5 accent-violet-600" checked={enabled} onChange={(e) => setPttEnabled(e.target.checked)} data-testid="noisy-venue-switch" />
        Demo Hall Backup: Hold Space
      </label>
      <PttHoldButton />
    </div>
  );
}
