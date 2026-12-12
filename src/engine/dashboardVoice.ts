import { createDefaultAi, type AiReplier } from '../ai/chatClient';
import { RoadNoiseGuard, type NoiseGuardLike } from '../audio/roadNoise';
import { BROWSER_STT, SarvamSttAdapter, type SttAdapter, type SttConfig } from '../audio/sttAdapter';
import { onSttStatsChange, sarvamBackingOff, setSttEngine } from '../audio/sttStats';
import type { StoreHandle } from '../state/storeCore';
import type { Speaker, View } from '../types';
import { crispSpoken } from '../logic/crisp';
import { ignoreReason } from '../logic/ambient';
import { isBareHearingCheck } from '../logic/keywords';
import { noteIgnored } from '../logic/ignoredLog';
import { activeScreen } from '../logic/views';
import { Emitter } from '../utils/misc';
import { speechRecognitionSupported, VoiceInput } from '../voice/recognition';
import { browserSttLang, onBrowserSttLangChange } from '../voice/sttLang';
import { echoesLine } from '../voice/echoGuard';
import { cancelSpeech, cloudTtsStatus, isSpeaking, LEAD_CLIPS, prewarmSpeech, speak } from '../voice/tts';

/** The fixed short confirmations are generated once per page (Sarvam cache) so they play at once. */
let leadClipsWarmed = false;
import { initialMicState, type MicState } from './micState';

/** Normalised words, punctuation stripped (Latin + Devanagari). */
const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const STOP_EN = /^(?:(?:ok(?:ay)?|please|hey)\s+)?(?:stop(?:\s+(?:listening|talking|it|now|please))?|mute(?:\s+(?:it|mic|the mic|please))?|quiet|be quiet|quiet please|silence|pause(?:\s+listening)?|shut up)(?:\s+please)?$/;
const STOP_HI = /^(?:chup|chup raho|chup ho jao|ruk jao|ruko|bas karo|bas|band karo|चुप|चुप रहो|चुप हो जाओ|रुक जाओ|रुको|बस करो|बस|बंद करो)$/;

/**
 * Voice stop command for the hands-free dashboards: "stop", "stop listening", "mute",
 * "quiet", "चुप रहो", "रुक जाओ"… The WHOLE (short) utterance must be the command, so
 * "bleeding stopped" or "stop the bleeding" never pause the assistant.
 */
export function isStopCommand(text: string): boolean {
  const n = words(text);
  if (!n || n.split(' ').length > 4) return false;
  return STOP_EN.test(n) || STOP_HI.test(n);
}

export const isUndo = (text: string) => /^(?:undo|undo (?:that|it|last|the last one)|scratch that|cancel that|wrong undo)$/.test(words(text));

/**
 * Hands-free voice assistant shared by the EMT and ER dashboards:
 *  - auto-listens when its screen is shown (unless paused by the user),
 *  - stops mic + speech when the screen is left (strict single-view audio ownership),
 *  - "stop" / "mute" / "चुप रहो" cancels speech and pauses until the pill is tapped,
 *  - replies are logged as GoldenHour Voice and spoken in crisp en-IN only on its own screen.
 */
export abstract class DashboardVoice extends Emitter<MicState> {
  protected store: StoreHandle;
  protected ai: AiReplier;
  protected voice: SttAdapter | null = null;
  /** Mic capture + Silero VAD for the cloud recogniser (null in tests / no browser). */
  private noise: NoiseGuardLike | null;
  private sttConfig: SttConfig = BROWSER_STT;
  private pausedByUser = false;
  /** Hands-free screens listen on their own; the Doctor's Hub is tap-to-talk (voice notes). */
  protected autoListen = true;
  private enterTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(
    store: StoreHandle,
    readonly view: View,
    opts: { ai?: AiReplier; noiseGuard?: NoiseGuardLike | null } = {},
  ) {
    super({ ...initialMicState(), paused: false });
    this.store = store;
    this.ai = opts.ai ?? createDefaultAi();
    this.noise = opts.noiseGuard !== undefined ? opts.noiseGuard : typeof window !== 'undefined' ? new RoadNoiseGuard() : null;
    onSttStatsChange(() => {
      if (this.voice && this.snap.on && this.voice.kind !== this.activeStt().adapter) this.restartStt();
    });
    onBrowserSttLangChange((screen) => {
      if (screen === this.view && this.voice?.kind === 'browser' && this.snap.on) this.restartStt();
    });
    store.subscribe((a) => {
      if (a.type === 'RESET') this.setMic(false);
    });
    store.subscribeLocal((next, prev) => {
      const before = activeScreen(prev);
      const now = activeScreen(next);
      if (before === now) return;
      if (before === this.view) this.leaveView();
      if (now === this.view) this.enterView();
    });
    if (this.owned && typeof window !== 'undefined') this.enterView(); // page opened on this screen
  }

  abstract handleUtterance(text: string, confidence?: number): void;

  /** This tab is showing this dashboard. */
  get owned(): boolean {
    return activeScreen(this.store.getLocal()) === this.view;
  }

  get pausedByVoice(): boolean {
    return this.pausedByUser;
  }

  /** Called (after the previous screen's teardown) when this dashboard is shown. */
  protected onEnterView(): void {}

  /** Dashboard shown: start listening on the next tick, after the leaving screen released its audio. */
  enterView(): void {
    if (this.disposed) return;
    clearTimeout(this.enterTimer);
    this.enterTimer = setTimeout(() => {
      if (!this.owned) return;
      if (!this.pausedByUser && this.autoListen) this.setMic(true);
      if (!leadClipsWarmed && cloudTtsStatus() === 'on') {
        leadClipsWarmed = true;
        void prewarmSpeech(LEAD_CLIPS.map((text) => ({ text, lang: 'en-IN' as const })), { role: 'emt' });
      }
      this.onEnterView();
    }, 0);
  }

  private leaveView(): void {
    clearTimeout(this.enterTimer);
    this.setMic(false);
    cancelSpeech();
  }

  /** Tear down for good (evaluation runs): no pending auto-listen, mic released. */
  dispose(): void {
    this.disposed = true;
    clearTimeout(this.enterTimer);
    this.setMic(false);
    this.voice?.destroy();
    this.voice = null;
  }

  /** "stop" / "mute" / "चुप रहो": silence now, stay paused until the pill is tapped. */
  pauseByVoice(): void {
    cancelSpeech();
    this.pausedByUser = true;
    this.setMic(false);
    this.setSnap({ paused: true });
  }

  /** Tap while the assistant is talking: cut the line short; listening resumes after the cooldown. */
  interrupt(): void {
    cancelSpeech();
  }

  /** Tap on the paused pill. */
  resume(): void {
    this.pausedByUser = false;
    this.setSnap({ paused: false });
    this.setMic(true);
  }

  toggleMic(): void {
    if (this.snap.on) {
      this.pausedByUser = true;
      this.setSnap({ paused: true });
      this.setMic(false);
    } else {
      this.resume();
    }
  }

  setMic(on: boolean): void {
    if (!on) {
      this.voice?.stop();
      this.noise?.stop();
      this.setSnap({ on: false, listening: false });
      return;
    }
    const cfg = this.activeStt();
    if (cfg.adapter === 'browser' && !speechRecognitionSupported()) {
      this.setSnap({ on: false, error: 'Voice input needs Chrome or Edge. Type below instead.' });
      return;
    }
    if (!this.voice || this.voice.kind !== cfg.adapter) {
      this.voice?.destroy();
      this.voice = this.createStt(cfg);
    }
    this.setSnap({ on: true, error: null, paused: false });
    this.voice.start();
    if (cfg.adapter === 'browser') return;
    if (!this.noise) {
      this.useBrowserFromNowOn();
      return;
    }
    void this.noise
      .start({
        onHighNoise: () => undefined,
        onSegment: (audio, timing) => this.voice?.pushSegment?.(audio, timing),
        onSegmentClosed: () => this.voice?.kind === 'sarvam' && this.setSnap({ stage: 'transcribing' }),
        onBargeIn: () => this.setSnap({ stage: null }),
        // A proactive briefing is never cut by its own echo (a live test: the ER cut itself off
        // mid-brief and answered "What specific injury are you referring to?").
        bargeInEnabled: () => !this.protectedSpeech,
      })
      .then(() => {
        // The cloud recogniser needs VAD segments; without the VAD, the browser recogniser.
        if (this.voice && this.voice.kind !== 'browser' && this.noise?.vadSpeech() === null && this.snap.on) this.useBrowserFromNowOn();
      });
  }

  /** Deployment-selected speech-to-text (GET /api/stt): Sarvam when configured, else the browser. */
  setSttConfig(cfg: SttConfig): void {
    this.sttConfig = cfg;
    if (this.voice && this.snap.on && this.voice.kind !== this.activeStt().adapter) this.restartStt();
  }

  get sttKind(): SttAdapter['kind'] {
    return this.voice?.kind ?? this.activeStt().adapter;
  }

  /** The configured recogniser, or the browser while Sarvam backs off (30 s, then Sarvam again). */
  private activeStt(): SttConfig {
    return this.sttConfig.adapter !== 'browser' && sarvamBackingOff() ? BROWSER_STT : this.sttConfig;
  }

  private createStt(cfg: SttConfig): SttAdapter {
    const cb = {
      onResult: (t: string, c: number) => this.handleUtterance(t, c),
      onListeningChange: (listening: boolean) => this.setSnap({ listening }),
      onError: (error: string) => this.setSnap({ error }),
      onStopped: () => this.setSnap({ on: false, listening: false }),
    };
    setSttEngine(cfg.adapter === 'sarvam' ? 'sarvam' : this.sttConfig.adapter === 'sarvam' ? 'backoff' : 'browser');
    if (cfg.adapter === 'sarvam') {
      // Speech was heard but nothing came back: say so instead of looking deaf.
      return new SarvamSttAdapter(
        {
          ...cb,
          onSilence: () => this.heardNothing(),
          onIgnored: (why) => this.silentIgnore(`(${why})`, why === 'low_confidence' ? 'low_confidence' : 'language'),
          awaitingShortAnswer: () => Object.keys(this.store.getState().pendingVitals).length > 0,
          onBackoff: () => this.restartStt(),
          onTranscribing: (busy) => {
            if (busy) this.setSnap({ stage: 'transcribing' });
            else if (this.snap.stage === 'transcribing') this.setSnap({ stage: null });
          },
        },
        this.view,
      );
    }
    // The mic pauses while the assistant talks (it would hear itself); interrupting is a tap.
    return new VoiceInput({ lang: browserSttLang(this.view), ...cb });
  }

  /** Swap recogniser in place (Sarvam <-> browser) - capture and VAD keep running. */
  private restartStt(): void {
    if (!this.snap.on || !this.owned) return;
    const cfg = this.activeStt();
    if (cfg.adapter === 'browser' && !speechRecognitionSupported()) return;
    this.voice?.destroy();
    this.voice = this.createStt(cfg);
    this.voice.start();
    if (cfg.adapter === 'browser') this.noise?.stop();
    else if (this.noise && this.noise.vadSpeech() === null) this.setMic(true);
  }

  private useBrowserFromNowOn(): void {
    this.sttConfig = BROWSER_STT;
    this.noise?.stop();
    this.restartStt();
  }

  /** A real speech segment came back empty: show it (and a hint) instead of silence. */
  protected heardNothing(): void {
    this.setSnap({ stage: null, lastHeard: "(didn't catch that)", hint: 'Didn\'t catch that — say it again, a little closer to the mic.' });
  }

  /**
   * A new turn from the user replaces whatever the assistant was still saying (or had queued)
   * for an earlier turn - no backlog of stale replies talking over the conversation.
   */
  protected beginTurn(): void {
    this.setSnap({ stage: null });
    if (isSpeaking()) cancelSpeech();
  }

  /** "Thinking…" on the pill while the AI is asked (only when no scripted answer exists). */
  protected async thinking<T>(p: Promise<T>): Promise<T> {
    this.setSnap({ stage: 'thinking' });
    try {
      return await p;
    } finally {
      if (this.snap.stage === 'thinking') this.setSnap({ stage: null });
    }
  }

  /**
   * Background speech (PA announcement, another-script transcript, bare "okay" with nothing
   * pending): no reply, no state change - just a muted "(ignored background speech)" on the
   * Heard line. Returns true when the utterance was dropped.
   */
  /** "Can you hear me?" on a clinical screen: one immediate, honest answer (never silence). */
  protected answerHearingCheck(text: string): boolean {
    if (!isBareHearingCheck(text)) return false;
    this.reply('Yes, I can hear you clearly.');
    return true;
  }

  protected ignoredBackground(text: string, pending: boolean): boolean {
    if (this.protectedEcho(text)) {
      this.silentIgnore(text, 'echo');
      return true;
    }
    const why = ignoreReason(text, { pending });
    if (!why) return false;
    this.silentIgnore(text, why);
    return true;
  }

  protected silentIgnore(text: string, why: Parameters<typeof noteIgnored>[2]): void {
    noteIgnored(this.view, text, why);
    this.setSnap({ lastHeard: text, ignored: true, stage: null });
  }

  /** The last line this dashboard's assistant put in the shared transcript. */
  protected lastBotLine(): string | null {
    const t = this.store.getState().transcript;
    for (let i = t.length - 1; i >= 0; i--) if (t[i].speaker === 'bot' && !t[i].call) return t[i].text;
    return null;
  }

  /**
   * A fallback / help line is never spoken twice in a row ("To admit here…" on "Okay." twice in
   * a live test): the repeat stays on screen as a hint only.
   */
  protected replyOnce(raw: string): void {
    const text = crispSpoken(raw);
    if (!this.capture && this.lastBotLine() === text) {
      this.setSnap({ hint: text });
      return;
    }
    this.reply(raw);
  }

  /** Log a spoken turn from this dashboard's human (EMT / ER doctor). */
  protected logHuman(speaker: Speaker, text: string): void {
    this.store.dispatch({ type: 'ADD_TRANSCRIPT', entry: { speaker, text } });
  }

  /** A protected line (proactive brief) is playing: no barge-in; its echo is dropped. */
  protected protectedSpeech = false;
  private protectedLine = '';
  private protectedEndedAt = 0;

  /**
   * Assistant reply: transcript as GoldenHour Voice; spoken (crisp en-IN) only on this screen.
   * `protect` = a proactive briefing: it plays to the end and its own echo is never a turn.
   */
  protected reply(raw: string, opts: { protect?: boolean } = {}): void {
    const text = crispSpoken(raw);
    if (this.capture) {
      this.capture.push(text); // held back while the AI is asked (the fallback script)
      return;
    }
    this.store.dispatch({ type: 'ADD_TRANSCRIPT', entry: { speaker: 'bot', text } });
    if (!this.owned) return;
    if (!opts.protect) {
      void speak(text, 'en-IN', undefined, { role: 'emt' });
      return;
    }
    this.protectedSpeech = true;
    this.protectedLine = text;
    void speak(text, 'en-IN', undefined, { role: 'emt' }).finally(() => {
      this.protectedSpeech = false;
      this.protectedEndedAt = Date.now();
    });
  }

  /** Heard during / right after a protected briefing and mostly its words: our own echo. */
  protected protectedEcho(text: string, now = Date.now()): boolean {
    if (!this.protectedLine || (!this.protectedSpeech && now - this.protectedEndedAt > 2500)) return false;
    return echoesLine(text, this.protectedLine);
  }

  // ---------------------------------------------------------------- AI turn support

  /** Open (synchronously only) while a turn's scripted replies are held back for the AI. */
  protected capture: string[] | null = null;
  /** Bumped on every utterance: a late AI result for an older turn is dropped. */
  protected turnGen = 0;

  /** Run the deterministic logic now (state changes apply), returning what it would have said. */
  protected captured(fn: () => void): string[] {
    const outer = this.capture;
    this.capture = [];
    try {
      fn();
      return this.capture;
    } finally {
      this.capture = outer;
    }
  }

  /** Run `fn` with nothing held back (proactive briefings). */
  protected uncaptured(fn: () => void): void {
    const held = this.capture;
    this.capture = null;
    try {
      fn();
    } finally {
      this.capture = held;
    }
  }

  /** Speak a held-back script (the fallback when the AI gives no usable reply). */
  protected replay(script: readonly string[]): void {
    for (const text of script) this.reply(text);
  }
}
