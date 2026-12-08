import { useNow } from '../hooks/useNow';
import { routeMapModel, SIMULATED_TAG, type RouteMapModel } from '../logic/telemetry';
import { useStore } from '../state/store';
import { cn } from '../utils/misc';

const SIZES = { thumb: { width: 320, height: 170, pad: 30 }, large: { width: 640, height: 380, pad: 52 } } as const;

/** Dark halo behind labels so a route line never runs through the text. */
const HALO = { stroke: '#0f172a', strokeWidth: 3.5, paintOrder: 'stroke' as const, strokeLinejoin: 'round' as const };

const PATH_STYLE: Record<RouteMapModel['paths'][number]['tone'], { stroke: string; dash?: string; width: number; opacity?: number }> = {
  live: { stroke: '#38bdf8', width: 3 },
  onward: { stroke: '#94a3b8', width: 2.5, dash: '1 0' },
  diverted: { stroke: '#f59e0b', width: 3, dash: '7 5' },
  confirmed: { stroke: '#22c55e', width: 3 },
  old: { stroke: '#64748b', width: 2, dash: '3 5', opacity: 0.55 },
};

/**
 * Zero-key two-stop route thumbnail (inline SVG, no map tiles): the 108 unit, Stop 1 (the
 * accident site) and Stop 2 (the destination hospital). Redraws as soon as the ER diverts
 * or confirms. Clicking it opens the full tracker.
 */
export function RouteMiniMap({ size = 'thumb', interactive = true, className }: { size?: keyof typeof SIZES; interactive?: boolean; className?: string }) {
  const { state, handle } = useStore();
  const now = useNow(1000);
  const m = routeMapModel(state, now, SIZES[size]);
  if (!m) return null;
  const large = size === 'large';
  const fs = large ? 14 : 10;
  const svg = (
    <svg
      viewBox={`0 0 ${m.width} ${m.height}`}
      className="block h-auto w-full"
      role="img"
      aria-label={`108 route map: ambulance, accident site, ${m.hospital.label}`}
    >
      <rect width={m.width} height={m.height} rx={large ? 14 : 10} fill="#0f172a" />
      {/* faint corridor grid */}
      {Array.from({ length: 6 }, (_, i) => (
        <line key={i} x1={0} x2={m.width} y1={((i + 1) * m.height) / 7} y2={((i + 1) * m.height) / 7} stroke="#1e293b" strokeWidth={1} />
      ))}
      {m.paths.map((p) => {
        const st = PATH_STYLE[p.tone];
        return (
          <g key={p.id}>
            <path d={p.d} stroke="#1e293b" strokeWidth={st.width + 5} strokeLinecap="round" fill="none" />
            <path d={p.d} stroke={st.stroke} strokeWidth={st.width} strokeDasharray={st.dash} strokeLinecap="round" opacity={st.opacity} fill="none" data-route={p.id} data-tone={p.tone} />
          </g>
        );
      })}
      {m.previous && (
        <g opacity={0.55}>
          <rect x={m.previous.x - 6} y={m.previous.y - 6} width={12} height={12} rx={2} fill="#475569" />
          <line x1={m.previous.x - 6} y1={m.previous.y - 6} x2={m.previous.x + 6} y2={m.previous.y + 6} stroke="#e2e8f0" strokeWidth={1.5} />
          <text x={m.previous.x} y={m.previous.y + 18} textAnchor="middle" fontSize={fs - 1} fill="#94a3b8" textDecoration="line-through" {...HALO}>
            {m.previous.label}
          </text>
        </g>
      )}
      {/* Stop 1: accident site */}
      <g opacity={m.scene.done ? 0.55 : 1}>
        <circle cx={m.scene.x} cy={m.scene.y} r={large ? 11 : 8} fill={m.scene.done ? '#16a34a' : '#dc2626'} stroke="#fff" strokeWidth={1.5} />
        <text x={m.scene.x} y={m.scene.y + (large ? 4.5 : 3.5)} textAnchor="middle" fontSize={large ? 12 : 9} fontWeight={800} fill="#fff">
          {m.scene.done ? '✓' : '1'}
        </text>
        <text x={m.scene.x} y={m.scene.y - (large ? 16 : 12)} textAnchor="middle" fontSize={fs} fill="#fca5a5" {...HALO}>
          Accident Site
        </text>
      </g>
      {/* Stop 2: destination hospital */}
      <g data-hospital={m.hospital.id}>
        <rect x={m.hospital.x - (large ? 11 : 8)} y={m.hospital.y - (large ? 11 : 8)} width={large ? 22 : 16} height={large ? 22 : 16} rx={3} fill={m.badge === 'confirmed' ? '#16a34a' : m.badge === 'diverted' ? '#d97706' : '#2563eb'} stroke="#fff" strokeWidth={1.5} />
        <text x={m.hospital.x} y={m.hospital.y + (large ? 4.5 : 3.5)} textAnchor="middle" fontSize={large ? 13 : 10} fontWeight={900} fill="#fff">
          H
        </text>
        <text x={m.hospital.x} y={m.hospital.y + (large ? 28 : 21)} textAnchor="middle" fontSize={fs} fontWeight={700} fill="#e2e8f0" {...HALO}>
          {m.hospital.label}
        </text>
      </g>
      {/* 108 unit: pulsing live marker */}
      <g>
        <circle cx={m.ambulance.x} cy={m.ambulance.y} r={large ? 14 : 11} fill="#f43f5e" opacity={0.35}>
          <animate attributeName="r" values={large ? '14;24;14' : '11;18;11'} dur="1.6s" repeatCount="indefinite" />
          <animate attributeName="opacity" values="0.45;0;0.45" dur="1.6s" repeatCount="indefinite" />
        </circle>
        <circle cx={m.ambulance.x} cy={m.ambulance.y} r={large ? 14 : 11} fill="#fff" stroke="#e11d48" strokeWidth={2.5} />
        <text x={m.ambulance.x} y={m.ambulance.y + (large ? 4 : 3)} textAnchor="middle" fontSize={large ? 11 : 8} fontWeight={900} fill="#e11d48" letterSpacing={-0.3}>
          108
        </text>
      </g>
      <text x={10} y={m.height - 9} fontSize={large ? 12 : 9} fill="#64748b">
        {SIMULATED_TAG}
      </text>
    </svg>
  );
  const badge = m.badge && (
    <span
      className={cn(
        'absolute right-2 top-2 rounded-md px-2 py-0.5 text-[10px] font-black uppercase tracking-wide shadow',
        m.badge === 'confirmed' ? 'bg-emerald-500 text-white' : 'bg-amber-400 text-slate-950',
      )}
      data-testid="route-badge"
    >
      {m.badge === 'confirmed' ? 'ER Confirmed · Bay Ready' : `Diverted → ${m.hospital.label}`}
    </span>
  );
  const props = { 'data-testid': 'route-minimap', 'data-hospital': m.hospital.id, 'data-badge': m.badge ?? '', 'data-status': m.ambulance.status };
  if (!interactive) {
    return (
      <div className={cn('relative', className)} {...props}>
        {svg}
        {badge}
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => handle.setLocal({ tracker: true })}
      className={cn('relative block w-full overflow-hidden rounded-xl text-left ring-1 ring-slate-800 transition hover:ring-sky-500', className)}
      title="Open live 108 tracking"
      {...props}
    >
      {svg}
      {badge}
    </button>
  );
}
