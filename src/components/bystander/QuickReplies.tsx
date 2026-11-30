import { useEngines } from '../../hooks/useEngines';
import { cn } from '../../utils/misc';

/** Huge WhatsApp-style HAAN / NA quick replies for noisy scenes. */
export function QuickReplies({ compact = false }: { compact?: boolean }) {
  const { bystander } = useEngines();
  const base = cn(
    'rounded-xl font-black tracking-wide text-white shadow-md transition active:scale-95',
    compact ? 'h-12 text-xl' : 'h-16 text-2xl',
  );
  return (
    <div className="grid grid-cols-2 gap-2">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          bystander.quickReply(true);
        }}
        className={cn(base, 'bg-wa-green hover:brightness-105')}
      >
        HAAN
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          bystander.quickReply(false);
        }}
        className={cn(base, 'bg-red-600 hover:brightness-105')}
      >
        NA
      </button>
    </div>
  );
}
