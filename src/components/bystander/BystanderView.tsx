import { useEffect, useState } from 'react';
import { phoneView, smsBannerVisible, type PhoneView } from '../../companion/phoneScreen';
import { useEngines } from '../../hooks/useEngines';
import { useStore } from '../../state/store';
import { BrowserCompanion } from './BrowserCompanion';
import { KeypadCallScreen } from './KeypadCallScreen';
import { SmsBanner } from './SmsBanner';
import { StartScreen } from './StartScreen';

/**
 * Tab 1 - 108 Bystander Call: ONE phone. The 108 voice call on a numeric keypad (State A, the
 * only screen on a basic phone); after a smartphone caller opens the SMS link, the 108 Live
 * Browser Companion in the same phone (State B) while the call carries on hands-free.
 */
export function BystanderView() {
  const { state } = useStore();
  const { bystander } = useEngines();
  const [wanted, setWanted] = useState<PhoneView>('keypad');
  const [smsDismissed, setSmsDismissed] = useState(false);
  // A new call starts on the keypad with a fresh SMS.
  useEffect(() => {
    setWanted('keypad');
    setSmsDismissed(false);
  }, [state.caseId]);
  // Opening the link = smartphone: straight into the companion (the call is not touched).
  useEffect(() => {
    if (state.smartphone === true) setWanted('companion');
  }, [state.smartphone]);

  const view = phoneView(state, wanted);
  const openLink = () => {
    bystander.openLink();
    setWanted('companion');
  };

  return (
    <div className="flex h-full justify-center sm:p-5" data-testid="bystander-phone">
      <div
        data-testid="phone-frame"
        data-view={state.started ? view : 'start'}
        className="relative flex h-full w-full max-w-full flex-col overflow-hidden bg-black shadow-2xl sm:max-h-[860px] sm:w-[390px] sm:rounded-[44px] sm:ring-[10px] sm:ring-slate-900"
      >
        {!state.started ? (
          <StartScreen />
        ) : view === 'companion' ? (
          <BrowserCompanion onBack={() => setWanted('keypad')} />
        ) : (
          <>
            <KeypadCallScreen onOpenCompanion={state.smartphone === true ? () => setWanted('companion') : undefined} />
            {smsBannerVisible(state, smsDismissed) && <SmsBanner onOpen={openLink} onDismiss={() => setSmsDismissed(true)} />}
          </>
        )}
      </div>
    </div>
  );
}
