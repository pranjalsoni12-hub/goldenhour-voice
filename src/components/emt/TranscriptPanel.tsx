import { useEffect, useRef } from 'react';
import { useStore } from '../../state/store';
import type { Speaker } from '../../types';
import { cn } from '../../utils/misc';
import { formatTime } from '../../utils/time';
import { Card } from '../ui/Card';

const SPEAKER_STYLE: Record<Speaker, string> = {
  bystander: 'bg-wa-bubble text-emerald-900',
  bot: 'bg-slate-100 text-slate-700',
  emt: 'bg-indigo-100 text-indigo-800',
  system: 'bg-amber-100 text-amber-800',
};

export function TranscriptPanel() {
  const { state } = useStore();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.transcript.length]);

  return (
    <Card title="Live transcript" right={<span className="text-xs text-slate-400">{state.transcript.length} entries</span>}>
      <div ref={ref} className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
        {state.transcript.length === 0 && <p className="text-sm text-slate-400">Nothing yet.</p>}
        {state.transcript.map((t, i) => (
          <div key={`${t.ts}-${i}`} className="flex items-start gap-2 text-sm">
            <span className="w-16 shrink-0 pt-0.5 font-mono text-[11px] text-slate-400">{formatTime(t.ts, true)}</span>
            <span className={cn('shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase', SPEAKER_STYLE[t.speaker])}>{t.speaker}</span>
            <span className="min-w-0 text-slate-800">
              {t.text}
              {t.en && <span className="block text-xs text-slate-500">{t.en}</span>}
            </span>
          </div>
        ))}
      </div>
    </Card>
  );
}
