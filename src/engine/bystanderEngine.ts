import { createDefaultAi, type AiReplier } from '../ai/chatClient';
import { buildSteps, currentCardLine, LINES, STEPS } from '../logic/firstAid';
import {
  detectFlags,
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
} from '../logic/keywords';
import type { StoreHandle } from '../state/storeCore';
import type { ChatMessage, Flag, ScriptLine, View } from '../types';
import { makeCaseId, makeId } from '../utils/id';
import { downscaleImage, makeDemoPhoto } from '../utils/image';
import { Emitter, wait } from '../utils/misc';
import { metronome } from '../voice/metronome';
import { speechRecognitionSupported, VoiceInput } from '../voice/recognition';
import { buildMemoryContext } from '../memory/incidentMemory';
import { cancelSpeech, speak, speakLine } from '../voice/tts';
import { initialMicState, isLowConfidence, type MicState } from './micState';

export const REASSURE_INTERVAL_MS = 60_000;
export const CPR_BPM = 110;

export const FALLBACK_GPS = {
  lat: Number(import.meta.env.VITE_DEFAULT_LAT) || 23.2599,
  lng: Number(import.meta.env.VITE_DEFAULT_LNG) || 77.4126,
};

/**
 * The 60 s monitoring reminder speaks only on the Bystander screen with the mic on,
 * so it never talks over the EMT / ER tabs or a caller who muted the bot.
 */
export function shouldSpeakReminder({ view, micOn }: { view: View; micOn: boolean }): boolean {
  return view === 'bystander' && micOn;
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
  private voice: VoiceInput | null = null;
  private reassureTimer: ReturnType<typeof setInterval> | undefined;
  private cprToken = 0;
  private silenceCount = 0;
  private lastNoiseAt = 0;
  private reminders = 0;
  private ai: AiReplier;
  /** Bumped on every utterance / reset so a late AI reply never lands out of turn. */
  private turn = 0;

  constructor(store: StoreHandle, opts: { ai?: AiReplier } = {}) {
    super(initialMicState());
    this.store = store;
    this.ai = opts.ai ?? createDefaultAi();
    // Another tab reset or started a case -> stop our timers and speech.
    store.subscribe((a) => {
      if (a.type === 'RESET') {
        this.stopAll();
        this.setMic(false);
      }
    });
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
    this.store.dispatch({ type: 'START', caseId: makeCaseId() });
    // The 108 call-back message the bystander saw before tapping "Start Live Voice" stays in the thread.
    this.store.dispatch({
      type: 'ADD_MESSAGE',
      message: { id: makeId(), from: 'bot', kind: 'text', text: LINES.callback.roman, subtitle: LINES.callback.en },
    });
    this.locate(Boolean(opts.demo));
    if (!opts.demo) this.setMic(true);
    await this.say(LINES.greeting);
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
    if (!text || !this.s.started) return;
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
      if (isBreathingYes(text)) this.stopCpr();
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

    // Common off-script phrases get a direct, deterministic answer (never the AI, never a step skip).
    if (!found.length) {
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
          void this.sayUnique(LINES.ackStep, LINES.ackStepAlt);
        } else if (s.steps[s.stepIndex]?.id === 'breathing_check') {
          void this.sayUnique(LINES.askBreathingYesNo, LINES.askBreathingYesNoAlt);
        } else {
          void this.sayUnique(LINES.ackStep, LINES.ackStepAlt);
        }
        return;
      case 'monitoring':
        if (found.includes('severe_bleeding')) void this.sayUnique(STEPS.bleeding);
        else if (found.includes('suspected_head_injury')) void this.sayUnique(STEPS.head);
        else void this.sayUnique(LINES.ackMonitor, LINES.ackMonitorAlt);
        return;
      default:
        return;
    }
  }

  /** Recogniser reported silence ("no-speech"). Two in a row -> noise fallback. */
  handleSilence(): void {
    const s = this.s;
    if (!s.started || s.noiseFallback || s.phase === 'cpr' || s.phase === 'monitoring') return;
    if (s.phase === 'steps' && !s.pendingQuestion) return; // silence is normal while they act
    this.silenceCount += 1;
    if (this.silenceCount >= 2) this.triggerNoiseFallback();
  }

  /** HAAN / NA quick-reply buttons. */
  quickReply(yes: boolean): void {
    if (!this.s.started) return;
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
    if (s.phase !== 'steps' || s.noiseFallback) return;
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
    if (!this.s.started) return;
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
    if (this.s.phase !== 'cpr') return;
    this.store.dispatch({
      type: 'ADD_MESSAGE',
      message: { id: makeId(), from: 'bystander', kind: 'text', text: 'Saans aa gayi' },
    });
    this.stopCpr();
  }

  // ---------------------------------------------------------------- mic

  setMic(on: boolean): void {
    if (!on) {
      this.voice?.stop();
      this.setSnap({ on: false, listening: false });
      return;
    }
    if (!speechRecognitionSupported()) {
      this.setSnap({ on: false, error: 'Voice input needs Chrome or Edge. Use the Demo menu to try scripted scenarios.' });
      return;
    }
    if (!this.voice) {
      this.voice = new VoiceInput({
        lang: 'hi-IN',
        onResult: (t, c) => this.handleUtterance(t, c),
        onSilence: () => this.handleSilence(),
        onListeningChange: (listening) => this.setSnap({ listening }),
        onError: (error) => this.setSnap({ error }),
        onStopped: () => this.setSnap({ on: false, listening: false }),
      });
    }
    this.setSnap({ on: true, error: null });
    this.voice.start();
  }

  toggleMic(): void {
    this.setMic(!this.snap.on);
  }

  // ---------------------------------------------------------------- flow

  private say(line: ScriptLine, opts: { quickReplies?: boolean } = {}): Promise<void> {
    this.postBot(line, opts);
    return speakLine(line);
  }

  private postBot(line: ScriptLine, opts: { quickReplies?: boolean } = {}) {
    this.store.dispatch({
      type: 'ADD_MESSAGE',
      message: { id: makeId(), from: 'bot', kind: 'text', text: line.roman, subtitle: line.en, quickReplies: opts.quickReplies },
    });
  }

  /**
   * Never post the same bot bubble twice in a row: use `alt` if the last bot
   * bubble already says `line`; with no alt, just speak it again without a new bubble.
   */
  private sayUnique(line: ScriptLine, alt?: ScriptLine, opts: { quickReplies?: boolean } = {}): Promise<void> {
    const last = lastBotText(this.s.messages);
    const chosen = last === line.roman && alt ? alt : line;
    if (last === chosen.roman) return speakLine(chosen);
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
      .ask({ utterance: text, role: 'bystander', memoryContext: buildMemoryContext(this.s) })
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
        void speak(res.reply, 'hi-IN');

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
        message: { id: makeId(), from: 'bot', kind: 'text', text: line.roman, subtitle: line.en },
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
    // Reassure by VOICE every 60 s. No new chat bubble - the pinned card shows the timer instead.
    this.reassureTimer = setInterval(() => {
      const s = this.s;
      if (s.caseId !== caseId || s.phase !== 'monitoring') {
        this.clearReassure();
        return;
      }
      // Never talk over the EMT / ER screens or a muted mic.
      if (!shouldSpeakReminder({ view: this.store.getLocal().view, micOn: this.snap.on })) return;
      this.reminders += 1;
      void speakLine(LINES.monitoring);
    }, REASSURE_INTERVAL_MS);
  }

  startCpr(): void {
    const s = this.s;
    if (!s.started || s.phase === 'cpr') return;
    this.clearReassure();
    cancelSpeech();
    if (!s.flags.includes('not_breathing')) this.store.dispatch({ type: 'ADD_FLAGS', flags: ['not_breathing'] as Flag[] });
    this.store.dispatch({ type: 'SET_BREATHING', value: 'no' });
    this.store.dispatch({ type: 'SET_PENDING_QUESTION', question: null });
    this.store.dispatch({ type: 'SET_NOISE', active: false });
    this.store.dispatch({ type: 'SET_PHASE', phase: 'cpr' });
    this.store.dispatch({ type: 'STEP_GIVEN', step: { id: 'cpr', roman: LINES.cprIntro.roman, en: `${LINES.cprIntro.en} (${CPR_BPM}/min)` } });
    metronome.start(CPR_BPM);
    this.cprToken += 1;
    void this.runCprLoop(this.cprToken, s.caseId);
  }

  private async runCprLoop(token: number, caseId: string | null) {
    const alive = () => this.cprToken === token && this.s.phase === 'cpr' && this.s.caseId === caseId;
    await this.say(LINES.cprIntro);
    let loops = 0;
    while (alive()) {
      await speakLine(LINES.cprCount, { rate: 1.2, cloud: false }); // keep the 110/min rhythm off the network
      if (!alive()) break;
      await wait(1200); // short gap so the mic can hear "saans aa gayi"
      loops += 1;
      if (loops % 4 === 0 && alive()) await speakLine(LINES.cprIntro);
    }
  }

  stopCpr(): void {
    if (this.s.phase !== 'cpr') return;
    this.cprToken += 1;
    metronome.stop();
    cancelSpeech();
    this.store.dispatch({ type: 'SET_BREATHING', value: 'yes' });
    this.enterMonitoring(LINES.cprStopped);
  }

  triggerNoiseFallback(): void {
    const s = this.s;
    if (!s.started || s.phase === 'cpr') return;
    const now = Date.now();
    if (s.noiseFallback && now - this.lastNoiseAt < 8000) return;
    this.lastNoiseAt = now;
    this.silenceCount = 0;
    this.store.dispatch({ type: 'SET_NOISE', active: true });
    this.store.dispatch({ type: 'SET_PENDING_QUESTION', question: 'breathing' });
    void this.sayUnique(LINES.noise, undefined, { quickReplies: true });
  }

  // ---------------------------------------------------------------- cleanup

  stopAll(): void {
    this.clearReassure();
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
