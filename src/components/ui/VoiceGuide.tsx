/** One-line "what can I say here?" strip under a dashboard card (examples, not instructions). */
export function VoiceGuide({ examples, label = 'Say' }: { examples: readonly string[]; label?: string }) {
  return (
    <p data-testid="voice-guide" className="mt-2 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] leading-snug text-slate-500 ring-1 ring-slate-100">
      <span className="font-bold text-slate-600" aria-hidden>
        ⓘ
      </span>
      <span className="font-semibold text-slate-600">{label}:</span>
      {examples.map((x, i) => (
        <span key={x} className="whitespace-nowrap">
          “{x}”{i < examples.length - 1 && <span className="text-slate-300"> ·</span>}
        </span>
      ))}
    </p>
  );
}
