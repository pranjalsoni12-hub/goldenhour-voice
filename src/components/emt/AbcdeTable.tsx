import { buildAbcdeRows, type FindingStatus } from '../../logic/abcde';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { Card } from '../ui/Card';
import { VoiceGuide } from '../ui/VoiceGuide';

const STATUS_STYLE: Record<FindingStatus, string> = {
  confirmed: 'bg-white text-slate-900 ring-slate-200',
  pending: 'bg-slate-50 text-slate-400 italic ring-slate-300',
  reported: 'bg-sky-50 text-sky-800 ring-sky-200',
};

const STATUS_TAG: Record<FindingStatus, string> = {
  confirmed: '',
  pending: 'unconfirmed',
  reported: 'bystander',
};

export function AbcdeTable({ confirmedOnly = false }: { confirmedOnly?: boolean }) {
  const { state } = useStore();
  const rows = buildAbcdeRows(state, { confirmedOnly });

  return (
    <Card
      title={confirmedOnly ? 'WHO ABCDE · confirmed vitals' : 'WHO ABCDE primary survey'}
      right={
        <span className="flex gap-3 text-[11px] text-slate-500">
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-slate-900" /> confirmed</span>
          {!confirmedOnly && (
            <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-slate-300" /> unconfirmed</span>
          )}
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-sky-400" /> bystander</span>
        </span>
      }
    >
      <div className="divide-y divide-slate-100">
        {rows.map((row) => (
          <div key={row.letter} className="flex items-start gap-3 py-2.5">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-slate-900 text-lg font-black text-white">{row.letter}</div>
            <div className="w-24 shrink-0 pt-2 text-sm font-semibold text-slate-700">{row.name}</div>
            <div className="flex min-h-10 flex-1 flex-wrap items-center gap-1.5">
              {row.findings.length === 0 && <span className="text-sm text-slate-300">-</span>}
              {row.findings.map((f, i) => (
                <span
                  key={`${f.label}-${i}`}
                  className={cn(
                    'inline-flex items-baseline gap-1.5 rounded-lg px-2.5 py-1 text-sm ring-1',
                    STATUS_STYLE[f.status],
                    f.abnormal && f.status !== 'pending' && 'bg-red-50 text-red-800 ring-red-200',
                  )}
                >
                  <span className="text-[11px] font-semibold uppercase not-italic opacity-60">{f.label}</span>
                  <span className="font-semibold">{f.value}</span>
                  {STATUS_TAG[f.status] && <span className="text-[10px] not-italic opacity-70">{STATUS_TAG[f.status]}</span>}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
      {!confirmedOnly && <VoiceGuide examples={['Airway clear', 'SpO2 94', 'BP 120 by 80', 'RR 18', 'Pulse 96', 'Saans nahi aa rahi']} />}
    </Card>
  );
}
