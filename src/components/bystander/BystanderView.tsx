import { useStore } from '../../state/store';
import { FlagChips } from '../FlagChips';
import { BottomBar } from './BottomBar';
import { CallStrip } from './CallStrip';
import { ChatHeader } from './ChatHeader';
import { ChatThread } from './ChatThread';
import { NoiseChips } from './NoiseChips';
import { highNoiseActive } from '../../engine/bystanderEngine';
import { PinnedCard } from './PinnedCard';
import { StartScreen } from './StartScreen';
import { VoiceOnlyPanel } from './VoiceOnlyPanel';
import { WhatsappPills } from './WhatsappPills';

/** 390px WhatsApp-style mobile frame. Voice only - deliberately no text box. */
export function BystanderView() {
  const { state, local } = useStore();
  const showChips = state.handoffAt === null && highNoiseActive(local);
  return (
    <div className="flex h-full justify-center sm:p-5">
      <div className="relative flex h-full w-[390px] max-w-full flex-col overflow-hidden bg-wa-bg shadow-2xl sm:max-h-[860px] sm:rounded-[28px] sm:ring-[10px] sm:ring-slate-900">
        <ChatHeader />
        {state.started ? (
          <>
            <CallStrip />
            <PinnedCard />
            <WhatsappPills />
            {state.flags.length > 0 && (
              <div className="shrink-0 border-b border-black/5 bg-white/80 px-3 py-1.5 backdrop-blur">
                <FlagChips flags={state.flags} showHindi singleRow />
              </div>
            )}
            {/* Basic phone: no WhatsApp feed on screen, just the call status and live captions. */}
            {state.whatsappAvailable === false ? <VoiceOnlyPanel /> : <ChatThread />}
            {showChips && <NoiseChips auto={local.highNoise && !local.noiseTest} />}
            <BottomBar />
          </>
        ) : (
          <StartScreen />
        )}
      </div>
    </div>
  );
}
