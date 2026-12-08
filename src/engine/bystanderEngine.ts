import { createDefaultAi, type AiReplier } from '../ai/chatClient';
import { ambulanceDispatchLine, buildSteps, currentCardLine, LINES, lineKeyOf, offScriptLine, spokenLine, STEPS } from '../logic/firstAid';
import { ACCIDENT_SITE } from '../logic/geo';
import { liveAmbulance } from '../logic/telemetry';
import { GUIDE_CARDS, guideAlreadySent, recoveryGuideSafe } from '../logic/guides';
import {
  detectFlags,
  isAmbulanceArrived,
  isAskWhatToDo,
  isBreathingHowTo,
  isBreathingYes,
  isCprUnknown,
  isDone,
  isHearingCheck,
  isNo,
  isPhotoOffer,
  isPhotoQuestion,
  isShortAnswer,
  isUnsure,
  isYes,
  offScriptIntent,
  type OffScriptIntent,
} from '../logic/keywords';
import type { StoreHandle } from '../state/storeCore';
import type { ChatMessage, Dialect, Flag, GuideId, LocalState, NoiseChip, ScriptLine, SharedState, View } from '../types';
import { RoadNoiseGuard, type NoiseGuardLike } from '../audio/roadNoise';
import { BROWSER_STT, GroqSttAdapter, type SttAdapter, type SttCallbacks, type SttConfig } from '../audio/sttAdapter';
import { WisprWsAdapter } from '../audio/wisprWsAdapter';
import { makeCaseId, makeId } from '../utils/id';
import { downscaleImage, makeDemoPhoto } from '../utils/image';
import { Emitter, wait } from '../utils/misc';
import { metronome } from '../voice/metronome';
import { speechRecognitionSupported, VoiceInput } from '../voice/recognition';
import { buildMemoryContext } from '../memory/incidentMemory';
import { cancelSpeech, speak, speakLine } from '../voice/tts';
import { releaseBystanderAudio } from '../voice/audioOwner';
import { activeScreen } from '../logic/views';
import { initialMicState, isLowConfidence, type MicState } from './micState';

export const REASSURE_INTERVAL_MS = 60_000;
export const CPR_BPM = 110;

/**
 * Pin used when browser GPS is unavailable or denied: the demo corridor's accident site
 * (Electronic City / Hosur Road), so the alert text matches Stop 1 of the 108 simulation.
 */
export const FALLBACK_GPS = {
  lat: Number(import.meta.env.VITE_DEFAULT_LAT) || ACCIDENT_SITE.lat,
  lng: Number(import.meta.env.VITE_DEFAULT_LNG) || ACCIDENT_SITE.lng,
};

/** What each High-Noise Mode chip says on the bystander's behalf (shown as their transcript line). */
export const CHIP_TEXT: Record<NoiseChip, string> = {
  not_breathing: 'साँस नहीं चल रही',
  bleeding: 'खून बह रहा है',
  arrived: 'एम्बुलेंस आ गई',
};
/** The same chips in Bundeli (bystander dialect mode). */
export const CHIP_TEXT_BUN: Record<NoiseChip, string> = {
  not_breathing: 'साँस नइयाँ चल रई',
  bleeding: 'खून बह रओ है',
  arrived: 'एम्बुलेंस आ गई',
};
export const chipText = (kind: NoiseChip, dialect: Dialect) => (dialect === 'bun' ? CHIP_TEXT_BUN : CHIP_TEXT)[kind];

/** High-Noise Mode: auto-detected sustained road noise, or the manual "Road Noise Test" toggle. */
export const highNoiseActive = (local: Pick<LocalState, 'highNoise' | 'noiseTest'>) => local.highNoise || local.noiseTest;

/** Max wait for the closing handoff line before bystander audio is released anyway. */
export const HANDOFF_CLOSE_TIMEOUT_MS = 4000;

/**
 * The 60 s monitoring reminder speaks only on the Bystander screen with the mic on,
 * so it never talks over the EMT / ER tabs or a caller who muted the bot - and never
 * again once the case has been handed off to the ambulance crew (`locked`).
 */
export function shouldSpeakReminder({ view, micOn, locked = false }: { view: View | null; micOn: boolean; locked?: boolean }): boolean {
  return view === 'bystander' && micOn && !locked;
}

/** Text of the most recent bot bubble (ignores bystander/system messages in between). */
export function lastBotText(messages: readonly ChatMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].from === 'bot') return messages[i].text ?? null;
  }
  return null;
}

/**
 * Drives the bystander side of a case: greeting, intake, one-step-at-a-time
 * first aid, breathing check, CPR coaching, noise fallback and reassurance.
 * All decisions are deterministic keyword rules.
 */
export class BystanderEngine extends Emitter<MicState> {
  private store: StoreHandle;
  /** Speech-to-text adapter (browser Web Speech by default; Groq / Wispr when configured). */
  private voice: SttAdapter | null = null;
  private sttConfig: SttConfig = BROWSER_STT;
  private reassureTimer: ReturnType<typeof setInterval> | undefined;
  private cprToken = 0;
  private silenceCount = 0;
  private lastNoiseAt = 0;
  private reminders = 0;
  private ai: AiReplier;
  /** Bumped on every utterance / reset so a late AI reply never lands out of turn. */
  private turn = 0;
  /** True while another screen (EMT / ER) owns this tab: no bystander sound, no mic. */
  private suspended = false;
  /** Mic state to restore when the bystander screen comes back. */
  private micWanted = false;
  private cprLoopRunning = false;
  /** Case whose handoff close-down already ran (once per case, in every tab). */
  private handoffCase: string | null = null;
  private handoffDone: Promise<void> = Promise.resolve();
  /** Case started in THIS tab - the tab that places alert calls and mirrors WhatsApp. */
  private ownedCase: string | null = null;
  /** Road-noise defence (DSP capture, Silero VAD, noise meter); null in Node / tests. */
  private noise: NoiseGuardLike | null;
  /**
   * Off-script answers heard during CPR, oldest first: one is spoken after each count, so the
   * rhythm holds and a second quick question never overwrites the first answer.
   */
  private cprAsides: ScriptLine[] = [];
  /** Case whose "ambulance about 2 minutes away" update was already spoken. */
  private milestoneSpoken: string | null = null;
  /** Last short acknowledgement used, so two acks in a row never sound identical. */
  private lastAck: ScriptLine | null = null;

  constructor(store: StoreHandle, opts: { ai?: AiReplier; noiseGuard?: NoiseGuardLike | null } = {}) {
    super(initialMicState());
    this.store = store;
    this.ai = opts.ai ?? createDefaultAi();
    this.noise = opts.noiseGuard !== undefined ? opts.noiseGuard : typeof window !== 'undefined' ? new RoadNoiseGuard() : null;
    this.suspended = activeScreen(store.getLocal()) !== 'bystander';
    store.subscribe((a) => {
      // Another tab reset or started a case -> stop our timers and speech.
      if (a.type === 'RESET') {
        this.stopAll();
        this.setMic(false);
        this.micWanted = false;
      }
      // Arrival reported by the bystander or confirmed by the EMT (any tab) -> terminal lock.
      if ((a.type === 'HANDOFF' || a.type === 'SET_ARRIVED') && this.locked) void this.onHandoff();
      // "108 about 2 minutes away" (posted once by the reducer): spoken by the tab that runs the call.
      const amb = this.store.getState().ambulance;
      if (amb?.milestoneAt && this.milestoneSpoken !== this.store.getState().caseId && this.ownsCase) {
        this.milestoneSpoken = this.store.getState().caseId;
        this.speakAmbulanceUpdate(LINES.ambulanceNear);
      }
    });
    // Strict teardown: leaving the bystander screen stops every bystander sound and the mic.
    store.subscribeLocal((next, prev) => {
      const now = activeScreen(next);
      if (now === activeScreen(prev)) return;
      if (now === 'bystander') this.resumeForView();
      else this.suspendForView(); // another screen, or the Eval Inspector overlay
    });
  }

  /** The case has been handed to the ambulance crew (terminal). */
  get locked(): boolean {
    return this.s.started && this.s.handoffAt !== null;
  }

  /** True when the live case was started from this tab. */
  get ownsCase(): boolean {
    return this.ownedCase !== null && this.s.caseId === this.ownedCase;
  }

  /** CPR voice coaching loop is running (diagnostics / tests). */
  get cprCoaching(): boolean {
    return this.cprLoopRunning;
  }

  /** Resolves once the handoff close-down (closing line + audio release) has finished. */
  whenHandoffDone(): Promise<void> {
    return this.handoffDone;
  }

  /** Bystander dialect chosen on this tab (मानक हिंदी / बुंदेली). */
  private get dialect(): Dialect {
    return this.store.getLocal().dialect ?? 'hi';
  }

  /** Bystander speech is allowed only while this tab shows the bystander screen and the case is live. */
  private canSpeak(): boolean {
    return !this.suspended && activeScreen(this.store.getLocal()) === 'bystander' && !this.locked;
  }

  /** Monitoring voice reminders actually spoken (diagnostics / tests). */
  get remindersSpoken(): number {
    return this.reminders;
  }

  private get s() {
    return this.store.getState();
  }

  // ---------------------------------------------------------------- start

  async start(opts: { demo?: boolean } = {}): Promise<void> {
    metronome.prime(); // unlock WebAudio inside the user gesture
    this.stopAll();
    const caseId = makeCaseId();
    this.store.dispatch({ type: 'START', caseId });
    this.ownedCase = caseId;
    // The 108 call-back message the bystander saw before tapping "Start Live Voice" stays in the thread.
    this.store.dispatch({
      type: 'ADD_MESSAGE',
      message: { id: makeId(), from: 'bot', kind: 'text', text: LINES.callback.roman, subtitle: LINES.callback.en, lineKey: lineKeyOf(LINES.callback) },
    });
    this.locate(Boolean(opts.demo));
    // The 108 call opened this case: the simulated unit leaves its base now.
    this.store.dispatch({ type: 'DISPATCH_AMBULANCE' });
    if (!opts.demo) this.setMic(true);
    await this.say(LINES.greeting);
    const amb = liveAmbulance(this.s, Date.now());
    if (amb && this.s.caseId === caseId) this.speakAmbulanceUpdate(ambulanceDispatchLine(amb.toScene.etaSeconds));
  }

  /** Same state with the ambulance at its live position (voice answers use current numbers). */
  private liveState(): SharedState {
    const s = this.s;
    return s.ambulance ? { ...s, ambulance: liveAmbulance(s, Date.now()) } : s;
  }

  /** 108 updates are spoken without breaking CPR: between counts during CPR, else straight away. */
  private speakAmbulanceUpdate(line: ScriptLine): void {
    if (!this.canSpeak()) return;
    if (this.s.phase === 'cpr') this.enqueueAside(line);
    else void this.voiceLine(line);
  }

  private locate(demo: boolean) {
    const caseId = this.s.caseId;
    const fallback = () =>
      this.store.dispatch({
        type: 'SET_GPS',
        messageId: makeId(),
        gps: { ...FALLBACK_GPS, accuracy: null, source: 'fallback' },
      });
    if (demo || typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      fallback();
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (this.s.caseId !== caseId) return;
        this.store.dispatch({
          type: 'SET_GPS',
          messageId: makeId(),
          gps: {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: Math.round(pos.coords.accuracy),
            source: 'device',
          },
        });
      },
      () => {
        if (this.s.caseId === caseId) fallback();
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60_000 },
    );
  }

  // ---------------------------------------------------------------- input

  /** One final speech result (or a scripted demo line). */
  handleUtterance(rawText: string, confidence: number): void {
    const text = rawText.trim();
    if (!text || !this.s.started || this.locked) return;
    this.silenceCount = 0;
    this.turn += 1;
    this.setSnap({ lastHeard: text });

    const low = isLowConfidence(confidence);
    this.store.dispatch({
      type: 'ADD_MESSAGE',
      message: { id: makeId(), from: 'bystander', kind: 'text', text, lowConfidence: low },
    });

    // Deterministic, always local, always first: flags -> triage -> ER pre-alert (reducer).
    const found = detectFlags(text);
    // "Ambulance aa gayi" ends the bystander's job - even when heard over road noise.
    if (isAmbulanceArrived(text)) {
      if (found.length) this.store.dispatch({ type: 'ADD_FLAGS', flags: found });
      this.store.dispatch({ type: 'HANDOFF', by: 'bystander' });
      return;
    }
    if (low) {
      // A panicked, noisy "saans nahi aa rahi" must still start CPR (IFRC: if unsure, start CPR).
      if (found.includes('not_breathing') || isCprUnknown(text)) {
        if (found.length) this.store.dispatch({ type: 'ADD_FLAGS', flags: found });
        this.startCpr();
        return;
      }
      this.triggerNoiseFallback();
      return;
    }
    if (found.length) this.store.dispatch({ type: 'ADD_FLAGS', flags: found });

    // AI on: every conversational turn goes to /api/chat (state-changing answers stay local).
    if (this.ai.status() === 'on' && this.aiTurn(text, found)) return;
    this.routeDeterministic(text, found);
  }

  /** Zero-key flow (Docker, tests) - and the fallback whenever an AI turn fails. */
  private routeDeterministic(text: string, found: Flag[]): void {
    const s = this.s;

    if (s.phase === 'cpr') {
      if (isBreathingYes(text)) {
        this.stopCpr();
        return;
      }
      if (found.includes('severe_bleeding') && this.cprBleedingAside()) return;
      const aside = offScriptIntent(text);
      if (aside) this.queueCprAside(offScriptLine(aside, this.liveState()));
      return;
    }
    if (found.includes('not_breathing') || isCprUnknown(text)) {
      this.startCpr();
      return;
    }
    if (s.pendingQuestion === 'breathing' || s.noiseFallback) {
      if (isBreathingYes(text) || isYes(text)) return this.answerBreathing(true);
      if (isNo(text)) return this.answerBreathing(false);
      if (isUnsure(text)) {
        // "Pata nahi" -> teach how to check, keep the question open.
        void this.sayUnique(LINES.breathingHowTo, LINES.askBreathingYesNoAlt, { quickReplies: s.noiseFallback });
        return;
      }
    }

    // "Kar di, ab aage bataiye" = finished -> ALWAYS advance first, before any other step intent
    // (otherwise "bataiye" would re-read the same card). New flags in the same breath are merged first.
    if (s.phase === 'steps' && !s.noiseFallback && isDone(text)) {
      if (found.length) this.mergeNewFlagsIntoSteps();
      this.advance('voice');
      return;
    }

    // Off-script scene realities (water, vomiting, crowd, fear, lifting the patient): answer
    // the actual question first, then bridge straight back to the life-saving step.
    const off = offScriptIntent(text);
    const monitoringAlarm = s.phase === 'monitoring' && (found.includes('severe_bleeding') || found.includes('suspected_head_injury'));
    if (off && !monitoringAlarm) {
      if (this.answerOffScript(off, found)) return;
    }

    // Common off-script phrases get a direct, deterministic answer (never the AI, never a step skip).
    if (!off && !found.length) {
      if (isPhotoOffer(text)) {
        void this.sayUnique(LINES.photoOffer);
        return;
      }
      if (isPhotoQuestion(text)) {
        void this.sayUnique(LINES.photoAnswer);
        return;
      }
      if (isAskWhatToDo(text)) {
        // Read out exactly what the pinned card says right now.
        void this.sayUnique(currentCardLine(s).line);
        return;
      }
      if (isHearingCheck(text)) {
        void this.sayUnique(LINES.hearingOk);
        return;
      }
      if (isBreathingHowTo(text)) {
        void this.sayUnique(LINES.breathingHowTo);
        return;
      }
    }

    if (s.pendingQuestion === 'bleeding') {
      if (isYes(text) && !s.flags.includes('severe_bleeding')) {
        this.store.dispatch({ type: 'ADD_FLAGS', flags: ['severe_bleeding'] });
      }
      this.beginSteps();
      return;
    }
    if (isBreathingYes(text)) return this.answerBreathing(true);

    switch (s.phase) {
      case 'intake':
        if (s.flags.length) this.beginSteps();
        else this.askBleeding();
        return;
      case 'steps':
        if (found.length) {
          this.mergeNewFlagsIntoSteps();
          this.ackThenStep();
        } else if (s.steps[s.stepIndex]?.id === 'breathing_check') {
          void this.sayUnique(LINES.askBreathingYesNo, LINES.askBreathingYesNoAlt);
        } else {
          this.ackThenStep();
        }
        return;
      case 'monitoring':
        if (found.includes('severe_bleeding')) this.sayBleeding();
        else if (found.includes('suspected_head_injury')) void this.sayUnique(STEPS.head);
        else void this.sayUnique(LINES.ackMonitor, LINES.ackMonitorAlt);
        return;
      default:
        return;
    }
  }

  /**
   * Answer an off-script scene question with its safe line, then bridge back: mid-steps /
   * monitoring the current card is read again; at intake the normal routing continues (it
   * asks the next question or starts the steps), so returns false there.
   */
  private answerOffScript(intent: OffScriptIntent, found: Flag[]): boolean {
    const s = this.s;
    if (s.phase === 'steps' && found.length) this.mergeNewFlagsIntoSteps();
    void this.sayUnique(offScriptLine(intent, this.liveState()));
    if (s.phase === 'intake') return false;
    if (s.phase === 'steps' || s.phase === 'monitoring') void this.sayUnique(currentCardLine(this.s).line);
    return true;
  }

  /** Short human acknowledgement (alternating), followed by the current step itself - never a dead end. */
  private ackThenStep(): void {
    const chosen = this.lastAck === LINES.ackStep ? LINES.ackStepAlt : LINES.ackStep;
    this.lastAck = chosen;
    void this.say(chosen);
    void this.sayUnique(currentCardLine(this.s).line);
  }

  /** Off-script question during CPR: post it now, speak it after the current count. */
  private queueCprAside(line: ScriptLine): void {
    this.postBot(line);
    this.enqueueAside(line);
  }

  private enqueueAside(line: ScriptLine): void {
    // Each answer is queued once, so the queue is bounded by the handful of distinct CPR answers
    // and nothing the bystander asked (or the bleeding-helper line) is ever dropped.
    if (this.suspended || this.cprAsides.some((l) => l === line || l.dev === line.dev)) return;
    this.cprAsides.push(line);
  }

  /** Next off-script answer waiting to be spoken during CPR (diagnostics / tests). */
  get cprAside(): ScriptLine | null {
    return this.cprAsides[0] ?? null;
  }

  /**
   * Severe bleeding reported but CPR began before its pressure step: a second helper presses
   * the wound while compressions carry on (IFRC). The bleeding guide goes to the feed once and
   * the line is spoken between counts. Returns false when the bleeding guide was already sent.
   */
  private cprBleedingAside(): boolean {
    if (!this.s.flags.includes('severe_bleeding') || guideAlreadySent(this.s, 'bleeding')) return false;
    this.pushGuide('bleeding');
    this.postBot(LINES.cprBleedHelper);
    this.enqueueAside(LINES.cprBleedHelper);
    return true;
  }

  /** Recogniser reported silence ("no-speech"). Two in a row -> noise fallback. */
  handleSilence(): void {
    const s = this.s;
    if (!s.started || this.locked || s.noiseFallback || s.phase === 'cpr' || s.phase === 'monitoring') return;
    if (s.phase === 'steps' && !s.pendingQuestion) return; // silence is normal while they act
    this.silenceCount += 1;
    if (this.silenceCount >= 2) this.triggerNoiseFallback();
  }

  /** HAAN / NA quick-reply buttons. */
  quickReply(yes: boolean): void {
    if (!this.s.started || this.locked) return;
    this.store.dispatch({
      type: 'ADD_MESSAGE',
      message: { id: makeId(), from: 'bystander', kind: 'text', text: yes ? 'HAAN' : 'NA' },
    });
    this.answerBreathing(yes);
  }

  /**
   * "Ho gaya" / "kar diya" / "next", or a tap on the pinned card. There is deliberately
   * NO timer: the bot never moves ahead on its own while the bystander is busy or talking.
   */
  advance(_reason: 'voice' | 'tap'): void {
    const s = this.s;
    if (s.phase !== 'steps' || s.noiseFallback || this.locked) return;
    const current = s.steps[s.stepIndex];
    if (current?.id === 'breathing_check') {
      // Needs a yes/no answer - re-prompt (never the identical bubble) instead of skipping it.
      void this.sayUnique(LINES.askBreathingYesNo, LINES.askBreathingYesNoAlt);
      return;
    }
    const next = s.stepIndex + 1;
    if (next >= s.steps.length) {
      this.finishSteps();
      return;
    }
    this.store.dispatch({ type: 'SET_STEP_INDEX', index: next });
    this.presentStep();
  }

  async handlePhoto(file: File | null): Promise<void> {
    if (!this.s.started || this.locked) return;
    const blurry = this.store.getLocal().simulateBlurry;
    let url: string;
    try {
      url = file ? await downscaleImage(file) : makeDemoPhoto();
    } catch {
      url = makeDemoPhoto();
    }
    this.store.dispatch({
      type: 'ADD_MESSAGE',
      message: { id: makeId(), from: 'bystander', kind: 'photo', imageUrl: url, blurry },
    });
    await this.notify(blurry ? LINES.blurry : LINES.photoOk);
  }

  call108(): void {
    if (!this.s.started) return;
    this.store.dispatch({
      type: 'ADD_MESSAGE',
      message: { id: makeId(), from: 'system', kind: 'text', text: 'Calling 108 ambulance… AI guidance continues on this chat.' },
    });
  }

  /** "Saans aa gayi" button on the CPR card. */
  reportBreathingReturned(): void {
    if (this.s.phase !== 'cpr' || this.locked) return;
    this.store.dispatch({
      type: 'ADD_MESSAGE',
      message: { id: makeId(), from: 'bystander', kind: 'text', text: 'Saans aa gayi' },
    });
    this.stopCpr();
  }

  // ---------------------------------------------------------------- mic

  setMic(on: boolean): void {
    if (!on) {
      this.micWanted = false;
      this.stopListening();
      return;
    }
    // After handoff the bystander mic is off for good; on another screen it waits for return.
    if (this.locked) return;
    this.micWanted = true;
    if (this.suspended) return;
    const server = this.sttConfig.adapter !== 'browser';
    if (!server && !speechRecognitionSupported()) {
      this.setSnap({ on: false, error: 'Voice input needs Chrome or Edge. Use the Demo menu to try scripted scenarios.' });
      return;
    }
    if (!this.voice || this.voice.kind !== this.sttConfig.adapter) {
      this.voice?.destroy();
      this.voice = this.createStt(this.sttConfig);
    }
    this.setSnap({ on: true, error: null });
    this.voice.start();
    void this.noise
      ?.start({
        onHighNoise: (active) => {
          if (this.store.getLocal().highNoise !== active) this.store.setLocal({ highNoise: active });
        },
        onSegment: (audio) => this.voice?.pushSegment?.(audio),
      })
      .then(() => {
        // Server-side recognisers need VAD segments; without the VAD, use the browser recogniser.
        if (this.voice && this.voice.kind !== 'browser' && this.noise?.vadSpeech() === null && this.snap.on) this.fallbackToBrowserStt();
      });
    if (server && !this.noise) this.fallbackToBrowserStt();
  }

  /** Deployment-selected speech-to-text (GET /api/stt); browser Web Speech by default. */
  setSttConfig(cfg: SttConfig): void {
    this.sttConfig = cfg;
  }

  get sttKind(): SttConfig['adapter'] {
    return this.voice?.kind ?? this.sttConfig.adapter;
  }

  private sttCallbacks(): SttCallbacks {
    return {
      onResult: (t, c) => this.handleUtterance(t, c),
      onSilence: () => this.handleSilence(),
      onListeningChange: (listening) => this.setSnap({ listening }),
      onError: (error) => this.setSnap({ error }),
      onStopped: () => this.setSnap({ on: false, listening: false }),
      bargeIn: { vadSpeech: () => this.noise?.vadSpeech() ?? null },
    };
  }

  private createStt(cfg: SttConfig): SttAdapter {
    const cb = this.sttCallbacks();
    if (cfg.adapter === 'groq') return new GroqSttAdapter(cb);
    if (cfg.adapter === 'wispr_ws' && cfg.url && cfg.token) {
      // A failed / expired Wispr session drops back to the browser recogniser.
      return new WisprWsAdapter(cfg.url, cfg.token, { ...cb, onError: () => this.fallbackToBrowserStt(), onStopped: () => this.fallbackToBrowserStt() });
    }
    return new VoiceInput({ lang: 'hi-IN', ...cb });
  }

  private fallbackToBrowserStt(): void {
    if (this.voice?.kind === 'browser') return;
    this.voice?.destroy();
    this.sttConfig = BROWSER_STT;
    this.voice = null;
    if (!speechRecognitionSupported()) {
      this.setSnap({ on: false, listening: false, error: 'Voice input needs Chrome or Edge. Use the Demo menu to try scripted scenarios.' });
      return;
    }
    this.voice = this.createStt(BROWSER_STT);
    if (this.snap.on && !this.suspended && !this.locked) this.voice.start();
  }

  /** Stop recognition and the road-noise pipeline (mic tracks, VAD, noise meter). */
  private stopListening(): void {
    this.voice?.stop();
    this.noise?.stop();
    if (this.store.getLocal().highNoise) this.store.setLocal({ highNoise: false });
    this.setSnap({ on: false, listening: false });
  }

  /**
   * High-Noise Mode one-tap chips: a bystander on a loud highway never hits a dead end.
   * Each chip is logged as the bystander's line and drives the same deterministic rules.
   */
  chip(kind: NoiseChip): void {
    const s = this.s;
    if (!s.started || this.locked) return;
    this.turn += 1;
    this.store.dispatch({ type: 'ADD_MESSAGE', message: { id: makeId(), from: 'bystander', kind: 'text', text: chipText(kind, this.dialect) } });
    if (kind === 'arrived') {
      this.store.dispatch({ type: 'HANDOFF', by: 'bystander' });
      return;
    }
    if (kind === 'not_breathing') {
      this.startCpr();
      return;
    }
    // Severe bleeding: flag it (ER pre-alert in the reducer) and say the pressure step now.
    this.store.dispatch({ type: 'ADD_FLAGS', flags: ['severe_bleeding'] });
    this.store.dispatch({ type: 'SET_NOISE', active: false });
    if (s.pendingQuestion === 'bleeding') this.store.dispatch({ type: 'SET_PENDING_QUESTION', question: null });
    if (s.phase === 'cpr') {
      this.cprBleedingAside(); // compressions come first: a second helper presses the wound
      return;
    }
    if (s.phase === 'intake') {
      this.beginSteps();
      return;
    }
    if (s.phase === 'steps') this.mergeNewFlagsIntoSteps();
    this.sayBleeding();
  }

  /** Pressure instruction + the bleeding guide card (once per case) + its spoken note. */
  private sayBleeding(): void {
    void this.sayUnique(STEPS.bleeding);
    if (this.pushGuide('bleeding')) void this.voiceLine(GUIDE_CARDS.bleeding.announce);
  }

  /**
   * Push a visual first-aid guide card into the companion feed (once per case). Sent as a
   * 'system' message so it never counts as the bot's last spoken bubble.
   */
  private pushGuide(id: GuideId): boolean {
    if (guideAlreadySent(this.s, id)) return false;
    const card = GUIDE_CARDS[id];
    this.store.dispatch({
      type: 'ADD_MESSAGE',
      message: { id: makeId(), from: 'system', kind: 'guide', guide: id, text: card.text, subtitle: card.subtitle },
    });
    return true;
  }

  toggleMic(): void {
    this.setMic(!this.snap.on);
  }

  // ---------------------------------------------------------------- flow

  private say(line: ScriptLine, opts: { quickReplies?: boolean } = {}): Promise<void> {
    this.postBot(line, opts);
    return this.voiceLine(line);
  }

  /** Every bystander line goes through here: silent unless this tab owns the bystander screen. */
  private voiceLine(line: ScriptLine, opts: Parameters<typeof speakLine>[1] = {}): Promise<void> {
    if (!this.canSpeak()) return Promise.resolve();
    const dialect = this.dialect;
    return speakLine(spokenLine(line, dialect), { ...opts, dialect });
  }

  private postBot(line: ScriptLine, opts: { quickReplies?: boolean } = {}) {
    this.store.dispatch({
      type: 'ADD_MESSAGE',
      message: {
        id: makeId(),
        from: 'bot',
        kind: 'text',
        text: line.roman,
        subtitle: line.en,
        quickReplies: opts.quickReplies,
        lineKey: lineKeyOf(line),
        bun: lineKeyOf(line) ? undefined : line.bun,
      },
    });
  }

  /**
   * Never post the same bot bubble twice in a row: use `alt` if the last bot
   * bubble already says `line`; with no alt, just speak it again without a new bubble.
   */
  private sayUnique(line: ScriptLine, alt?: ScriptLine, opts: { quickReplies?: boolean } = {}): Promise<void> {
    const last = lastBotText(this.s.messages);
    const chosen = last === line.roman && alt ? alt : line;
    if (last === chosen.roman) return this.voiceLine(chosen);
    return this.say(chosen, opts);
  }

  /**
   * AI conversational turn (only when /api/chat is confirmed ON).
   *
   * Returns false - leaving the utterance to the deterministic router - for anything that
   * changes clinical state: CPR, "saans nahi", "ho gaya"-type step completion, breathing
   * answers, a bare yes/no to the bleeding question, the noisy-scene HAAN/NA mode, and new
   * bleeding / head-injury reports during monitoring (their Red Cross line is read verbatim).
   *
   * Everything else - questions, frustration, "can you hear me", descriptions - is answered
   * by the dispatcher model with the incident memory. The reply comes FIRST, then any
   * deterministic transition (start steps, advance). Any AI failure replays the utterance
   * through the deterministic router, so the caller always gets an answer.
   */
  private aiTurn(text: string, found: Flag[]): boolean {
    const s = this.s;
    if (s.phase === 'idle' || s.phase === 'cpr' || s.noiseFallback) return false;
    if (found.includes('not_breathing') || isCprUnknown(text)) return false;
    if (s.phase === 'steps' && isDone(text)) return false;
    if (isBreathingYes(text)) return false;
    if (s.pendingQuestion === 'breathing' && isShortAnswer(text) && (isYes(text) || isNo(text))) return false;
    if (s.pendingQuestion === 'bleeding' && !found.length && isShortAnswer(text) && (isYes(text) || isNo(text))) return false;
    if (s.phase === 'monitoring' && (found.includes('severe_bleeding') || found.includes('suspected_head_injury'))) return false;

    // Deterministic side effects that must not wait for the network.
    if (s.phase === 'steps' && found.length) this.mergeNewFlagsIntoSteps();

    const turn = this.turn;
    const caseId = s.caseId;
    const phase = s.phase;
    const stepIndex = this.s.stepIndex;
    /** Intake + injury flags: steps start right after the warm reply (or at once if the AI fails). */
    const startAfter = phase === 'intake' && this.s.flags.length > 0;
    const sameCase = () => this.s.started && this.s.caseId === caseId && this.s.phase !== 'cpr';

    this.ai
      .ask({ utterance: text, role: 'bystander', memoryContext: buildMemoryContext(this.s, { role: 'bystander', dialect: this.dialect }), dialect: this.dialect })
      .catch(() => null)
      .then((res) => {
        if (!sameCase()) return;
        if (this.turn !== turn) {
          // A newer utterance took over; never lose the deterministic transition though.
          if (startAfter && this.s.phase === 'intake') this.beginSteps();
          return;
        }
        if (!res?.reply) {
          this.routeDeterministic(text, found); // AI down / slow / unsafe -> scripted answer
          return;
        }
        if (res.reply !== lastBotText(this.s.messages)) {
          this.store.dispatch({
            type: 'ADD_MESSAGE',
            message: { id: makeId(), from: 'bot', kind: 'text', text: res.reply, source: 'ai' },
          });
        }
        if (this.canSpeak()) void speak(res.reply, 'hi-IN', undefined, { dialect: this.dialect });

        const now = this.s;
        if (now.phase === 'intake') {
          if (now.flags.length > 0 || res.startSteps) {
            this.beginSteps();
          } else if (!now.pendingQuestion) {
            // Keep the intake question open (pinned card) so a bare "haan / nahi" is handled locally.
            this.store.dispatch({ type: 'SET_PENDING_QUESTION', question: 'bleeding' });
          }
          return;
        }
        // The AI judged the current step finished -> move the pinned card on (never past a yes/no question).
        if (
          res.advanceStep &&
          now.phase === 'steps' &&
          now.stepIndex === stepIndex &&
          !now.noiseFallback &&
          now.steps[now.stepIndex]?.id !== 'breathing_check'
        ) {
          this.advance('voice');
        }
      });
    return true;
  }

  /** Like say(), but stays silent during CPR so the count isn't interrupted. */
  private notify(line: ScriptLine): Promise<void> {
    if (this.s.phase === 'cpr') {
      this.store.dispatch({
        type: 'ADD_MESSAGE',
        message: { id: makeId(), from: 'bot', kind: 'text', text: line.roman, subtitle: line.en, lineKey: lineKeyOf(line) },
      });
      return Promise.resolve();
    }
    return this.say(line);
  }

  private askBleeding() {
    this.store.dispatch({ type: 'SET_PENDING_QUESTION', question: 'bleeding' });
    void this.say(LINES.askBleeding);
  }

  private beginSteps() {
    const s = this.s;
    const steps = buildSteps(s.flags, { skipBreathingCheck: s.breathing === 'yes' });
    this.store.dispatch({ type: 'SET_PENDING_QUESTION', question: null });
    this.store.dispatch({ type: 'SET_STEPS', steps, index: 0 });
    this.presentStep();
  }

  /** New flags mid-sequence (e.g. bleeding mentioned late) -> insert their steps next. */
  private mergeNewFlagsIntoSteps() {
    const s = this.s;
    const given = s.steps.slice(0, s.stepIndex + 1);
    const givenIds = new Set(given.map((st) => st.id));
    const rest = buildSteps(s.flags, { skipBreathingCheck: s.breathing === 'yes' }).filter((st) => !givenIds.has(st.id));
    this.store.dispatch({ type: 'SET_STEPS', steps: [...given, ...rest], index: s.stepIndex });
  }

  private presentStep() {
    const s = this.s;
    const step = s.steps[s.stepIndex];
    if (!step) {
      this.finishSteps();
      return;
    }
    this.store.dispatch({ type: 'STEP_GIVEN', step: { id: step.id, roman: step.roman, en: step.en } });
    if (step.id === 'breathing_check') this.store.dispatch({ type: 'SET_PENDING_QUESTION', question: 'breathing' });
    void this.say(step);
    if (step.id === 'bleeding' && this.pushGuide('bleeding')) void this.voiceLine(GUIDE_CARDS.bleeding.announce);
  }

  private finishSteps() {
    if (this.s.breathing === 'no') this.startCpr();
    else this.enterMonitoring();
  }

  private answerBreathing(yes: boolean) {
    this.store.dispatch({ type: 'SET_NOISE', active: false });
    this.store.dispatch({ type: 'SET_PENDING_QUESTION', question: null });
    if (!yes) {
      this.startCpr();
      return;
    }
    this.store.dispatch({ type: 'SET_BREATHING', value: 'yes' });
    const s = this.s;
    if (s.phase === 'intake') {
      this.beginSteps(); // breathing already known -> no breathing check step
      return;
    }
    if (s.phase === 'steps') {
      const current = s.steps[s.stepIndex];
      const remaining = s.steps.slice(s.stepIndex + 1).filter((st) => st.id !== 'breathing_check');
      if (!current || current.id === 'breathing_check') {
        this.enterMonitoring();
        return;
      }
      this.store.dispatch({ type: 'SET_STEPS', steps: [...s.steps.slice(0, s.stepIndex + 1), ...remaining], index: s.stepIndex });
      return;
    }
    if (s.phase !== 'monitoring') this.enterMonitoring();
  }

  private enterMonitoring(line: ScriptLine = LINES.monitoring) {
    this.clearReassure();
    const caseId = this.s.caseId;
    this.store.dispatch({ type: 'SET_PHASE', phase: 'monitoring' });
    this.store.dispatch({ type: 'STEP_GIVEN', step: { id: 'monitor', roman: LINES.monitoring.roman, en: LINES.monitoring.en } });
    void this.say(line);
    // Unconscious but breathing, no spine / head / limb trauma: recovery-position guide (only if vomiting).
    if (recoveryGuideSafe(this.s) && this.pushGuide('recovery')) void this.voiceLine(GUIDE_CARDS.recovery.announce);
    // Reassure by VOICE every 60 s. No new chat bubble - the pinned card shows the timer instead.
    this.reassureTimer = setInterval(() => {
      const s = this.s;
      if (s.caseId !== caseId || s.phase !== 'monitoring') {
        this.clearReassure();
        return;
      }
      // Never talk over the EMT / ER screens, a muted mic, or after handoff.
      if (!shouldSpeakReminder({ view: activeScreen(this.store.getLocal()), micOn: this.snap.on, locked: this.locked })) return;
      this.reminders += 1;
      void this.voiceLine(LINES.monitoring);
    }, REASSURE_INTERVAL_MS);
  }

  startCpr(): void {
    const s = this.s;
    if (!s.started || s.phase === 'cpr' || this.locked) return;
    this.clearReassure();
    this.cprAsides = [];
    cancelSpeech();
    if (!s.flags.includes('not_breathing')) this.store.dispatch({ type: 'ADD_FLAGS', flags: ['not_breathing'] as Flag[] });
    this.store.dispatch({ type: 'SET_BREATHING', value: 'no' });
    this.store.dispatch({ type: 'SET_PENDING_QUESTION', question: null });
    this.store.dispatch({ type: 'SET_NOISE', active: false });
    this.store.dispatch({ type: 'SET_PHASE', phase: 'cpr' });
    this.store.dispatch({ type: 'STEP_GIVEN', step: { id: 'cpr', roman: LINES.cprIntro.roman, en: `${LINES.cprIntro.en} (${CPR_BPM}/min)` } });
    this.cprToken += 1;
    // CPR guide card goes to the companion feed now; its announcement opens the coaching.
    const announce = this.pushGuide('cpr');
    this.cprBleedingAside();
    if (this.suspended) return; // coaching starts when the bystander screen is shown again
    metronome.start(CPR_BPM);
    void this.runCprLoop(this.cprToken, s.caseId, { announce });
  }

  private async runCprLoop(token: number, caseId: string | null, opts: { resume?: boolean; announce?: boolean } = {}) {
    const alive = () =>
      this.cprToken === token && this.s.phase === 'cpr' && this.s.caseId === caseId && !this.suspended && !this.locked;
    this.cprLoopRunning = true;
    try {
      if (opts.resume) await this.voiceLine(LINES.cprIntro);
      else await this.say(opts.announce ? GUIDE_CARDS.cpr.announce : LINES.cprIntro);
      let loops = 0;
      while (alive()) {
        await this.voiceLine(LINES.cprCount, { rate: 1.2, cloud: false }); // keep the 110/min rhythm off the network
        if (!alive()) break;
        await wait(1200); // short gap so the mic can hear "saans aa gayi"
        const aside = alive() ? this.cprAsides.shift() : undefined;
        if (aside) {
          await this.voiceLine(aside); // answered between counts; the count resumes right after
          if (!alive()) break;
        }
        loops += 1;
        if (loops % 4 === 0 && alive()) await this.voiceLine(LINES.cprIntro);
      }
    } finally {
      if (this.cprToken === token) this.cprLoopRunning = false;
    }
  }

  stopCpr(): void {
    if (this.s.phase !== 'cpr') return;
    this.cprToken += 1;
    this.cprAsides = [];
    metronome.stop();
    cancelSpeech();
    this.store.dispatch({ type: 'SET_BREATHING', value: 'yes' });
    this.enterMonitoring(LINES.cprStopped);
  }

  triggerNoiseFallback(): void {
    const s = this.s;
    if (!s.started || s.phase === 'cpr' || this.locked) return;
    const now = Date.now();
    if (s.noiseFallback && now - this.lastNoiseAt < 8000) return;
    this.lastNoiseAt = now;
    this.silenceCount = 0;
    this.store.dispatch({ type: 'SET_NOISE', active: true });
    this.store.dispatch({ type: 'SET_PENDING_QUESTION', question: 'breathing' });
    void this.sayUnique(LINES.noise, undefined, { quickReplies: true });
  }

  // ---------------------------------------------------------------- screen ownership + handoff

  /** EMT / ER screen shown in this tab: stop every bystander sound and the mic at once. */
  private suspendForView(): void {
    if (this.suspended) return;
    this.suspended = true;
    const wanted = this.micWanted;
    this.cprToken += 1; // ends the CPR voice loop
    this.cprLoopRunning = false;
    this.cprAsides = []; // never speak a stale aside when the screen comes back
    this.turn += 1; // a late AI reply must not speak on the EMT screen
    this.stopListening();
    this.micWanted = wanted;
    releaseBystanderAudio();
  }

  /** Back on the bystander screen: restore the mic and, mid-CPR, the count. */
  private resumeForView(): void {
    if (!this.suspended) return;
    this.suspended = false;
    const s = this.s;
    if (!s.started || this.locked) return;
    if (this.micWanted) this.setMic(true);
    if (s.phase === 'cpr') {
      this.cprToken += 1;
      const token = this.cprToken;
      metronome.start(CPR_BPM);
      // Speak only after every other screen's teardown in this same switch has run: an EMT / ER
      // dashboard leaving its view cancels speech, which would cut the resume line off mid-word.
      queueMicrotask(() => {
        if (this.cprToken === token && !this.suspended && !this.locked) void this.runCprLoop(token, s.caseId, { resume: true });
      });
    }
  }

  /**
   * Terminal handoff: mic, metronome and reminders stop immediately; the closing line
   * (already in the chat via the reducer) is spoken once on the bystander screen and
   * awaited (max 4 s) so it is not clipped; then bystander audio is released to the
   * EMT / ER screens for the rest of the case.
   */
  private onHandoff(): Promise<void> {
    const caseId = this.s.caseId;
    if (!caseId || this.handoffCase === caseId) return this.handoffDone;
    this.handoffCase = caseId;
    const speakClose = !this.suspended && activeScreen(this.store.getLocal()) === 'bystander';
    this.clearReassure();
    this.cprToken += 1;
    this.cprLoopRunning = false;
    this.cprAsides = [];
    this.turn += 1;
    this.silenceCount = 0;
    metronome.stop();
    this.micWanted = false;
    this.stopListening();
    cancelSpeech(); // cut the CPR count / reminder mid-word, then say goodbye
    this.handoffDone = (async () => {
      if (speakClose) {
        const dialect = this.dialect;
        await Promise.race([speakLine(spokenLine(LINES.handoffClose, dialect), { dialect }), wait(HANDOFF_CLOSE_TIMEOUT_MS)]);
      }
      if (this.s.caseId === caseId) releaseBystanderAudio();
    })();
    return this.handoffDone;
  }

  // ---------------------------------------------------------------- cleanup

  /** Tear down for good (evaluation runs): timers, CPR loop, mic and STT adapter. */
  dispose(): void {
    this.stopAll();
    this.setMic(false);
    this.micWanted = false;
    this.voice?.destroy();
    this.voice = null;
  }

  stopAll(): void {
    this.clearReassure();
    this.cprAsides = []; // RESET / new case: nothing stale is spoken later
    this.lastAck = null;
    this.cprToken += 1;
    this.turn += 1;
    this.silenceCount = 0;
    metronome.stop();
    cancelSpeech();
  }

  private clearReassure() {
    if (this.reassureTimer !== undefined) clearInterval(this.reassureTimer);
    this.reassureTimer = undefined;
  }
}
