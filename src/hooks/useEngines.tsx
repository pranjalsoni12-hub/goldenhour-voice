import { createContext, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { createDefaultAi, type AiConnection, type AiReplier } from '../ai/chatClient';
import { BystanderEngine } from '../engine/bystanderEngine';
import { DEMO_SCENARIOS, DemoRunner } from '../engine/demoRunner';
import { EmtEngine } from '../engine/emtEngine';
import { ErEngine } from '../engine/erEngine';
import { HubEngine } from '../engine/hubEngine';
import { AmbulanceSim } from '../engine/ambulanceSim';
import { closeInspector, openInspector, toggleInspector } from '../engine/inspector';
import { IncidentMemorySync } from '../memory/incidentMemory';
import { CallCompanion, HttpCompanionApi } from '../companion/callCompanion';
import { fetchSttConfig } from '../audio/sttAdapter';
import { onSttStatsChange, sttStats, type SttStats } from '../audio/sttStats';
import type { MicState } from '../engine/micState';
import { useStore } from '../state/store';
import type { Emitter } from '../utils/misc';
import { metronome } from '../voice/metronome';
import { cancelSpeech, initCloudTts, isSpeaking, onEngineChange, onSpeakingChange, onVoiceStatsChange, playingEngine, speechEngine, voiceStatsSnapshot, type SpeechEngine, type VoiceStats } from '../voice/tts';
import { isAudioMuted, onMuteChange } from '../voice/mute';
import { recordRuntime } from '../evals/runtimeLog';

interface Engines {
  /** Shared /api/chat client (one probe for every screen). */
  ai: AiReplier;
  bystander: BystanderEngine;
  emt: EmtEngine;
  /** Hands-free ER on-duty doctor assistant (briefing, accept / divert by voice). */
  er: ErEngine;
  /** Doctor's Hub agent (specialists' WhatsApp group, tap-to-talk voice notes). */
  hub: HubEngine;
  demo: DemoRunner;
  /** Two-tier incident memory, mirrored to localStorage + BroadcastChannel for every tab. */
  memory: IncidentMemorySync;
  /** Live alert call (Twilio or in-app simulation) + optional WhatsApp mirror. */
  companion: CallCompanion;
  /** Simulated 108 ambulance telemetry driver. */
  ambulance: AmbulanceSim;
  resetCase(): void;
  startEmergency(): void;
  /** Eval Inspector overlay: stops all clinical audio on open, restores the screen on close. */
  openInspector(): void;
  closeInspector(): void;
  toggleInspector(): void;
}

const EnginesContext = createContext<Engines | null>(null);

/** Runtime truth for the Eval Dashboard: the AI actually connected and the voice actually heard. */
function trackRuntime(ai: AiReplier): void {
  const aiLabel = () => {
    const c = ai.connection?.() ?? (ai.status() === 'on' ? 'connected' : ai.status() === 'off' ? 'fallback' : 'checking');
    if (c === 'connected') return ai.provider?.() ?? 'AI connected';
    return c === 'checking' ? 'Checking' : 'Offline fallback';
  };
  recordRuntime('ai', aiLabel());
  ai.subscribe?.(() => recordRuntime('ai', aiLabel()));
  onEngineChange(() => {
    const heard = playingEngine();
    if (heard) recordRuntime('voice', heard);
  });
}

export function EnginesProvider({ children }: { children: ReactNode }) {
  const { handle } = useStore();
  const ref = useRef<Engines | null>(null);
  if (!ref.current) {
    void initCloudTts(); // one GET /api/tts probe; stays on browser speech unless it says enabled
    const ai = createDefaultAi(); // one GET /api/chat probe, shared by every screen's assistant
    trackRuntime(ai);
    const bystander = new BystanderEngine(handle, { ai });
    const emt = new EmtEngine(handle, { ai });
    const er = new ErEngine(handle, { ai });
    const hub = new HubEngine(handle, { ai });
    const demo = new DemoRunner(handle, bystander, emt);
    const memory = new IncidentMemorySync(handle);
    const companion = new CallCompanion(handle, new HttpCompanionApi(), () => bystander.ownsCase);
    void companion.probe();
    const ambulance = new AmbulanceSim(handle, () => bystander.ownsCase);
    ambulance.start();
    // Sarvam (or another cloud recogniser) on every screen when /api/stt says so; else the browser.
    void fetchSttConfig().then((cfg) => {
      bystander.setSttConfig(cfg);
      emt.setSttConfig(cfg);
      er.setSttConfig(cfg);
      hub.setSttConfig(cfg);
    });
    ref.current = {
      ai,
      bystander,
      emt,
      er,
      hub,
      demo,
      memory,
      companion,
      ambulance,
      resetCase: () => {
        // Hard stop FIRST - the CPR count, the metronome, any clip or browser voice - so nothing
        // from this call bleeds into the next one (a live test heard "एक, दो, तीन" over the new greeting).
        demo.stop();
        metronome.stop();
        cancelSpeech();
        bystander.stopAll();
        bystander.setMic(false);
        emt.setMic(false);
        er.setMic(false);
        hub.setMic(false);
        handle.dispatch({ type: 'RESET' });
        // A clean, fresh call start: back on the bystander phone with the 108 call-back ringing.
        handle.setLocal({ view: 'bystander', incomingCall: true, dismissedCallAt: null, erOptions: null, tracker: false, hubSeenAt: undefined });
      },
      startEmergency: () => {
        demo.stop();
        void bystander.start();
      },
      openInspector: () => openInspector(handle, { emt, er }),
      closeInspector: () => closeInspector(handle),
      toggleInspector: () => toggleInspector(handle, { emt, er }),
    };
  }
  // Deep links: ?view=emt|er|evals|track  ·  ?demo=bleeding_biker|cpr_mode|noisy_highway
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const view = params.get('view');
    if (view === 'emt' || view === 'bystander' || view === 'er' || view === 'hub') handle.setLocal({ view });
    if (view === 'evals') ref.current?.openInspector(); // overlay over the bystander screen
    if (view === 'track') handle.setLocal({ tracker: true }); // live 108 tracker overlay
    const demoName = params.get('demo');
    const scenario = DEMO_SCENARIOS.find((d) => d.id === demoName);
    if (!scenario || !ref.current) return;
    // Child effects run before the StoreProvider connects its sync channel: start the demo on
    // the next tick so its START is broadcast to the other tabs instead of only applied here.
    const engines = ref.current;
    const timer = setTimeout(() => void engines.demo.run(scenario.id, { keepView: Boolean(view) && view !== 'evals' }), 0);
    return () => clearTimeout(timer);
  }, [handle]);

  return <EnginesContext.Provider value={ref.current}>{children}</EnginesContext.Provider>;
}

export function useEngines(): Engines {
  const ctx = useContext(EnginesContext);
  if (!ctx) throw new Error('useEngines must be used inside <EnginesProvider>');
  return ctx;
}

export function useMicState(engine: Emitter<MicState>): MicState {
  return useSyncExternalStore(engine.subscribe, engine.getSnapshot);
}

const subscribeSpeaking = (cb: () => void) => onSpeakingChange(() => cb());

/** Which voice is speaking (or will speak next): Sarvam, ElevenLabs or the browser's own. */
export function useSpeechEngine(): SpeechEngine {
  return useSyncExternalStore(onEngineChange, speechEngine, speechEngine);
}

export function useSpeaking(): boolean {
  return useSyncExternalStore(subscribeSpeaking, isSpeaking);
}

const NO_SUBSCRIBE = () => () => undefined;

/** Live AI connection + provider for the status pill. */
export function useAiConnection(): { connection: AiConnection; provider: string | null } {
  const { ai } = useEngines();
  const subscribe = ai.subscribe?.bind(ai) ?? NO_SUBSCRIBE;
  const connection = useSyncExternalStore(subscribe, () => ai.connection?.() ?? (ai.status() === 'on' ? 'connected' : ai.status() === 'off' ? 'fallback' : 'checking'));
  const provider = useSyncExternalStore(subscribe, () => ai.provider?.() ?? null);
  return { connection, provider };
}

/** Honest per-line voice tally (Sarvam vs browser) for the Demo menu. */
export function useVoiceStats(): VoiceStats {
  return useSyncExternalStore(onVoiceStatsChange, voiceStatsSnapshot, voiceStatsSnapshot);
}

const subscribeMute = (cb: () => void) => onMuteChange(() => cb());
/** Presenter "Mute audio" switch (this tab). */
export function useAudioMuted(): boolean {
  return useSyncExternalStore(subscribeMute, isAudioMuted, isAudioMuted);
}

/** Why the last AI turn fell back to the script (non-secret), for the Demo menu. */
export function useAiFailure(): string | null {
  const { ai } = useEngines();
  const subscribe = ai.subscribe?.bind(ai) ?? NO_SUBSCRIBE;
  return useSyncExternalStore(subscribe, () => ai.failureReason?.() ?? null);
}

export function useBeat(): number {
  return useSyncExternalStore(metronome.subscribe, metronome.getBeat);
}

/** Speech-to-text engine, VAD state and Sarvam request counters (Demo -> Diagnostics). */
export function useSttStats(): SttStats {
  return useSyncExternalStore(onSttStatsChange, sttStats, sttStats);
}
