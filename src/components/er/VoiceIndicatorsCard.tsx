import { useStore } from '../../state/store';
import { VoiceIndicatorList } from '../VoiceIndicators';

/**
 * ER, prominent: what the bystander reported on the 108 call, as suspected injuries with the
 * field caution - so neuro / spinal / trauma triggers are seen before the ambulance arrives and a
 * pre-arrival referral can be decided even with zero photos (basic phone).
 */
export function VoiceIndicatorsCard() {
  const { state } = useStore();
  const list = state.voiceIndicators ?? [];
  if (!state.started || !list.length) return null;
  const photos = state.scenePhotos.length + state.messages.filter((m) => m.kind === 'photo').length;
  return (
    <section data-testid="voice-indicators-er" className="rounded-2xl bg-white p-3 shadow-sm ring-2 ring-red-200">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-black uppercase tracking-wide text-red-800">Voice-Reported Trauma Indicators (From 108 Call)</h2>
        {photos === 0 && (
          <span data-testid="er-no-photos-badge" className="rounded-full bg-slate-800 px-2.5 py-0.5 text-[11px] font-bold text-white">
            {state.whatsappAvailable === false ? '📵 No Photos (Basic Phone)' : 'No Photos Yet'}
          </span>
        )}
      </div>
      <VoiceIndicatorList list={list} variant="rows" />
    </section>
  );
}
