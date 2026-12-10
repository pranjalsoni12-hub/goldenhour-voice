import { useEffect, useRef } from 'react';
import { isTimelineEvent, transcriptLabel } from '../../logic/transcript';
import { useStore } from '../../state/store';
import type { Speaker } from '../../types';
import { cn } from '../../utils/misc';
import { formatTime } from '../../utils/time';
import { Card } from '../ui/Card';

const SPEAKER_STYLE: Record<Speaker, string> = {
  bystander: 'text-emerald-700',
  bot: 'text-slate-500',
  emt: 'text-indigo-700',
  er: 'text-rose-700',
  system: 'text-slate-500',
};

/** Live clinical transcript, every turn labelled by who actually spoke. */
export function TranscriptPanel({ title = 'Live transcript' }: { title?: string }) {
  const { state } = useStore();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.transcript.length]);

  return (
    <Card title={title} right={<span className="text-xs text-slate-400">{state.transcript.length} entries</span>}>
      <div ref={ref} className="max-h-72 space-y-1.5 overflow-y-auto pr-1" data-testid="transcript">
        {state.transcript.length === 0 && <p className="text-sm text-slate-400">Nothing yet.</p>}
        {state.transcript.map((t, i) => (
          <div key={`${t.ts}-${i}`} className="flex items-start gap-2 text-sm" data-speaker={t.speaker}>
            <span className="w-16 shrink-0 pt-0.5 font-mono text-[11px] text-slate-400">{formatTime(t.ts, true)}</span>
            <span className={cn('min-w-0 text-slate-800', isTimelineEvent(t.speaker) && 'italic text-slate-600')}>
              <b className={cn('mr-1 font-semibold', SPEAKER_STYLE[t.speaker])}>{t.call ? 'GoldenHour Voice → bystander call' : transcriptLabel(t.speaker)}:</b>
              {t.text}
              {t.en && <span className="block text-xs text-slate-500">{t.en}</span>}
            </span>
          </div>
        ))}
      </div>
    </Card>
  );
}
