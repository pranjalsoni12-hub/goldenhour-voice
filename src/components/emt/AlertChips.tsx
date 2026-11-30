import { computeAlerts } from '../../logic/triage';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { Card } from '../ui/Card';
import { AlertIcon, CheckIcon } from '../ui/Icons';

export function AlertChips() {
  const { state } = useStore();
  const alerts = computeAlerts(state.vitals); // confirmed values only
  return (
    <Card title="Alerts">
      <div className="flex flex-wrap gap-2">
        {alerts.map((a) => (
          <span
            key={a.id}
            title={a.detail}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-bold ring-1',
              a.active ? 'bg-red-600 text-white ring-red-600' : 'bg-white text-slate-400 ring-slate-200',
            )}
          >
            {a.active ? <AlertIcon className="h-4 w-4" /> : <CheckIcon className="h-4 w-4" />}
            {a.label}
            <span className={cn('text-xs font-medium', a.active ? 'text-red-100' : 'text-slate-400')}>{a.detail}</span>
          </span>
        ))}
      </div>
    </Card>
  );
}
