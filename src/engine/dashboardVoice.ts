import { createDefaultAi, type AiReplier } from '../ai/chatClient';
import { echoOverlap } from '../audio/bargeIn';
import type { StoreHandle } from '../state/storeCore';
import type { Speaker, View } from '../types';
import { activeScreen } from '../logic/views';
import { Emitter } from '../utils/misc';
import { speechRecognitionSupported, VoiceInput } from '../voice/recognition';
import { cancelSpeech, speak } from '../voice/tts';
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
 * Speech heard while the dashboard assistant is talking: only a stop command that is not an
 * echo of its own line may cut in. Everything else waits until it finishes.
 */
export const dashboardBargeIn = (heard: string, spoken: string) => isStopCommand(heard) && echoOverlap(heard, spoken) < 0.6;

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
  protected voice: VoiceInput | null = null;
  private pausedByUser = false;
  private enterTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(
    store: StoreHandle,
    readonly view: View,
    opts: { ai?: AiReplier } = {},
  ) {
    super({ ...initialMicState(), paused: false });
    this.store = store;
    this.ai = opts.ai ?? createDefaultAi();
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
      if (!this.pausedByUser) this.setMic(true);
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
      this.setSnap({ on: false, listening: false });
      return;
    }
    if (!speechRecognitionSupported()) {
      this.setSnap({ on: false, error: 'Voice input needs Chrome or Edge. Type below instead.' });
      return;
    }
    if (!this.voice) {
      this.voice = new VoiceInput({
        lang: 'en-IN',
        onResult: (t, c) => this.handleUtterance(t, c),
        onListeningChange: (listening) => this.setSnap({ listening }),
        onError: (error) => this.setSnap({ error }),
        onStopped: () => this.setSnap({ on: false, listening: false }),
        // Mic stays open while the assistant talks, but only a stop command can cut in.
        bargeIn: { vadSpeech: () => null, accept: dashboardBargeIn },
      });
    }
    this.setSnap({ on: true, error: null, paused: false });
    this.voice.start();
  }

  /** Log a spoken turn from this dashboard's human (EMT / ER doctor). */
  protected logHuman(speaker: Speaker, text: string): void {
    this.store.dispatch({ type: 'ADD_TRANSCRIPT', entry: { speaker, text } });
  }

  /** Assistant reply: transcript as GoldenHour Voice; spoken (crisp en-IN) only on this screen. */
  protected reply(text: string): void {
    if (this.capture) {
      this.capture.push(text); // held back while the AI is asked (the fallback script)
      return;
    }
    this.store.dispatch({ type: 'ADD_TRANSCRIPT', entry: { speaker: 'bot', text } });
    if (this.owned) void speak(text, 'en-IN', undefined, { role: 'emt' });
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
