import { useStore } from '../../state/store';
import { formatTime } from '../../utils/time';
import { Card } from '../ui/Card';
import { CallerBadge, LocationBadge } from '../LocationBadge';
import { PinIcon } from '../ui/Icons';

export function GpsCard() {
  const { state } = useStore();
  const gps = state.gps;
  return (
    <Card
      title="Scene GPS"
      right={
        gps && (
          <span className={gps.source === 'device' ? 'text-xs font-semibold text-emerald-600' : 'text-xs font-semibold text-amber-600'}>
            {gps.source === 'device' ? `Device GPS ±${gps.accuracy ?? '?'}m` : gps.source === 'demo' ? 'Demo corridor pin' : 'Fallback pin'}
          </span>
        )
      }
    >
      <LocationBadge state={state} className="mb-2" />
      <CallerBadge state={state} className="mb-2" />
      <div className="map-tile relative h-36 overflow-hidden rounded-xl ring-1 ring-slate-200">
        {gps ? (
          <PinIcon className="absolute left-1/2 top-1/2 h-10 w-10 -translate-x-1/2 -translate-y-full fill-red-500 text-red-700 drop-shadow" />
        ) : (
          <div className="grid h-full place-items-center text-sm text-slate-500">Waiting for GPS pin…</div>
        )}
      </div>
      {gps && (
        <div className="mt-3 flex items-end justify-between gap-2">
          <div>
            <div className="font-mono text-lg font-semibold text-slate-900">
              {gps.lat.toFixed(5)}, {gps.lng.toFixed(5)}
            </div>
            <div className="text-xs text-slate-500">Pinned {formatTime(gps.ts, true)}</div>
          </div>
          <a
            href={`https://www.google.com/maps/dir/?api=1&destination=${gps.lat},${gps.lng}`}
            target="_blank"
            rel="noreferrer"
            className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700"
          >
            Navigate
          </a>
        </div>
      )}
    </Card>
  );
}
