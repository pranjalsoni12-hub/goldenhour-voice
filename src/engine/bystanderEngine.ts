import { buildAiContext } from '../ai/aiContext';
import { createDefaultAi, type AiReplier, type AiResult } from '../ai/chatClient';
import { bystanderReplyOk, coachesCpr } from '../ai/guards';
import { cleanBystanderReply } from '../ai/safety';
import {
  ambulancePeriodicEtaLine,
  buildSteps,
  currentCardLine,
  LINES,
  lineKeyOf,
  offScriptLine,
  spokenLine,
  STEPS,
  STEP_CONFIRM,
  STEP_GAP_LABEL,
  locationLockedLine,
  nameThanksLine,
} from '../logic/firstAid';
import { extractCallerName } from '../logic/callerName';
import { locationLocked, lockedPlace } from '../logic/media';
import { ACCIDENT_SITE } from '../logic/geo';
import { etaMinutes, liveAmbulance } from '../logic/telemetry';
import { arrivalPlausible, stepCheckInDue } from '../logic/stepCoach';
import { GUIDE_CARDS, guideAlreadySent, recoveryGuideSafe } from '../logic/guides';
import {
  detectFlags,
  isAmbulanceArrived,
  isCountRequest,
  isAskWhatToDo,
  isQuestionLike,
  isBreathingHowTo,
  isBreathingYes,
  isCprHowTo,
  isCprUnknown,
  isDone,
  isHearingCheck,
  isNo,
  isPhotoOffer,
  isPhotoQuestion,
  isShortAnswer,
  isUnsure,
  isYes,
  isComingBack,
  unableReason,
  offScriptIntent,
  bloodOnlyFromHead,
  type OffScriptIntent,
} from '../logic/keywords';
import type { StoreHandle } from '../state/storeCore';
import { FLAG_META, type ChatMessage, type Dialect, type Flag, type GpsSource, type GuideId, type LocalState, type LockSource, type NoiseChip, type ScriptLine, type SharedState, type View } from '../types';
import { RoadNoiseGuard, type NoiseGuardLike } from '../audio/roadNoise';
import { IGNORED_LABEL, ignoreReason } from '../logic/ambient';
import { extractLandmark } from '../logic/landmarks';
import {
  asksForEnglish,
  asksForHindi,
  isArrivalConfirm,
  isCprFatigue,
  isLocationQuestion,
  isMouthToMouth,
  isPressureQuestion,
  isResumeCpr,
  isStopCpr,
  isBasicPhone,
} from '../logic/keywords';
import { cprFatigueLine, cprPausedLine, ENGLISH_ON, locationAnswerLine } from '../logic/firstAid';
import { extractIndicators } from '../logic/traumaIndicators';
import { noteIgnored } from '../logic/ignoredLog';
import { BROWSER_STT, GroqSttAdapter, SarvamSttAdapter, type SttAdapter, type SttCallbacks, type SttConfig } from '../audio/sttAdapter';
import { onSttStatsChange, sarvamBackingOff, setSttEngine } from '../audio/sttStats';
import { WisprWsAdapter } from '../audio/wisprWsAdapter';
import { makeCaseId, makeId } from '../utils/id';
import { downscaleImage, makeDemoPhoto } from '../utils/image';
import { videoPoster } from '../utils/video';
import { Emitter, wait } from '../utils/misc';
import { metronome } from '../voice/metronome';
import { speechRecognitionSupported, VoiceInput } from '../voice/recognition';
import { browserSttLang, onBrowserSttLangChange } from '../voice/sttLang';
import { liveGpsEnabled } from '../logic/liveGps';
import { buildMemoryContext } from '../memory/incidentMemory';
import { cancelSpeech, isSpeaking, prepareCloudVoice, prewarmSpeech, speak, speakLine } from '../voice/tts';
import { prepareCprCount } from '../voice/cprCountClips';
import { releaseBystanderAudio } from '../voice/audioOwner';
import { activeScreen } from '../logic/views';
import { initialMicState, isLowConfidence, type MicState } from './micState';

export const REASSURE_INTERVAL_MS = 60_000;
/** Gap after each voice count: 400 ms speaker cooldown + ~1.6 s of listening (the metronome keeps the 110/min beat). */
export const CPR_LISTEN_GAP_MS = 2000;
/** A line already spoken this recently is not spoken again. */
export const REPEAT_GUARD_MS = 5000;
/** A step card read this recently is not read again on a mere acknowledgement. */
export const CARD_REPEAT_MS = 20_000;
/** A card read this recently is never the answer to a question again ("say again" instead). */
export const QUESTION_CARD_MS = 30_000;
/** "कैसे देते हैं / कैसे करते हैं / how do I do it" - the how-to asked in other words. */
const CPR_HOW_DO_RE = /कैसे\s*(?:देते|करते|दें|करें|देना|करना)|\bkaise\s*(?:dete|karte|dena|karna)\b|\bhow\s*(?:do|to)\s*(?:i\s*)?(?:do|give)\s*(?:it|cpr)\b/i;
/** "बंद कर दो, नहीं आ रही सांस": an utterance that OPENS with a stop is a stop CPR request. */
const CPR_STOP_LEAD_RE = /^\s*(?:बंद\s*कर(?:\s*(?:दो|दीजिए|दीजिये|दें))?|बंद\s*(?:करो|करें|करिए)|रोक\s*(?:दो|दीजिए|दें)|band\s*kar(?:o|\s*do)|rok\s*do|ruk\s*jao|stop)\s*[,،।.!]/i;
const leadStop = (text: string) => CPR_STOP_LEAD_RE.test(text) && !isMouthToMouth(text);
/** Paused CPR: a bare "शुरू" / "start" (what her pause lines ask for) restarts the count. */
const CPR_BARE_START_RE = /^\s*(?:शुरू|सुरू|चालू|shuru|start)\s*(?:करो|करें|कीजिए|करिए|कर\s*दो|karo|kijiye)?\s*[.!।]?\s*$/i;
/** A stop request in CPR's first 2 s is her own count / intro heard back. */
export const CPR_STOP_GUARD_MS = 2000;
/** "साँस नहीं आ रही" in any word order: the patient is NOT breathing. */
const NOT_BREATHING_RE = /(?:साँस|सांस|saans|sans)\s*(?:अभी\s*भी\s*|abhi\s*bhi\s*)?(?:नहीं|नही|nahi|nahin)|(?:नहीं|नही|nahi)\s*(?:आ\s*रही|aa\s*rahi|चल\s*रही|chal\s*rahi)\s*(?:है\s*)?(?:साँस|सांस|saans)|not\s*breathing|no\s*breathing/i;
/** First-aid step for an injury the caller names. */
const STEP_FOR_FLAG: Partial<Record<Flag, string>> = { severe_bleeding: 'bleeding', suspected_head_injury: 'head', helmet_on: 'helmet' };
/** What an AI reply is about -> the step card that says it (checked in this order). */
const CARD_TOPICS: ReadonlyArray<readonly [RegExp, string, Flag]> = [
  [/सिर|सर |गर्दन|कान|नाक|\bhead\b|\bneck\b/i, 'head', 'suspected_head_injury'],
  [/खून|कपड़ा|कपडा|दबा|पट्टी|\bbleed|\bpressure\b/i, 'bleeding', 'severe_bleeding'],
  [/हेलमेट|\bhelmet\b/i, 'helmet', 'helmet_on'],
];
/** "अब / आगे / आप (misheard अब) क्या करूँ", "ab kya karu", "then what": the caller is ready for the next step. */
const asksForNext = (text: string) => /(?:^|\s)(?:अब|आगे|आप|फिर|ab|aage|aap|phir|then|next|now)(?:\s|$)/i.test(text.replace(/[?,.।!]/g, ' '));

/** Steps that coach an injury the caller described (they go first, safety folds into a clause). */
const INJURY_STEPS: ReadonlySet<string> = new Set(['helmet', 'head', 'bleeding']);
/** Scene safety as one short clause in front of the first injury step. */
const SAFETY_CLAUSE: ScriptLine = {
  roman: 'Sadak se hatkar surakshit rahiye.',
  dev: 'सड़क से हटकर सुरक्षित रहिए।',
  bun: 'सड़क से हटके बचके रओ।',
  en: 'Stay clear of the traffic.',
};
const joinLines = (a: ScriptLine, b: ScriptLine): ScriptLine => ({
  ...b,
  roman: `${a.roman} ${b.roman}`,
  dev: `${a.dev} ${b.dev}`,
  bun: a.bun && b.bun ? `${a.bun} ${b.bun}` : b.bun,
  en: `${a.en} ${b.en}`,
});

export const CPR_BPM = 110;
/** Voice-only call: a live ETA after this many spoken agent turns (one more if the turn was a question). */
export const ETA_EVERY_TURNS = 3;

/** Guide announcements on a voice-only call: the same instruction, no "I've sent it on WhatsApp". */
const VOICE_GUIDE: Record<GuideId, ScriptLine> = {
  cpr: LINES.guideCprVoice,
  bleeding: LINES.guideBleedingVoice,
  recovery: LINES.guideRecoveryVoice,
};
const isQuestionLine = (line: ScriptLine) => /\?\s*$/.test(line.dev);

/** What a conversational turn would have said, held back while the AI is asked (the fallback script). */
type CaptureOp =
  | { kind: 'post'; line: ScriptLine; opts: { quickReplies?: boolean } }
  | { kind: 'speak'; line: ScriptLine }
  | { kind: 'aside'; line: ScriptLine };
const hasSpeech = (ops: readonly CaptureOp[]) => ops.some((o) => o.kind !== 'post');
/** The spoken text of a script (sent to the AI as plannedInstruction). */
const scriptText = (ops: readonly CaptureOp[]) =>
  ops
    .filter((o) => o.kind !== 'post')
    .map((o) => o.line.dev)
    .join(' ');
const QUESTION_INTENTS = new Set(['qa', 'eta', 'photo']);
const isFlag = (f: string): f is Flag => f in FLAG_META;

/** Everything a pending AI turn needs to finish after the network wait. */
interface AiTurnState {
  caseId: string | null;
  turn: number;
  text: string;
  /** The deterministic pass's fallback script. */
  script: CaptureOp[];
  ctx: Record<string, unknown>;
  awaitingConscious: boolean;
  /** Step index before and after the deterministic pass (an AI advance never doubles it). */
  stepBefore: number;
  stepAfter: number;
  /** Intake talk the AI judges (start first aid or not); run only if the AI gives no usable reply. */
  deferred: (() => void) | null;
}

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
  private micRestartTimer: ReturnType<typeof setTimeout> | undefined;
  private micRestarts: number[] = [];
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
  /** Turn number of the last spoken acknowledgement (one every 3 turns at most). */
  private lastAckTurn = -10;
  /** Case whose opening line (name + place) awaits the caller's first reply. */
  private openingAsk: string | null = null;
  /** Case whose name question is still open (only the first reply can be a bare name). */
  private nameAsk: string | null = null;
  /** Case for which the SMS live-link line was said (once per call). */
  private smsSaid: string | null = null;
  /** Location asked at (for the non-blocking re-ask) and how many re-asks so far (max 2). */
  private lastLocationAskAt = 0;
  private locationAsks = 0;
  /** Live-link pin locked with no photo / video yet: the media nudge is due at this time. */
  private mediaNudgeDueAt = 0;
  /** Missing-item nudges already said this call ("location", "media"). */
  private nudged = new Set<string>();
  /** CPR began at (a stop request in its first 2 s is her own count echoing, never the caller). */
  private cprStartedAt = 0;
  private cprIntroPlaying = false;
  private lastPausedReminderAt = 0;
  /** Caller turns heard this call (the SMS line waits for the first reply). */
  private callerTurns = 0;
  /** Case whose Red Cross response + breathing question was asked. */
  private responseAsked: string | null = null;
  /** Case whose "क्या मरीज़ होश में है?" re-prompt is waiting for a bare yes / no. */
  private consciousAsk: string | null = null;
  /** Guides already spoken on a voice-only call (`caseId:guide`). */
  private voiceGuides = new Set<string>();
  /** Step whose "क्या आपने … कर लिया?" confirmation was asked (a bare "हाँ" then means done). */
  private stepConfirmAsked: string | null = null;
  /** Last caller speech / agent line (silence check-in clock) and the last check-in. */
  private lastActivityAt = 0;
  private lastCheckInAt = 0;
  private checkInTimer: ReturnType<typeof setInterval> | undefined;
  /** Case whose "has the ambulance reached you?" question is waiting for a yes. */
  private arrivalAsk: string | null = null;
  /** Case whose "which place / landmark are you near?" question is open (asked once per case). */
  private landmarkAsk: string | null = null;
  /** Live call (mic + live telemetry), not a scripted demo / test run. */
  private liveCall = false;
  /** Spoken agent turns since the last ETA was spoken (voice-only periodic ETA). */
  private turnsSinceEta = 0;
  /** ETA lines (dispatch, answers, milestone, periodic): they reset the count instead of adding to it. */
  private etaLines = new WeakSet<ScriptLine>();
  /** Open while a conversational turn's scripted lines are held back for the AI (synchronous only). */
  private capture: CaptureOp[] | null = null;

  constructor(store: StoreHandle, opts: { ai?: AiReplier; noiseGuard?: NoiseGuardLike | null } = {}) {
    super(initialMicState());
    this.store = store;
    this.ai = opts.ai ?? createDefaultAi();
    this.noise = opts.noiseGuard !== undefined ? opts.noiseGuard : typeof window !== 'undefined' ? new RoadNoiseGuard() : null;
    this.suspended = activeScreen(store.getLocal()) !== 'bystander';
    // Sarvam backoff ended (or started elsewhere): switch recogniser while the mic is on.
    onSttStatsChange(() => {
      if (this.voice && this.snap.on && this.voice.kind !== this.activeStt().adapter) this.restartStt();
    });
    // हिं / En toggle (browser recogniser only): a fresh recogniser in the new language.
    onBrowserSttLangChange((screen) => {
      if (screen === 'bystander' && this.voice?.kind === 'browser' && this.snap.on) this.restartStt();
    });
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
      // Never after the handoff: the bystander is silent while the EMT / ER screens are presented.
      if (amb?.milestoneAt && this.milestoneSpoken !== this.store.getState().caseId && this.ownsCase && !this.locked) {
        this.milestoneSpoken = this.store.getState().caseId;
        this.uncaptured(() => this.speakAside(this.etaLine(LINES.ambulanceNear)));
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
    return !this.suspended && activeScreen(this.store.getLocal()) === 'bystander' && !this.locked && this.s.callEndedAt === null;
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
    // Same tap: wake the cloud-voice probe, unlock HTML audio and pre-generate the opening line,
    // so line 1 is the agent's (Sarvam) voice too - never the robotic browser voice.
    prepareCloudVoice([{ text: spokenLine(LINES.greeting, this.dialect).dev || LINES.greeting.roman }], { dialect: this.dialect });
    this.stopAll();
    this.liveCall = !opts.demo;
    const caseId = makeCaseId();
    this.store.dispatch({ type: 'START', caseId });
    this.ownedCase = caseId;
    // No location until the caller gives one: the approximate corridor quietly (for the maps),
    // never a pin and never a dispatch. The 108 unit leaves only when the place is locked.
    this.store.dispatch({ type: 'SET_GPS', messageId: makeId(), gps: { ...FALLBACK_GPS, accuracy: null, source: 'fallback' }, silent: true });
    if (!opts.demo) this.setMic(true);
    // Live call: when the 108 unit reaches the scene (telemetry), the bystander is told and the
    // crew takes over - never "ambulance aa rahi hai" minutes after it arrived.
    if (!opts.demo) this.watchScene(caseId);
    // The next few fixed lines are generated in the background so they play without a wait.
    const dialect = this.dialect;
    void prewarmSpeech(
      [LINES.smsLink, LINES.askResponse, STEPS.safety, LINES.guideCprVoice, LINES.cprIntro].map((l) => ({ text: spokenLine(l, dialect).dev || l.roman })),
      { dialect },
    );
    // Word 1: Good Samaritan, then the caller's name (records) and the place (dispatch).
    this.openingAsk = caseId;
    this.nameAsk = caseId;
    this.landmarkAsk = caseId;
    this.lastLocationAskAt = Date.now();
    if (this.checkInTimer === undefined) this.checkInTimer = setInterval(() => this.checkInTick(), 1000);
    await this.say(LINES.greeting);
    if (this.s.caseId !== caseId) return;
    void prepareCprCount(this.s.bystanderLang === 'en' ? 'en' : 'hi', dialect); // the count, in her voice
  }

  /**
   * The caller's phone: opened the SMS live link (true) or a basic / keypad phone (false), said
   * on the call or switched in Demo ▾. Acknowledged once; the call itself never changes.
   */
  setSmartphone(available: boolean, opts: { silent?: boolean } = {}): void {
    const s = this.s;
    if (!s.started || this.locked) return;
    // Demo "Force Basic Phone": a basic phone has no live link, whatever is tapped.
    if (available && s.demoFallbacks?.basicPhone) return;
    if (s.smartphone === available) return;
    this.store.dispatch({ type: 'SET_SMARTPHONE', available });
    if (opts.silent) return;
    const ack = available ? LINES.linkOpened : LINES.basicPhoneOk;
    this.uncaptured(() => {
      this.postBot(ack);
      this.speakAside(ack);
    });
  }

  /** The caller tapped "Open Link" in the SMS: the browser companion opens, the call goes on. */
  openLink(): void {
    this.setSmartphone(true);
  }

  /**
   * Lock the scene location (a landmark said on the call, or the live link's pin): the 108 unit
   * is dispatched in the same step and the dispatch is announced once, with its live ETA.
   * `speak: false` returns the line for the caller to say in order (the opening turn).
   */
  private lockLocation(source: LockSource, text: string, extra: { quote?: string; gps?: { lat: number; lng: number; accuracy: number | null; source: GpsSource } } = {}, speak = true): ScriptLine | null {
    const s = this.s;
    if (!s.started || this.locked || locationLocked(s)) return null;
    this.landmarkAsk = null;
    this.store.dispatch({ type: 'LOCK_LOCATION', source, text, quote: extra.quote, gps: extra.gps, messageId: makeId() });
    if (source === 'link_pin') this.mediaNudgeDueAt = Date.now() + 20_000;
    const line = this.etaLine(locationLockedLine(source === 'spoken_landmark' ? text : null, this.etaMins() ?? 1));
    if (!speak) return line;
    this.uncaptured(() => this.postBot(line));
    // After this turn's own lines (CPR started in the same breath queues it between counts).
    queueMicrotask(() => this.speakAside(line));
    return line;
  }

  /**
   * Companion "Share Location": the phone's GPS (live GPS opt-in), else the simulated phone pin on
   * the demo corridor. Demo "Force No GPS" never overrides: the caller is asked for a landmark.
   */
  async shareLocation(): Promise<'locked' | 'unavailable' | 'already'> {
    const s = this.s;
    if (!s.started || this.locked) return 'unavailable';
    if (s.demoFallbacks?.noGps) return 'unavailable';
    if (locationLocked(s)) return 'already';
    if (s.smartphone === null) this.setSmartphone(true, { silent: true });
    const caseId = s.caseId;
    let fix: { lat: number; lng: number; accuracy: number | null; source: GpsSource } = { ...FALLBACK_GPS, accuracy: 15, source: 'demo' };
    if (liveGpsEnabled() && typeof navigator !== 'undefined' && 'geolocation' in navigator) {
      const pos = await new Promise<GeolocationPosition | null>((resolve) =>
        navigator.geolocation.getCurrentPosition(resolve, () => resolve(null), { enableHighAccuracy: true, timeout: 8000, maximumAge: 60_000 }),
      );
      if (!pos) return 'unavailable';
      fix = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: Math.round(pos.coords.accuracy), source: 'device' };
    }
    if (this.s.caseId !== caseId || locationLocked(this.s)) return 'already';
    this.lockLocation('link_pin', 'Live link pin', { gps: fix });
    return 'locked';
  }

  /** Mark a line as an ETA update (it resets the voice-only periodic ETA count). */
  private etaLine(line: ScriptLine): ScriptLine {
    this.etaLines.add(line);
    return line;
  }

  /** Off-script answer line; the ETA answer is marked so it is never repeated by the periodic one. */
  private offLine(intent: OffScriptIntent): ScriptLine {
    // "कब आएगी?" with no location locked: nothing is on its way - say so, and how to fix it.
    if (intent === 'eta' && !locationLocked(this.s)) return this.locationTruth();
    const line = offScriptLine(intent, this.liveState());
    return intent === 'eta' ? this.etaLine(line) : line;
  }

  /** No location locked yet: the honest answer (and the place question is open again). */
  private locationTruth(): ScriptLine {
    this.landmarkAsk = this.s.caseId;
    this.lastLocationAskAt = Date.now();
    return locationAnswerLine(null, { link: this.s.smartphone !== false });
  }

  /** Voice-only call: the live ETA to append now, or null (not due, not voice-only, unit at the scene). */
  private duePeriodicEta(): ScriptLine | null {
    if (this.s.smartphone !== false || this.turnsSinceEta < ETA_EVERY_TURNS) return null;
    const line = ambulancePeriodicEtaLine(liveAmbulance(this.s, Date.now()));
    return line ? this.etaLine(line) : null;
  }

  /** Post and speak a periodic ETA: between counts during CPR, else right away in the queue. */
  private sendPeriodicEta(line: ScriptLine): void {
    this.turnsSinceEta = 0;
    this.postBot(line);
    if (this.s.phase === 'cpr') this.enqueueAside(line);
    else void this.speakNow(line);
  }

  /** Same state with the ambulance at its live position (voice answers use current numbers). */
  private liveState(): SharedState {
    const s = this.s;
    return s.ambulance ? { ...s, ambulance: liveAmbulance(s, Date.now()) } : s;
  }

  /** Spoken without breaking CPR: between counts during CPR, else straight away. */
  private speakAside(line: ScriptLine): void {
    if (!this.canSpeak()) return;
    if (this.s.phase === 'cpr') this.enqueueAside(line);
    else void this.voiceLine(line);
  }

  /** Said in order now, or between counts during CPR (posted either way). */
  private sayOrAside(line: ScriptLine): void {
    if (this.s.phase === 'cpr') {
      this.postBot(line);
      this.enqueueAside(line);
    } else void this.say(line);
  }

  // ---------------------------------------------------------------- input

  /** One final speech result (or a scripted demo line). */
  handleUtterance(rawText: string, confidence: number): void {
    const text = rawText.trim();
    if (!text || !this.s.started || this.locked || this.s.callEndedAt !== null) return;
    // An airport PA ("Final boarding call for IndiGo"), another-script transcript or a bare
    // "okay" with no question open is not the caller: no bubble, no reply, no state change.
    const pending = this.s.pendingQuestion !== null || this.openingAsk !== null || this.consciousAsk !== null || this.s.phase === 'steps' || this.arrivalAsk !== null || this.landmarkAsk !== null;
    const why = ignoreReason(text, { pending });
    if (why) {
      noteIgnored('bystander', text, why);
      this.setSnap({ lastHeard: IGNORED_LABEL });
      return;
    }
    this.silenceCount = 0;
    this.lastActivityAt = Date.now();
    this.turn += 1;
    this.callerTurns += 1;
    this.setSnap({ lastHeard: text });

    const low = isLowConfidence(confidence);
    this.store.dispatch({
      type: 'ADD_MESSAGE',
      message: { id: makeId(), from: 'bystander', kind: 'text', text, lowConfidence: low },
    });

    // Deterministic, always local, always first: flags -> triage -> ER pre-alert (reducer).
    const found = detectFlags(text);
    // Voice-reported trauma cues ("कान से खून", "कमर टेढ़ी") reach the EMT, ER and Hub at once -
    // the basic-phone fallback for photos.
    const indicators = extractIndicators(text);
    if (indicators.length) this.store.dispatch({ type: 'ADD_VOICE_INDICATORS', indicators });
    const critical = found.includes('not_breathing') || isCprUnknown(text);

    // The caller's name, for the records (asked in line 1): captured whenever said, never asked
    // again, never in the way of care. Declining it is fine - Anonymous (Good Samaritan).
    const opening = this.openingAsk === this.s.caseId && this.s.phase === 'intake';
    const named = this.s.callerName ? null : extractCallerName(text, this.nameAsk === this.s.caseId);
    this.openingAsk = null;
    this.nameAsk = null;
    if (named) this.store.dispatch({ type: 'SET_CALLER_NAME', name: named.kind === 'name' ? named.name : null, anonymous: named.kind === 'anonymous' });

    // "कीपैड फ़ोन है / स्मार्टफोन नहीं है / लिंक नहीं खुल रहा": voice only from now (0 ms).
    const basic = this.s.smartphone !== false && isBasicPhone(text) && !critical;
    if (basic) this.setSmartphone(false);

    // A landmark the caller said ("सिल्क बोर्ड के पास") locks the location and dispatches the unit.
    const place = locationLocked(this.s) ? null : extractLandmark(text);

    // Word 1 asked for the name and the place: answer that turn in order - thanks, the dispatch,
    // the SMS link, then the Red Cross check. A first reply about the patient goes on below.
    if (opening && !critical && (named || place)) {
      const lines: ScriptLine[] = [];
      if (named?.kind === 'name') lines.push(nameThanksLine(named.name, !place));
      else if (named?.kind === 'anonymous') lines.push(place ? LINES.anonymousOk : joinLines(LINES.anonymousOk, LINES.askLandmark));
      const lockLine = place ? this.lockLocation('spoken_landmark', place.text, { quote: place.quote }, false) : null;
      if (lockLine) lines.push(lockLine);
      if (this.smsDue()) {
        lines.push(LINES.smsLink);
        this.smsSaid = this.s.caseId;
      }
      const onlyRecords = !found.length && !isQuestionLike(text) && !isAmbulanceArrived(text);
      if (onlyRecords && place) {
        this.consciousAsk = this.s.caseId;
        this.responseAsked = this.s.caseId;
        lines.push(LINES.askResponse);
      }
      if (!place) this.lastLocationAskAt = Date.now();
      this.uncaptured(() => lines.forEach((l) => void this.say(l)));
      if (onlyRecords) return;
    } else if (place) {
      this.lockLocation('spoken_landmark', place.text, { quote: place.quote });
      // "सिल्क बोर्ड के पास" and nothing else: the dispatch line is the whole answer.
      if (!found.length && !isQuestionLike(text) && text.split(/\s+/).length <= 8 && this.s.phase !== 'cpr') {
        if (this.s.phase === 'intake' && this.consciousAsk === null && this.s.pendingQuestion === null && this.responseAsked !== this.s.caseId) {
          this.consciousAsk = this.s.caseId;
          this.responseAsked = this.s.caseId;
          queueMicrotask(() => void this.say(LINES.askResponse));
        }
        return;
      }
    } else if (basic && !found.length && !isQuestionLike(text)) {
      if (this.s.phase === 'intake' && !locationLocked(this.s)) {
        this.landmarkAsk = this.s.caseId;
        this.lastLocationAskAt = Date.now();
        void this.say(LINES.askLandmark);
      }
      return;
    } else if (named && !found.length && !isQuestionLike(text) && text.split(/\s+/).length <= 6) {
      // A name said later on its own ("मेरा नाम राहुल है"): a short thanks, nothing else.
      if (named.kind === 'name') void this.say(nameThanksLine(named.name, false));
      else void this.say(LINES.anonymousOk);
      return;
    }

    // "Ambulance aa gayi" ends the bystander's job - even when heard over road noise - but only
    // when the live unit can actually be there (a PA-noise "108 आ गई एम्बुलेंस" 12 s into a call
    // once ended it). Otherwise one question: "has it reached you?"; a yes hands off.
    // "हाँ पहुँच गई है" / "पहुंच गई" / "आ गई है" answer "has it reached you?" (a live test had
    // three of them go unanswered).
    const confirmsArrival = this.arrivalAsk === this.s.caseId && isArrivalConfirm(text) && !found.includes('not_breathing');
    if (isAmbulanceArrived(text) || confirmsArrival) {
      if (found.length) this.store.dispatch({ type: 'ADD_FLAGS', flags: found });
      // Nothing dispatched yet (no location) or the live unit still far away: ask once.
      if (!confirmsArrival && this.liveCall && (!locationLocked(this.s) || !arrivalPlausible(this.s, Date.now()))) {
        this.arrivalAsk = this.s.caseId;
        void this.sayUnique(LINES.arrivalCheck);
        return;
      }
      this.arrivalAsk = null;
      this.store.dispatch({ type: 'HANDOFF', by: 'bystander' });
      return;
    }
    if (this.arrivalAsk !== null && !found.length) {
      this.arrivalAsk = null;
      if (isNo(text)) {
        void this.sayUnique(currentCardLine(this.s).line);
        return;
      }
    }
    if (low) {
      // A panicked, noisy "saans nahi aa rahi" must still start CPR (IFRC: if unsure, start CPR).
      if (critical) {
        if (found.length) this.store.dispatch({ type: 'ADD_FLAGS', flags: found });
        this.startCpr();
        return;
      }
      // While a short answer is awaited, a quiet "नहीं" is that answer - not road noise.
      if (!this.lowConfidenceAnswer(text)) {
        this.triggerNoiseFallback();
        return;
      }
    }

    // Zero-LLM fast path: life-saving and unambiguous turns are answered by the script at once
    // (CPR in 0 ms, breathing back, stop / resume CPR, language, step done / next).
    if (this.scriptedOnly(text, found)) {
      this.deterministicTurn(text, found);
      return;
    }
    // AI on: state changes now (scripted lines held back), the AI's own words after one call.
    if (this.ai.status() === 'on') {
      this.aiTurn(text, found);
      return;
    }
    this.deterministicTurn(text, found);
  }

  /** The SMS live-link line is still owed: once per call, smartphone unknown, not a basic phone. */
  private smsDue(): boolean {
    const s = this.s;
    return this.smsSaid !== s.caseId && s.smartphone === null && !s.demoFallbacks?.basicPhone;
  }

  /**
   * The 0 ms fast path - only life-critical, unambiguous turns and plain ANSWERS (never a question):
   * CPR start, breathing back, stop / resume CPR, the language switch, and step "हो गया" / yes /
   * no. Every question and off-script turn goes to the connected AI with the live context (the
   * scripted answer rides along as plannedInstruction, and is the fallback if the AI fails).
   */
  private scriptedOnly(text: string, found: Flag[]): boolean {
    const s = this.s;
    if (found.includes('not_breathing') || isCprUnknown(text) || isCountRequest(text)) return true;
    if (asksForEnglish(text) || asksForHindi(text)) return true;
    if (s.phase === 'cpr' && (isStopCpr(text) || leadStop(text) || isResumeCpr(text) || isCprFatigue(text))) return true;
    if (s.phase === 'cpr' && s.cprPausedAt !== null && CPR_BARE_START_RE.test(text)) return true;
    if ((s.phase === 'cpr' || s.pendingQuestion === 'breathing') && isBreathingYes(text)) return true;
    if (s.phase === 'cpr' && isComingBack(text)) return true;
    // CPR paused and the caller cannot do it: the one-sentence how-to, at once (never a model's wording).
    if (s.phase === 'cpr' && s.cprPausedAt !== null && (isCprHowTo(text) || CPR_HOW_DO_RE.test(text))) return true;
    // "कर दी, अब आगे बताइए" is a step done (an answer), even worded like a question.
    return s.phase === 'steps' && !s.noiseFallback && (isDone(text) || unableReason(text) !== null || (this.stepConfirmAsked !== null && (isYes(text) || isNo(text))) || (isAskWhatToDo(text) && asksForNext(text)));
  }

  /**
   * Low-confidence speech that is still worth answering: the WhatsApp / consciousness question
   * is awaited, or a pending yes / no question gets a clear short yes / no. Offline it must also
   * resolve deterministically; with the AI on, the AI may resolve natural phrasing.
   */
  private lowConfidenceAnswer(text: string): boolean {
    const s = this.s;
    const waiting = this.consciousAsk === s.caseId && s.phase === 'intake';
    const yesNo = isShortAnswer(text) && text.length >= 2 && !isUnsure(text) && (isYes(text) || isNo(text));
    if ((s.pendingQuestion === 'breathing' || s.pendingQuestion === 'bleeding') && yesNo) return true;
    if (!waiting) return false;
    if (this.ai.status() === 'on') return true;
    return yesNo;
  }

  /** The scripted turn: language, the consciousness answer, flags, then the first-aid router. */
  private deterministicTurn(text: string, found: Flag[]): void {
    // Language: English only when the caller asks for it; "हिंदी में बोलिए" switches back.
    if (asksForEnglish(text) && this.s.bystanderLang !== 'en') {
      this.store.dispatch({ type: 'SET_BYSTANDER_LANG', lang: 'en' });
      void this.say(ENGLISH_ON);
      if (this.s.phase === 'steps' || this.s.phase === 'monitoring') void this.say(currentCardLine(this.s).line);
      return;
    }
    if (asksForHindi(text) && this.s.bystanderLang === 'en') {
      this.store.dispatch({ type: 'SET_BYSTANDER_LANG', lang: 'hi' });
      void this.say(LINES.hindiBack);
      if (this.s.phase === 'steps' || this.s.phase === 'monitoring') void this.say(currentCardLine(this.s).line);
      return;
    }
    // "क्या मरीज़ होश में है, बोल रहा है या हिल रहा है…?" -> a bare "नहीं" means unresponsive, a bare
    // "हाँ" continues intake.
    if (this.consciousAsk !== null) {
      const asked = this.consciousAsk === this.s.caseId && this.s.phase === 'intake';
      this.consciousAsk = null;
      if (asked && !found.length && isShortAnswer(text) && !isUnsure(text)) {
        if (isNo(text)) {
          this.store.dispatch({ type: 'ADD_FLAGS', flags: ['unconscious'] });
          this.beginSteps();
          return;
        }
        if (isYes(text)) {
          this.askBleeding();
          return;
        }
      }
    }
    if (found.length) this.store.dispatch({ type: 'ADD_FLAGS', flags: found });
    this.routeDeterministic(text, found);
  }

  /** Zero-key flow (Docker, tests) - and the fallback whenever an AI turn fails. */
  private routeDeterministic(text: string, found: Flag[]): void {
    const s = this.s;

    if (s.phase === 'cpr') {
      // First "साँस आ गई" / "आने लगी" stops CPR - never asked to repeat it.
      if (isBreathingYes(text) || isComingBack(text)) {
        this.stopCpr();
        return;
      }
      // An explicit stop ALWAYS pauses the count at once - the caller is in charge, breathing back
      // or not ("साँस नहीं आ रही, CPR बंद करिए" gets a calm "say 'शुरू' to restart"); "फिर से शुरू" /
      // "शुरू" starts it again. A stop heard while her intro plays or in CPR's first 2 s is her own
      // voice, never the caller.
      if ((isStopCpr(text) || leadStop(text)) && !s.cprPausedAt) {
        if (this.cprIntroPlaying || Date.now() - this.cprStartedAt < CPR_STOP_GUARD_MS) return;
        const noBreath = found.includes('not_breathing') || NOT_BREATHING_RE.test(text);
        this.pauseCpr(noBreath ? LINES.cprPausedNoBreath : undefined);
        return;
      }
      if (s.cprPausedAt) {
        if (isResumeCpr(text) || CPR_BARE_START_RE.test(text) || found.includes('not_breathing') || isCountRequest(text)) {
          this.resumeCpr();
          return;
        }
        // Paused CPR never traps the caller: "सीपीआर देना नहीं आता / कैसे देते हैं / सिखाइए" gets one
        // clear sentence (then she waits for "शुरू"); a hearing check, a location question or an
        // off-script worry is answered at once (asides between counts would wait for a count
        // that is not running).
        if (isCprHowTo(text) || CPR_HOW_DO_RE.test(text)) {
          void this.sayUnique(LINES.cprPausedTeach);
          return;
        }
        if (isMouthToMouth(text)) {
          void this.sayUnique(LINES.mouthToMouth);
          return;
        }
        if (isHearingCheck(text)) {
          void this.sayUnique(LINES.hearingOk);
          return;
        }
        if (isLocationQuestion(text)) {
          this.answerLocation();
          return;
        }
        const pausedAside = offScriptIntent(text);
        if (pausedAside) void this.sayUnique(this.offLine(pausedAside));
        return;
      }
      if (isMouthToMouth(text)) {
        this.queueCprAside(LINES.mouthToMouth); // in full, between counts - CPR never stops for it
        return;
      }
      if (isLocationQuestion(text)) {
        this.answerLocation(); // the locked place + ETA, or the truth - between counts
        return;
      }
      // "थक गया" / "मैंने try कर लिया, नहीं आ रही" / a repeated "साँस नहीं आ रही": one short
      // encouragement between counts - never the whole CPR intro again.
      if (isCprFatigue(text) || found.includes('not_breathing')) {
        this.cprEncourage();
        return;
      }
      if (found.includes('severe_bleeding') && this.cprBleedingAside()) return;
      if (isCprHowTo(text)) {
        this.queueCprAside(LINES.cprTeach); // never silence for "teach me" in the middle of CPR
        return;
      }
      if (isCountRequest(text)) {
        this.queueCprAside(LINES.cprCountNow); // she is counting: say so, the count goes on
        return;
      }
      const aside = offScriptIntent(text);
      if (aside) this.queueCprAside(this.offLine(aside));
      return;
    }
    if (found.includes('not_breathing') || isCprUnknown(text)) {
      this.startCpr();
      return;
    }
    if (isMouthToMouth(text)) {
      void this.sayUnique(LINES.mouthToMouth);
      return;
    }
    if (isLocationQuestion(text)) {
      this.answerLocation();
      return;
    }
    // "कपड़ा दबा के रखूँ?": ear / nose / split head - gentle cloth only; limbs - firm pressure.
    if (isPressureQuestion(text) && this.bleedingContext(text)) {
      void this.sayUnique(this.headBleed(text) ? LINES.headBleedRule : LINES.limbBleedRule);
      return;
    }
    // "आप गिनती गिनिए": the CPR count - at once when breathing has stopped, else check first.
    if (isCountRequest(text)) {
      if (s.breathing === 'no') this.startCpr();
      else {
        this.store.dispatch({ type: 'SET_PENDING_QUESTION', question: 'breathing' });
        void this.sayUnique(LINES.countNeedsCheck);
      }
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

    // "कपड़ा नहीं है" / "नहीं हो पा रहा" / "patient trapped": reassure, log the gap for the EMT,
    // and move on to the next safe step (never stuck on a step that cannot be done).
    const stepNow = s.phase === 'steps' && !s.noiseFallback ? s.steps[s.stepIndex] : undefined;
    const unable = stepNow && stepNow.id !== 'breathing_check' ? unableReason(text) : null;
    if (stepNow && unable) {
      this.markStepUnable(stepNow.id, unable);
      return;
    }
    // "क्या आपने सिर स्थिर रख लिया है?" -> "हाँ" = done; "नहीं" = say the step again.
    if (stepNow && this.stepConfirmAsked === stepNow.id && stepNow.id !== 'breathing_check' && !found.length) {
      if (isYes(text) && !isNo(text)) {
        this.advance('voice');
        return;
      }
      if (isNo(text)) {
        this.stepConfirmAsked = null;
        void this.sayUnique(joinLines(stepNow, LINES.stepDoneHint));
        return;
      }
    }
    // A bare "ठीक है" / "अच्छा" on a step: confirm it was done before moving on.
    if (stepNow && stepNow.id !== 'breathing_check' && !found.length && !isDone(text) && ignoreReason(text) === 'filler') {
      this.askStepConfirm(stepNow.id);
      return;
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
      const voiceOnly = s.smartphone === false; // basic phone: the EMT takes the photos
      if (isPhotoOffer(text)) {
        // "मैं आपको फोटो भेजूं?" -> "Send Photo" in the SMS link.
        void this.sayUnique(voiceOnly ? LINES.photoAnswerVoice : LINES.photoOffer);
        return;
      }
      if (isPhotoQuestion(text)) {
        void this.sayUnique(voiceOnly ? LINES.photoAnswerVoice : LINES.photoAnswer);
        return;
      }
      if (isAskWhatToDo(text)) {
        // "अब क्या करूँ?" after a step was given = ready for the next one (never a word-for-word
        // repeat of the card). The breathing check stays a question until it is answered.
        const step = s.phase === 'steps' ? s.steps[s.stepIndex] : undefined;
        if (step && step.id !== 'breathing_check' && !s.noiseFallback && asksForNext(text)) {
          this.advance('voice');
          return;
        }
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
        else if (this.responseAsked !== s.caseId) {
          // Red Cross order: response and normal breathing first, then bleeding.
          this.responseAsked = s.caseId;
          this.consciousAsk = s.caseId;
          void this.say(LINES.askResponse);
        } else this.askBleeding();
        return;
      case 'steps':
        if (found.length) {
          this.mergeNewFlagsIntoSteps();
          // "करना क्या है, सिर से खून निकल रहा है" asks about THAT injury: answer it now.
          if (isQuestionLike(text) && this.answerNamedInjury(found)) return;
          // "कान से खून निकल रहा है" again: that injury's rule, never "बस यही करते रहिए".
          if (found.every((f) => this.s.stepsGiven.some((g) => g.id === STEP_FOR_FLAG[f])) && this.answerNamedInjury(found, true)) return;
          this.ackThenStep();
        } else if (s.steps[s.stepIndex]?.id === 'breathing_check') {
          void this.sayUnique(LINES.askBreathingYesNo, LINES.askBreathingYesNoAlt);
        } else if (isQuestionLike(text)) {
          // A question the script cannot answer (the AI is off or failed): never the same warning
          // again as if it were the answer - the card only if not said in the last 30 s.
          const card = currentCardLine(this.s).line;
          void this.sayUnique(this.saidWithin(card, QUESTION_CARD_MS) ? LINES.sayAgain : card);
        } else {
          this.ackThenStep();
        }
        return;
      case 'monitoring':
        if (found.includes('severe_bleeding')) this.sayBleeding();
        else if (found.includes('suspected_head_injury')) void this.sayUnique(STEPS.head);
        else if (isQuestionLike(text)) void this.sayUnique(this.saidWithin(LINES.monitoring, QUESTION_CARD_MS) ? LINES.sayAgain : currentCardLine(s).line);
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
    void this.sayUnique(this.offLine(intent));
    // "कब आएगी?" with no location: the truth (give the place) is the whole answer.
    if (s.phase === 'intake') return intent === 'eta' && !locationLocked(s);
    // The answer IS the reply: the step card is not read again on top of it (a live test had the
    // ETA answer followed at once by the same ear warning, again and again). It comes back only
    // when the caller asks what to do, or after the card's own silence check-in.
    return true;
  }

  /**
   * Short human acknowledgement, then the current step - never a dead end. The ack is used at
   * most once every 3 turns, and a step read in the last 20 s becomes a short nudge instead.
   */
  private ackThenStep(): void {
    const card = currentCardLine(this.s).line;
    if (this.saidWithin(card, CARD_REPEAT_MS)) {
      void this.sayUnique(LINES.keepGoing);
      return;
    }
    if (this.turn - this.lastAckTurn > 2) {
      const chosen = this.lastAck === LINES.ackStep ? LINES.ackStepAlt : LINES.ackStep;
      this.lastAck = chosen;
      this.lastAckTurn = this.turn;
      void this.say(chosen);
    }
    void this.sayUnique(card);
  }

  /**
   * The caller asked about an injury they just named ("खून निकल रहा है, करना क्या है?"):
   * bring that injury's step forward and read it now. False when it has no pending step.
   */
  private answerNamedInjury(found: Flag[], given = false): boolean {
    const s = this.s;
    for (const flag of found) {
      const id = STEP_FOR_FLAG[flag];
      if (!id) continue;
      if (given) {
        const step = s.steps.find((st) => st.id === id);
        if (!step) continue;
        void this.voiceLine(step); // the rule for that injury again, as the answer
        this.postBot(step);
        return true;
      }
      const at = s.steps.findIndex((st, i) => i >= s.stepIndex && st.id === id);
      if (at < 0) continue;
      if (at > s.stepIndex) {
        const steps = [...s.steps];
        const [step] = steps.splice(at, 1);
        steps.splice(s.stepIndex, 0, step);
        this.store.dispatch({ type: 'SET_STEPS', steps, index: s.stepIndex });
        this.presentStep();
      } else {
        void this.sayUnique(currentCardLine(this.s).line);
      }
      return true;
    }
    return false;
  }

  /** This line was handed to the voice within the last `ms`. */
  private saidWithin(line: ScriptLine, ms: number): boolean {
    const at = this.lastSaid.get(line.dev || line.roman);
    return at !== undefined && Date.now() - at < ms;
  }

  /** Off-script question during CPR: post it now, speak it after the current count. */
  private queueCprAside(line: ScriptLine): void {
    this.postBot(line);
    this.enqueueAside(line);
  }

  private enqueueAside(line: ScriptLine): void {
    if (this.capture) {
      this.capture.push({ kind: 'aside', line });
      return;
    }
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
    if (!this.s.flags.includes('severe_bleeding') || this.guideGiven('bleeding')) return false;
    this.giveGuide('bleeding'); // the helper line below is what is spoken
    // A protocol action, not a reply: never held back for the AI.
    this.uncaptured(() => {
      this.postBot(LINES.cprBleedHelper);
      this.enqueueAside(LINES.cprBleedHelper);
    });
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
    if (current) this.store.dispatch({ type: 'SET_BYSTANDER_STEP', stepId: current.id, status: 'done', label: STEP_GAP_LABEL[current.id] ?? current.en });
    this.stepConfirmAsked = null;
    const next = s.stepIndex + 1;
    if (next >= s.steps.length) {
      this.finishSteps();
      return;
    }
    this.store.dispatch({ type: 'SET_STEP_INDEX', index: next });
    this.presentStep();
  }

  /** The step could not be done: a gap for the EMT, a calm word, and the next safe step. */
  private markStepUnable(stepId: string, reason: string): void {
    const s = this.s;
    this.stepConfirmAsked = null;
    this.store.dispatch({ type: 'SET_BYSTANDER_STEP', stepId, status: 'unable', label: STEP_GAP_LABEL[stepId] ?? stepId, reason });
    const next = s.stepIndex + 1;
    // The next step is the breathing check (or nothing left): never skip that question.
    if (next >= s.steps.length) {
      void this.say(LINES.stepUnableLast);
      this.finishSteps();
      return;
    }
    this.store.dispatch({ type: 'SET_STEP_INDEX', index: next });
    this.presentStep(LINES.stepUnable);
  }

  /** "क्या आपने सिर-गर्दन स्थिर रख लिया है?" (+ "if you can't, tell me" on a silence check-in). */
  private askStepConfirm(stepId: string, checkIn = false): void {
    const q = STEP_CONFIRM[stepId as keyof typeof STEP_CONFIRM];
    if (!q) return;
    this.stepConfirmAsked = stepId;
    this.lastCheckInAt = Date.now();
    this.lastActivityAt = Date.now();
    if (checkIn) void this.say(joinLines(q, LINES.stepCheckInTail));
    else void this.sayUnique(q, joinLines(q, LINES.stepDoneHint));
  }

  /**
   * Silence check-in: on a coached step, ~11 s with nobody speaking (shock, panic) gets
   * "क्या आपने … कर लिया? अगर नहीं हो पा रहा तो बताइए…" - at most every 25 s; never during CPR,
   * after handoff, on another screen, or with the mic muted / paused.
   */
  checkInTick(now = Date.now()): boolean {
    const s = this.s;
    // Speaking, or a turn still being transcribed / answered: the caller is mid-conversation.
    if (isSpeaking() || this.snap.stage === 'transcribing' || this.snap.stage === 'thinking') {
      this.lastActivityAt = now;
      return false;
    }
    if (!s.started || this.locked || this.suspended || s.callEndedAt !== null) return false;
    if (this.callTick(now)) return true;
    if (!stepCheckInDue({ phase: s.phase, noiseFallback: s.noiseFallback, stepId: s.steps[s.stepIndex]?.id, now, lastActivityAt: this.lastActivityAt, lastCheckInAt: this.lastCheckInAt, micOn: this.snap.on, locked: this.locked, suspended: this.suspended })) return false;
    this.askStepConfirm(s.steps[s.stepIndex].id, true);
    return true;
  }

  /**
   * The call's own housekeeping, between turns (never over the caller or her voice):
   *  - CPR paused with no breathing reported: "restart CPR" after 20 s, then every 30 s;
   *  - the SMS live-link line, once, after the caller's first reply (never mid-compressions);
   *  - no location yet: asked again (non-blocking) 30 s after the last ask, at most twice;
   *  - live-link pin but no photo / video after 20 s: one gentle nudge.
   * During CPR these go between counts.
   */
  private callTick(now: number): boolean {
    const s = this.s;
    if (s.phase === 'cpr' && s.cprPausedAt !== null) {
      const since = Math.max(s.cprPausedAt, this.lastPausedReminderAt);
      const due = this.lastPausedReminderAt >= s.cprPausedAt ? 30_000 : 20_000;
      if (now - since >= due) {
        this.lastPausedReminderAt = now;
        void this.say(LINES.cprPausedReminder);
        return true;
      }
      return false;
    }
    const quiet = s.phase === 'cpr' || now - this.lastActivityAt > 1500;
    if (!quiet) return false;
    // After the caller's first reply. Not during compressions (both hands are on the chest), nor
    // over an open yes / no (the breathing check, a noisy-scene question): it waits its turn.
    if (this.callerTurns >= 1 && this.smsDue() && s.phase !== 'cpr' && !s.noiseFallback && s.pendingQuestion !== 'breathing') {
      this.smsSaid = s.caseId;
      void this.say(LINES.smsLink);
      return true;
    }
    if (!locationLocked(s) && this.locationAsks < 2 && this.lastLocationAskAt > 0 && now - this.lastLocationAskAt >= 30_000) {
      this.locationAsks += 1;
      this.lastLocationAskAt = now;
      this.landmarkAsk = s.caseId;
      this.sayOrAside(LINES.askLandmarkAgain);
      return true;
    }
    if (this.mediaNudgeDueAt > 0 && now >= this.mediaNudgeDueAt && s.phase !== 'cpr') {
      this.mediaNudgeDueAt = 0;
      const sent = s.messages.some((m) => m.from === 'bystander' && (m.kind === 'photo' || m.kind === 'video'));
      if (!sent && s.smartphone === true && !this.nudged.has('media')) {
        this.nudged.add('media');
        this.sayOrAside(LINES.nudgeMedia);
        return true;
      }
    }
    return false;
  }

  /** Photo / video in but no location: one nudge per call (first aid carries on). */
  private nudgeLocation(kind: 'photo' | 'video'): void {
    if (locationLocked(this.s) || this.nudged.has('location')) return;
    this.nudged.add('location');
    this.sayOrAside(kind === 'photo' ? LINES.nudgeLocationAfterPhoto : LINES.nudgeLocationAfterVideo);
  }

  /** Photo from the live link (or the 1-tap demo sample): to the EMT, ER and Hub at once. */
  async handlePhoto(file: File | null, opts: { quiet?: boolean } = {}): Promise<void> {
    if (!this.s.started || this.locked) return;
    if (this.s.smartphone === null) this.setSmartphone(true, { silent: true }); // only the link sends photos
    const blurry = this.store.getLocal().simulateBlurry;
    let url: string;
    try {
      url = file ? await downscaleImage(file) : makeDemoPhoto();
    } catch {
      url = makeDemoPhoto();
    }
    this.store.dispatch({
      type: 'ADD_MESSAGE',
      message: { id: makeId(), from: 'bystander', kind: 'photo', imageUrl: url, blurry, ...(file ? {} : { demo: true }) },
    });
    if (opts.quiet) return; // a multi-photo batch is acknowledged once, after its last photo
    await this.notify(blurry ? LINES.blurry : LINES.photoOk);
    this.nudgeLocation('photo');
  }

  /** Short video from the live link (or the 1-tap demo clip): its poster frame reaches every screen. */
  async handleVideo(file: File | null): Promise<void> {
    if (!this.s.started || this.locked) return;
    if (this.s.smartphone === null) this.setSmartphone(true, { silent: true });
    let posterUrl: string | null = null;
    let videoUrl: string | undefined;
    let durationSec = 8;
    if (file) {
      try {
        const v = await videoPoster(file);
        posterUrl = v.posterUrl;
        videoUrl = v.videoUrl;
        durationSec = v.durationSec || durationSec;
      } catch {
        // the poster stays the demo scene below
      }
    }
    this.store.dispatch({
      type: 'ADD_MESSAGE',
      message: { id: makeId(), from: 'bystander', kind: 'video', posterUrl: posterUrl ?? makeDemoPhoto(), videoUrl, durationSec, ...(file ? {} : { demo: true }) },
    });
    await this.notify(LINES.videoOk);
    this.nudgeLocation('video');
  }

  /** Keypad (DTMF) on a basic phone: "1" starts CPR when road noise drowns the voice. */
  dtmf(key: string): void {
    if (key !== '1' || !this.s.started || this.locked || this.s.callEndedAt !== null) return;
    if (this.s.phase === 'cpr') return;
    this.turn += 1;
    this.store.dispatch({ type: 'ADD_MESSAGE', message: { id: makeId(), from: 'bystander', kind: 'text', text: 'कीपैड 1 दबाया · साँस नहीं चल रही (CPR)' } });
    this.startCpr();
  }

  /**
   * End on the keypad: the bystander's mic and voice stop at once; the case stays live on the EMT,
   * ER and Hub screens ("Call ended · case live"). Reconnect undoes an accidental tap.
   */
  endCall(): void {
    const s = this.s;
    if (!s.started || s.callEndedAt !== null) return;
    this.stopAll();
    this.micWanted = false;
    this.stopListening();
    this.store.dispatch({ type: 'SET_CALL_ENDED', ended: true });
    releaseBystanderAudio();
  }

  reconnectCall(): void {
    const s = this.s;
    if (!s.started || s.callEndedAt === null || this.locked) return;
    this.store.dispatch({ type: 'SET_CALL_ENDED', ended: false });
    this.setMic(true);
    if (this.checkInTimer === undefined) this.checkInTimer = setInterval(() => this.checkInTick(), 1000);
    if (this.s.phase === 'cpr' && this.s.cprPausedAt === null) {
      this.cprToken += 1;
      metronome.start(CPR_BPM);
      void this.runCprLoop(this.cprToken, this.s.caseId, { announce: LINES.cprResume });
      return;
    }
    void this.say(LINES.reconnected);
    if (this.s.phase === 'steps' || this.s.phase === 'monitoring') void this.say(currentCardLine(this.s).line);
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
    const cfg = this.activeStt();
    const server = cfg.adapter !== 'browser';
    if (!server && !speechRecognitionSupported()) {
      this.setSnap({ on: false, error: 'Voice input needs Chrome or Edge. Use the Demo menu to try scripted scenarios.' });
      return;
    }
    if (!this.voice || this.voice.kind !== cfg.adapter) {
      this.voice?.destroy();
      this.voice = this.createStt(cfg);
    }
    this.setSnap({ on: true, error: null });
    this.voice.start();
    void this.noise
      ?.start({
        onHighNoise: (active) => {
          if (this.store.getLocal().highNoise !== active) this.store.setLocal({ highNoise: active });
        },
        onSegment: (audio, timing) => this.voice?.pushSegment?.(audio, timing),
        onSegmentClosed: () => {
          // The caller just spoke: the silence check-in clock restarts (never a reminder over them).
          this.lastActivityAt = Date.now();
          if (this.voice?.kind === 'sarvam') this.setSnap({ stage: 'transcribing' });
        },
        // The CPR count plays on the browser voice (not reliably echo-cancelled): no barge-in
        // there - "saans aa gayi" is heard in the gaps between counts.
        bargeInEnabled: () => this.s.phase !== 'cpr',
        onBargeIn: () => this.setSnap({ stage: null }),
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
    if (this.voice && this.snap.on && this.voice.kind !== this.activeStt().adapter) this.restartStt();
  }

  /** The configured recogniser, or the browser while Sarvam is backing off (30 s, then Sarvam again). */
  private activeStt(): SttConfig {
    return this.sttConfig.adapter === 'sarvam' && sarvamBackingOff() ? BROWSER_STT : this.sttConfig;
  }

  /** Swap recogniser in place (Sarvam <-> browser) without touching the capture / VAD pipeline. */
  private restartStt(): void {
    if (!this.snap.on || this.suspended || this.locked) return;
    const cfg = this.activeStt();
    if (cfg.adapter === 'browser' && !speechRecognitionSupported()) return;
    this.voice?.destroy();
    this.voice = this.createStt(cfg);
    this.voice.start();
  }

  /** Browser recogniser language: the presenter's हिं / En toggle for this screen (default हिं). */
  private browserLang(): 'hi-IN' | 'en-IN' {
    return browserSttLang('bystander');
  }

  get sttKind(): SttConfig['adapter'] {
    return this.voice?.kind ?? this.sttConfig.adapter;
  }

  private sttCallbacks(): SttCallbacks {
    return {
      onResult: (t, c) => this.handleUtterance(t, c),
      onSilence: () => this.handleSilence(),
      sttLang: () => (this.s.bystanderLang === 'en' ? 'en-IN' : 'hi-IN'),
      // Dropped by the recogniser (another language, low-confidence murmur): never counted as silence.
      onIgnored: (why) => {
        noteIgnored('bystander', `(${why})`, why === 'low_confidence' ? 'low_confidence' : 'language');
        this.setSnap({ lastHeard: IGNORED_LABEL });
      },
      onListeningChange: (listening) => this.setSnap({ listening }),
      onError: (error) => this.setSnap({ error }),
      onTranscribing: (busy) => {
        if (busy) this.setSnap({ stage: 'transcribing' });
        else if (this.snap.stage === 'transcribing') this.setSnap({ stage: null });
      },
      // The recogniser stopped on its own (Chrome "no-speech" / network): the bystander did not
      // tap the mic off, so it comes straight back - a live call never goes silently deaf.
      onStopped: () => {
        this.setSnap({ on: false, listening: false });
        const now = Date.now();
        this.micRestarts = this.micRestarts.filter((t) => now - t < 60_000);
        // Never on a permission error, and at most 3 automatic restarts a minute (no fight loops).
        if (this.micWanted && !this.locked && !this.suspended && !this.snap.error && this.micRestarts.length < 3) {
          this.micRestarts.push(now);
          clearTimeout(this.micRestartTimer);
          this.micRestartTimer = setTimeout(() => {
            if (this.micWanted && !this.locked && !this.suspended && !this.snap.on) this.setMic(true);
          }, 300);
        }
      },
    };
  }

  private createStt(cfg: SttConfig): SttAdapter {
    const cb = this.sttCallbacks();
    setSttEngine(cfg.adapter === 'sarvam' ? 'sarvam' : this.sttConfig.adapter === 'sarvam' ? 'backoff' : 'browser');
    if (cfg.adapter === 'sarvam') return new SarvamSttAdapter({ ...cb, onBackoff: () => this.restartStt(), awaitingShortAnswer: () => this.s.phase !== 'cpr' && (this.s.pendingQuestion !== null || this.consciousAsk !== null || this.landmarkAskOpen()) }, 'bystander');
    if (cfg.adapter === 'groq') return new GroqSttAdapter(cb);
    if (cfg.adapter === 'wispr_ws' && cfg.url && cfg.token) {
      // A failed / expired Wispr session drops back to the browser recogniser.
      return new WisprWsAdapter(cfg.url, cfg.token, { ...cb, onError: () => this.fallbackToBrowserStt(), onStopped: () => this.fallbackToBrowserStt() });
    }
    return new VoiceInput({ lang: this.browserLang(), ...cb });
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
    this.announceGuide('bleeding');
  }

  /**
   * Push a visual first-aid guide card into the companion feed (once per case). Sent as a
   * 'system' message so it never counts as the bot's last spoken bubble.
   */
  private guideGiven(id: GuideId): boolean {
    return guideAlreadySent(this.s, id) || this.voiceGuides.has(`${this.s.caseId}:${id}`);
  }

  /**
   * A first-aid guide, once per case: on WhatsApp the card goes to the companion feed with its
   * "I've sent it" announcement; on a voice-only call nothing is sent and the instruction is
   * spoken on its own. Returns the line to speak, or null when already given.
   */
  private giveGuide(id: GuideId): ScriptLine | null {
    if (this.guideGiven(id)) return null;
    if (this.s.smartphone === false) {
      this.voiceGuides.add(`${this.s.caseId}:${id}`);
      return VOICE_GUIDE[id];
    }
    this.pushGuide(id);
    return GUIDE_CARDS[id].announce;
  }

  /** Give a guide and speak its announcement (or its voice-only instruction). */
  private announceGuide(id: GuideId): void {
    const line = this.giveGuide(id);
    if (line) void this.voiceLine(line);
  }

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

  /** Tap while she is talking: stop the line now (the mic is paused during her own speech). */
  interrupt(): void {
    cancelSpeech();
  }

  // ---------------------------------------------------------------- flow

  private say(line: ScriptLine, opts: { quickReplies?: boolean } = {}): Promise<void> {
    this.postBot(line, opts);
    return this.voiceLine(line);
  }

  /** Every bystander line goes through here: silent unless this tab owns the bystander screen. */
  private voiceLine(line: ScriptLine, opts: Parameters<typeof speakLine>[1] = {}): Promise<void> {
    if (this.capture) {
      // Held back (no turn counted, no periodic ETA): the AI's reply or this script is spoken later.
      this.capture.push({ kind: 'speak', line });
      return Promise.resolve();
    }
    if (!this.canSpeak()) return Promise.resolve();
    if (line === LINES.cprCount) return this.speakNow(line, opts); // the count is rhythm, not a turn
    if (this.etaLines.has(line)) {
      this.turnsSinceEta = 0;
      return this.speakNow(line, opts);
    }
    // Voice-only periodic ETA (decided now, so it sits right next to this line in the queue).
    this.turnsSinceEta += 1;
    const question = isQuestionLine(line);
    const eta = this.duePeriodicEta();
    if (eta && question && this.turnsSinceEta > ETA_EVERY_TURNS) {
      // Already deferred once: say it before this question, so the question is still heard last.
      this.sendPeriodicEta(eta);
      return this.speakNow(line, opts);
    }
    const spoken = this.speakNow(line, opts);
    if (eta && !question) this.sendPeriodicEta(eta);
    return spoken;
  }

  /** When each line was last handed to the voice (repeat guard). */
  private lastSaid = new Map<string, number>();

  /** Straight to the speech queue in the bystander's dialect. */
  private speakNow(line: ScriptLine, opts: Parameters<typeof speakLine>[1] = {}): Promise<void> {
    if (!this.canSpeak()) return Promise.resolve();
    // The same script line twice within a few seconds is never useful (the count is the
    // exception; live ETA lines and AI replies carry fresh content and are never held back).
    if (line !== LINES.cprCount && lineKeyOf(line)) {
      const key = line.dev || line.roman;
      const now = Date.now();
      const before = this.lastSaid.get(key);
      if (before !== undefined && now - before < REPEAT_GUARD_MS) return Promise.resolve();
      this.lastSaid.set(key, now);
    }
    // English mode (the caller asked): the line's English, by an English voice, for this call only.
    if (this.s.bystanderLang === 'en') {
      const text = line === LINES.cprCount ? 'One, two, three, four, five, six, seven, eight, nine, ten.' : line.en || line.roman;
      return speak(text, 'en-IN', opts.rate, { role: 'bystander', cloud: opts.cloud });
    }
    const dialect = this.dialect;
    return speakLine(spokenLine(line, dialect), { ...opts, dialect });
  }

  private postBot(line: ScriptLine, opts: { quickReplies?: boolean } = {}) {
    if (this.capture) {
      this.capture.push({ kind: 'post', line, opts });
      return;
    }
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
        dev: lineKeyOf(line) || !line.dev || line.dev === line.roman ? undefined : line.dev,
      },
    });
  }

  /**
   * Never post the same bot bubble twice in a row: use `alt` if the last bot
   * bubble already says `line`; with no alt, just speak it again without a new bubble.
   */
  private sayUnique(line: ScriptLine, alt?: ScriptLine, opts: { quickReplies?: boolean } = {}): Promise<void> {
    // While lines are held back, the newest held-back bubble counts as the last one said.
    const held = this.capture?.filter((o) => o.kind === 'post');
    const last = held?.length ? held[held.length - 1].line.roman : lastBotText(this.s.messages);
    const chosen = last === line.roman && alt ? alt : line;
    if (last === chosen.roman) return this.voiceLine(chosen);
    return this.say(chosen, opts);
  }

  // ---------------------------------------------------------------- AI turn

  /** Run `fn` with nothing held back (milestones, protocol asides). */
  private uncaptured(fn: () => void): void {
    const held = this.capture;
    this.capture = null;
    try {
      fn();
    } finally {
      this.capture = held;
    }
  }

  /** Run the deterministic logic now (state changes apply), returning what it would have said. */
  private captured(fn: () => void): CaptureOp[] {
    const outer = this.capture;
    this.capture = [];
    try {
      fn();
      return this.capture;
    } finally {
      this.capture = outer;
    }
  }

  /**
   * AI conversational turn (only when /api/chat is confirmed ON), for every utterance that
   * reaches the conversation (arrival and CPR start are handled before and instantly).
   *
   * 1. The deterministic pass runs NOW with its lines held back: flags, triage, step changes,
   *    CPR start (metronome + count at once), WhatsApp / consciousness answers all apply.
   * 2. One /api/chat call with the live context and the held-back lines as plannedInstruction.
   * 3. What the AI resolved that the pass missed is applied (WhatsApp / consciousness answer,
   *    flags, step advance); a newer script replaces the old one.
   * 4. The AI's own reply is spoken if it passes the guards; else the script is.
   */
  private aiTurn(text: string, found: Flag[]): void {
    const s0 = this.s;
    const awaitingConsciousBefore = this.consciousAsk === s0.caseId && s0.phase === 'intake';
    const stepBefore = s0.stepIndex;
    // Intake with the "what happened / bleeding?" question open and the caller saying something
    // else ("answer me first", "can you hear me"): the AI decides whether first aid starts
    // (startSteps). Offline, any such answer starts the steps - that stays the fallback.
    // Likewise an awaited WhatsApp / consciousness answer no keyword recognises: the AI reads it,
    // so the scripted default (the bleeding question) never goes stale under the AI's answer.
    const bareYesNo = isShortAnswer(text) && (isYes(text) || isNo(text));
    const intakeTalk =
      s0.phase === 'intake' &&
      !found.length &&
      !isCprUnknown(text) &&
      ((awaitingConsciousBefore && !bareYesNo) || (s0.pendingQuestion === 'bleeding' && !bareYesNo && !awaitingConsciousBefore));
    const script = intakeTalk ? [] : this.captured(() => this.deterministicTurn(text, found));
    const s1 = this.s;
    const awaitingConscious = awaitingConsciousBefore && s1.phase === 'intake' && !s1.flags.includes('unconscious') && s1.pendingQuestion !== 'bleeding';
    const ctx = buildAiContext(s1, {
      role: 'bystander',
      dialect: this.dialect,
      awaitingConscious,
      plannedInstruction: scriptText(script) || undefined,
    });
    const t: AiTurnState = {
      caseId: s1.caseId,
      turn: this.turn,
      text,
      script,
      ctx,
      awaitingConscious,
      stepBefore,
      stepAfter: s1.stepIndex,
      deferred: intakeTalk ? () => this.deterministicTurn(text, found) : null,
    };
    this.setSnap({ stage: 'thinking' });
    void this.ai
      .ask({ utterance: text, role: 'bystander', memoryContext: buildMemoryContext(s1, { role: 'bystander', dialect: this.dialect }), dialect: this.s.bystanderLang === 'en' ? 'en' : this.dialect, context: ctx })
      .catch(() => null)
      .then((res) => {
        if (this.snap.stage === 'thinking') this.setSnap({ stage: null });
        this.finishAiTurn(res, t);
      });
  }

  private finishAiTurn(resIn: AiResult | null, t: AiTurnState): void {
    let res = resIn;
    const s = this.s;
    if (!s.started || s.caseId !== t.caseId) return; // reset / new case meanwhile
    // Superseded (newer utterance, other screen, handoff, call ended): nothing is spoken.
    if (this.turn !== t.turn || this.suspended || this.locked || s.callEndedAt !== null) return;

    // Side talk / PA the model chose to ignore during intake chatter: nothing is said.
    if (res?.ignore && t.deferred) {
      noteIgnored('bystander', t.text, 'ai');
      return;
    }
    let script = t.script;
    let breathingCheck = false;
    const aiIgnored = Boolean(res?.ignore);
    // Hindi replies: common English terms in Devanagari ("location" → "लोकेशन"), "laughing" → "हिल रहा" (moving).
    if (res && !res.ignore && this.s.bystanderLang !== 'en') res = { ...res, reply: cleanBystanderReply(res.reply) };
    if (res?.ignore) res = null; // otherwise the scripted reply stands
    if (res) {
      let changed = false;
      const newer = this.captured(() => {
        changed = this.applyAiFields(res, t);
        breathingCheck = this.s.pendingQuestion === 'breathing' && Boolean(res.flags?.includes('not_breathing')) && this.s.phase !== 'cpr';
      });
      // A transition the AI resolved makes the earlier prompt out of date: only the newest script.
      if (changed && hasSpeech(newer)) script = newer;
      else if (changed) script = [...t.script, ...newer];
    }

    // During CPR only real questions (or what the script had to say) are answered between counts.
    const cpr = this.s.phase === 'cpr';
    const answerable = !cpr || hasSpeech(script) || QUESTION_INTENTS.has(res?.intent ?? '');
    // Checked against the state NOW (a location locked during the turn makes the ETA true).
    const live = { ...t.ctx, smartphone: this.s.smartphone, locationLocked: locationLocked(this.s), ambulance: locationLocked(this.s) ? t.ctx.ambulance : null };
    const check = res ? bystanderReplyOk(res.reply, { utterance: t.text, plannedInstruction: scriptText(script), ctx: live, english: this.s.bystanderLang === 'en' }) : null;
    const aiOk = Boolean(res && check?.ok && !(breathingCheck && coachesCpr(res.reply)));
    if (res && aiOk && answerable) {
      this.speakAiReply(res.reply, res.intent === 'eta');
      this.syncCardToReply(res.reply);
      // The AI's intake reply asks what happened: keep the intake question open so a bare
      // "हाँ / नहीं" next is answered locally (unless another question is waiting).
      const now = this.s;
      if (now.phase === 'intake' && !now.pendingQuestion && this.consciousAsk === null && !this.landmarkAskOpen()) {
        this.store.dispatch({ type: 'SET_PENDING_QUESTION', question: 'bleeding' });
      }
    } else if (t.deferred && script === t.script) {
      t.deferred(); // no usable AI reply: the scripted intake answer, exactly as offline
    } else if (hasSpeech(script) || cpr || aiIgnored) {
      this.replay(script);
    } else {
      // The AI failed or its reply was rejected and the script had nothing to say: never silence,
      // and never the same warning looped as if it were the answer - the card only if it was not
      // just said, else "say that again".
      this.replay(script);
      const card = currentCardLine(this.s).line;
      void this.sayUnique(this.saidWithin(card, QUESTION_CARD_MS) ? LINES.sayAgain : card);
    }
  }

  /**
   * Apply what the AI resolved that the deterministic pass did not (inside a capture, so any
   * new prompt becomes the fallback script). Returns true when the conversation moved on.
   */
  private applyAiFields(res: AiResult, t: AiTurnState): boolean {
    let changed = false;
    if (res.consciousAnswer !== undefined && t.awaitingConscious && this.s.phase === 'intake') {
      this.consciousAsk = null;
      if (!res.consciousAnswer) {
        if (!this.s.flags.includes('unconscious')) this.store.dispatch({ type: 'ADD_FLAGS', flags: ['unconscious'] });
        this.beginSteps();
      } else if (this.s.pendingQuestion !== 'bleeding') {
        this.askBleeding();
      }
      changed = true;
    }
    // Ear / nose / head-wound blood is a head-injury sign - never "severe bleeding" to press on.
    const fresh = (res.flags ?? [])
      .filter(isFlag)
      .filter((f) => !this.s.flags.includes(f))
      .filter((f) => !(f === 'severe_bleeding' && bloodOnlyFromHead(t.text)));
    const other = fresh.filter((f) => f !== 'not_breathing');
    if (other.length) {
      this.store.dispatch({ type: 'ADD_FLAGS', flags: other });
      const phase = this.s.phase;
      if (phase === 'steps') this.mergeNewFlagsIntoSteps();
      else if (phase === 'intake') {
        this.beginSteps();
        changed = true;
      } else if (phase === 'cpr' && other.includes('severe_bleeding')) this.cprBleedingAside();
      else if (phase === 'monitoring' && other.includes('severe_bleeding')) {
        this.sayBleeding();
        changed = true;
      }
    }
    // Not breathing heard only by the AI: ask the breathing check; CPR starts from the answer.
    if (fresh.includes('not_breathing') && this.s.phase !== 'cpr' && this.s.pendingQuestion !== 'breathing') {
      this.store.dispatch({ type: 'SET_PENDING_QUESTION', question: 'breathing' });
      void this.say(LINES.askBreathingYesNo);
      changed = true;
    }
    const s = this.s;
    if (
      !changed &&
      res.advanceStep &&
      s.phase === 'steps' &&
      t.stepAfter === t.stepBefore &&
      s.stepIndex === t.stepAfter &&
      !s.noiseFallback &&
      s.steps[s.stepIndex]?.id !== 'breathing_check'
    ) {
      this.advance('voice');
      changed = true;
    }
    if (!changed && res.startSteps && this.s.phase === 'intake') {
      this.beginSteps();
      changed = true;
    }
    return changed;
  }

  /**
   * The pinned card follows what the AI just told the caller: when its reply is about a flagged
   * injury whose step is still ahead (e.g. "सिर फटा है तो कपड़ा रखकर दबाइए..." while the card
   * still says "Pehle traffic dekhiye"), that step becomes the current card - silently, since the
   * AI already said it. A live test showed the card and the voice disagreeing.
   */
  private syncCardToReply(reply: string): void {
    const s = this.s;
    if (s.phase !== 'steps') return;
    for (const [re, id, flag] of CARD_TOPICS) {
      if (!re.test(reply) || !s.flags.includes(flag)) continue;
      const at = s.steps.findIndex((st, i) => i > s.stepIndex && st.id === id);
      if (at < 0) continue;
      const steps = [...s.steps];
      const [step] = steps.splice(at, 1);
      steps.splice(s.stepIndex, 0, step);
      this.store.dispatch({ type: 'SET_STEPS', steps, index: s.stepIndex });
      this.store.dispatch({ type: 'STEP_GIVEN', step: { id: step.id, roman: step.roman, en: step.en } });
      return;
    }
  }

  /** The AI's own words: posted (captions / transcript) and spoken, or queued between CPR counts. */
  private speakAiReply(reply: string, eta: boolean): void {
    const dialect = this.dialect;
    const line: ScriptLine = { roman: reply, dev: reply, en: reply, ...(dialect === 'bun' ? { bun: reply } : {}) };
    if (eta) this.etaLine(line);
    this.store.dispatch({
      type: 'ADD_MESSAGE',
      message: { id: makeId(), from: 'bot', kind: 'text', text: reply, source: 'ai', ...(dialect === 'bun' ? { bun: reply } : {}) },
    });
    if (this.s.phase === 'cpr') {
      this.enqueueAside(line);
      return;
    }
    this.speakTurn(() => void this.speakNow(line), isQuestionLine(line), eta);
  }

  /** Fallback: the held-back script, posted and spoken exactly as the deterministic engine would. */
  private replay(ops: readonly CaptureOp[]): void {
    const spoken: ScriptLine[] = [];
    for (const op of ops) {
      if (op.kind === 'post') this.postBot(op.line, op.opts);
      else if (op.kind === 'aside') this.enqueueAside(op.line);
      else spoken.push(op.line);
    }
    if (!spoken.length) return;
    if (this.s.phase === 'cpr') {
      spoken.forEach((l) => this.enqueueAside(l));
      return;
    }
    this.speakTurn(
      () => spoken.forEach((l) => void this.speakNow(l)),
      isQuestionLine(spoken[spoken.length - 1]),
      spoken.some((l) => this.etaLines.has(l)),
    );
  }

  /**
   * One spoken turn (AI reply or replayed script): counted once for the voice-only periodic ETA,
   * which goes after it - or before it when it ends in a question that was already waited for.
   */
  private speakTurn(speakIt: () => void, question: boolean, eta: boolean): void {
    if (!this.canSpeak()) return;
    if (eta) {
      this.turnsSinceEta = 0;
      speakIt();
      return;
    }
    this.turnsSinceEta += 1;
    const due = this.duePeriodicEta();
    if (due && question && this.turnsSinceEta > ETA_EVERY_TURNS) {
      this.sendPeriodicEta(due);
      speakIt();
      return;
    }
    speakIt();
    if (due && !question) this.sendPeriodicEta(due);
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
    // An injury was described ("सर फटा है, कान से खून…"): coach it NOW. Scene safety becomes one
    // short clause in front of the injury step instead of a separate "traffic" card first.
    const injuryFirst = steps[0]?.id === 'safety' && INJURY_STEPS.has(steps[1]?.id ?? 'safety');
    if (injuryFirst) {
      const safety = steps[0];
      this.store.dispatch({ type: 'SET_STEPS', steps, index: 1 });
      this.store.dispatch({ type: 'STEP_GIVEN', step: { id: safety.id, roman: safety.roman, en: safety.en } });
      this.presentStep(SAFETY_CLAUSE);
      return;
    }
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

  private presentStep(lead?: ScriptLine) {
    const s = this.s;
    const step = s.steps[s.stepIndex];
    if (!step) {
      this.finishSteps();
      return;
    }
    this.store.dispatch({ type: 'STEP_GIVEN', step: { id: step.id, roman: step.roman, en: step.en } });
    if (step.id === 'breathing_check') this.store.dispatch({ type: 'SET_PENDING_QUESTION', question: 'breathing' });
    this.stepConfirmAsked = null;
    this.lastActivityAt = Date.now();
    this.lastCheckInAt = 0;
    if (this.checkInTimer === undefined) this.checkInTimer = setInterval(() => this.checkInTick(), 1000);
    void this.say(lead ? joinLines(lead, step) : step);
    if (step.id === 'bleeding') this.announceGuide('bleeding');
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
    if (recoveryGuideSafe(this.s)) this.announceGuide('recovery');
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
    // Re-arrest after breathing came back: the crew and ER must know at once, and the WhatsApp
    // CPR card is posted again for this new round.
    const rearrest = s.flags.includes('breathing_restored') || s.breathing === 'yes';
    if (rearrest) {
      this.store.dispatch({ type: 'ER_UPDATE', text: 'Re-arrest: not breathing again - bystander CPR restarted', critical: true });
      if (s.smartphone !== false) {
        const card = GUIDE_CARDS.cpr;
        this.store.dispatch({ type: 'ADD_MESSAGE', message: { id: makeId(), from: 'system', kind: 'guide', guide: 'cpr', text: card.text, subtitle: card.subtitle } });
      }
    }
    if (!s.flags.includes('not_breathing') || rearrest) this.store.dispatch({ type: 'ADD_FLAGS', flags: ['not_breathing'] as Flag[] });
    this.store.dispatch({ type: 'SET_BREATHING', value: 'no' });
    this.store.dispatch({ type: 'SET_PENDING_QUESTION', question: null });
    this.store.dispatch({ type: 'SET_NOISE', active: false });
    this.store.dispatch({ type: 'SET_PHASE', phase: 'cpr' });
    this.store.dispatch({ type: 'STEP_GIVEN', step: { id: 'cpr', roman: LINES.cprIntro.roman, en: `${LINES.cprIntro.en} (${CPR_BPM}/min)` } });
    this.cprToken += 1;
    this.cprStartedAt = Date.now();
    // CPR guide card goes to the companion feed now; its announcement opens the coaching.
    const announce = this.giveGuide('cpr');
    this.cprBleedingAside();
    if (this.suspended) return; // coaching starts when the bystander screen is shown again
    metronome.start(CPR_BPM);
    void this.runCprLoop(this.cprToken, s.caseId, { announce });
  }

  private async runCprLoop(token: number, caseId: string | null, opts: { resume?: boolean; announce?: ScriptLine | null } = {}) {
    const alive = () =>
      this.cprToken === token && this.s.phase === 'cpr' && !this.s.cprPausedAt && this.s.caseId === caseId && !this.suspended && !this.locked;
    this.cprLoopRunning = true;
    try {
      // While her intro plays, a "stop" heard is her own voice (never pauses CPR).
      this.cprIntroPlaying = true;
      try {
        if (opts.resume) await this.voiceLine(LINES.cprIntro);
        else await this.say(opts.announce ?? LINES.cprIntro);
      } finally {
        this.cprIntroPlaying = false;
      }
      let loops = 0;
      while (alive()) {
        // The agent's own (Sarvam) voice counts on the metronome's beat; the browser voice count is
        // the fallback while the clips are not ready (or the cloud voice is down).
        const countLang = this.s.bystanderLang === 'en' ? 'en' : 'hi';
        const voiced = await metronome.countRound(countLang);
        if (!voiced && alive() && !metronome.hasCountVoice(countLang)) await this.voiceLine(LINES.cprCount, { rate: 1.2, cloud: false });
        if (!alive()) break;
        await wait(CPR_LISTEN_GAP_MS); // the mic is paused while she counts: listen here for "saans aa gayi"
        const aside = alive() ? this.cprAsides.shift() : undefined;
        if (aside) {
          await this.voiceLine(aside); // answered between counts; the count resumes right after
          if (!alive()) break;
        }
        loops += 1;
        // A short nudge every ~25 s - the full intro again sounded like CPR restarting.
        if (loops % 4 === 0 && alive()) await this.voiceLine(LINES.cprKeepGoing);
      }
    } finally {
      if (this.cprToken === token) this.cprLoopRunning = false;
    }
  }

  /** Live ETA in minutes for spoken lines (null without telemetry). */
  private etaMins(): number | null {
    const amb = liveAmbulance(this.s, Date.now());
    return amb ? etaMinutes(amb.toScene.etaSeconds) : null;
  }

  /** "बंद कर दीजिए CPR": stop the count and metronome, say what to do next; Resume CPR is offered. */
  pauseCpr(line?: ScriptLine): void {
    if (this.s.phase !== 'cpr' || this.s.cprPausedAt || this.locked) return;
    this.cprToken += 1;
    this.cprAsides = [];
    metronome.stop();
    cancelSpeech();
    this.store.dispatch({ type: 'SET_CPR_PAUSED', paused: true });
    this.lastPausedReminderAt = 0;
    void this.say(line ?? cprPausedLine(this.etaMins()));
  }

  /** Resume CPR (button or "फिर से शुरू"): the count picks up with a short line, not the intro. */
  resumeCpr(): void {
    if (this.s.phase !== 'cpr' || !this.s.cprPausedAt || this.locked) return;
    this.store.dispatch({ type: 'SET_CPR_PAUSED', paused: false });
    this.cprToken += 1;
    if (this.suspended) return;
    metronome.start(CPR_BPM);
    void this.runCprLoop(this.cprToken, this.s.caseId, { announce: LINES.cprResume });
  }

  private lastEncourageAt = 0;
  /** One encouraging aside between counts, at most every 20 s. */
  private cprEncourage(): void {
    const now = Date.now();
    if (now - this.lastEncourageAt < 20_000) return;
    this.lastEncourageAt = now;
    this.queueCprAside(cprFatigueLine(this.etaMins()));
  }

  /**
   * "आपको मेरी लोकेशन मिली?" / "लेकिन कहाँ आ रही है?" - the exact truth: the locked place and the
   * live ETA, or that there is no location yet (and how to give it). Between counts during CPR.
   */
  private answerLocation(): void {
    const s = this.s;
    const place = lockedPlace(s);
    const line = place
      ? this.etaLine(locationAnswerLine({ place: s.locationLockSource === 'spoken_landmark' ? place : '', mins: this.etaMins() }))
      : this.locationTruth();
    if (s.phase === 'cpr') this.queueCprAside(line);
    else void this.sayUnique(line);
  }

  /** The place question (opening line or a re-ask) is still waiting for an answer. */
  private landmarkAskOpen(): boolean {
    return this.landmarkAsk === this.s.caseId && !locationLocked(this.s);
  }

  /** The pressure question is about this patient's bleeding (flags, indicators or the words). */
  private bleedingContext(text: string): boolean {
    const s = this.s;
    return (
      /खून|ख़ून|khoon|khun|blood|bleed|घाव|चोट|injury|wound/i.test(text) ||
      s.flags.includes('severe_bleeding') ||
      s.flags.includes('suspected_head_injury') ||
      (s.voiceIndicators ?? []).some((v) => v.id === 'ear_nose_bleed' || v.id === 'severe_bleeding')
    );
  }

  /** Ear / nose / skull bleeding (this utterance or the call so far) - never firm pressure there. */
  private headBleed(text: string): boolean {
    const limb = /हाथ|पैर|पाँव|टांग|haath|pair|\barm\b|\bleg\b/i.test(text);
    if (/कान|नाक|kaan|naak|\bear\b|\bnose\b|सिर|सर फट|\bsir\b|head|skull/i.test(text) && !limb) return true;
    if (limb) return false;
    const s = this.s;
    return (s.voiceIndicators ?? []).some((v) => v.id === 'ear_nose_bleed') || (s.flags.includes('suspected_head_injury') && !s.flags.includes('severe_bleeding'));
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
    clearInterval(this.checkInTimer);
    this.checkInTimer = undefined;
    this.stepConfirmAsked = null;
    this.arrivalAsk = null;
    this.landmarkAsk = null;
    this.lastEncourageAt = 0;
    clearInterval(this.sceneTimer);
    this.cprAsides = []; // RESET / new case: nothing stale is spoken later
    this.lastAck = null;
    this.openingAsk = null;
    this.nameAsk = null;
    this.smsSaid = null;
    this.lastLocationAskAt = 0;
    this.locationAsks = 0;
    this.mediaNudgeDueAt = 0;
    this.nudged.clear();
    this.cprStartedAt = 0;
    this.cprIntroPlaying = false;
    this.lastPausedReminderAt = 0;
    this.callerTurns = 0;
    this.responseAsked = null;
    this.consciousAsk = null;
    this.turnsSinceEta = 0;
    this.cprToken += 1;
    this.turn += 1;
    this.silenceCount = 0;
    metronome.stop();
    cancelSpeech();
  }

  private sceneTimer: ReturnType<typeof setInterval> | undefined;

  private watchScene(caseId: string): void {
    clearInterval(this.sceneTimer);
    this.sceneTimer = setInterval(() => {
      const s = this.s;
      if (s.caseId !== caseId || !s.started || this.locked) {
        clearInterval(this.sceneTimer);
        return;
      }
      if (liveAmbulance(s, Date.now())?.status !== 'at_scene') return;
      clearInterval(this.sceneTimer);
      this.postBot(LINES.ambulanceAtScene);
      this.store.dispatch({ type: 'HANDOFF', by: 'emt' });
    }, 2000);
  }

  private clearReassure() {
    if (this.reassureTimer !== undefined) clearInterval(this.reassureTimer);
    this.reassureTimer = undefined;
  }
}
