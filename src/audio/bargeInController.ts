/**
 * Barge-in: the user talking over the assistant stops it, the way a person would.
 *
 *  - The VAD opens a speech segment while our own line is playing -> the clip is ducked at once
 *    (a quieter voice is less likely to be echoed back and the user hears they are being heard).
 *  - Only SUSTAINED speech cuts the line: >= BARGE_IN_MS of frames above the playback threshold
 *    (0.9 - echo-cancelled residue of our own voice rarely gets there). A short blip, a cough or
 *    the speaker's echo un-ducks and the line plays on.
 *  - The cut is reported, so if the segment turns out to be empty or an echo of our own line the
 *    owner can replay the sentence that was cut (see tts.replayCutLine).
 * Disabled while `enabled()` is false (the bystander's CPR count runs on the browser voice, which
 * is not reliably echo-cancelled; "saans aa gayi" is caught in the gaps between counts instead).
 */
export const BARGE_IN_MS = 240;
/** Frame probability that counts towards a barge-in (same as the VAD's playback threshold). */
export const BARGE_IN_PROB = 0.9;

export interface BargeInDeps {
  isSpeaking: () => boolean;
  duck: (on: boolean) => void;
  cut: () => void;
  enabled: () => boolean;
}

export class BargeInController {
  private armed = false;
  private voicedMs = 0;
  private ducked = false;
  private cutDone = false;
  /** Barge-ins that actually stopped the assistant (Demo -> Diagnostics). */
  cuts = 0;

  constructor(private deps: BargeInDeps) {}

  /** VAD: a speech segment opened. */
  speechStart(): void {
    this.voicedMs = 0;
    this.cutDone = false;
    this.armed = this.deps.enabled() && this.deps.isSpeaking();
    if (this.armed) this.setDuck(true);
  }

  /** VAD: one processed frame (speech probability, frame length in ms). */
  frame(prob: number, ms: number): void {
    if (!this.armed || this.cutDone) return;
    if (!this.deps.isSpeaking()) {
      // Our line ended by itself while the user spoke: nothing to cut.
      this.release();
      return;
    }
    if (prob >= BARGE_IN_PROB) this.voicedMs += ms;
    if (this.voicedMs >= BARGE_IN_MS) {
      this.cutDone = true;
      this.armed = false;
      this.ducked = false; // the clip is gone; nothing to restore
      this.cuts += 1;
      this.deps.cut();
    }
  }

  /** VAD: the segment ended (or misfired) - restore the volume if we only ducked. */
  speechEnd(): void {
    this.release();
  }

  private release(): void {
    this.armed = false;
    this.setDuck(false);
  }

  private setDuck(on: boolean): void {
    if (this.ducked === on) return;
    this.ducked = on;
    this.deps.duck(on);
  }
}
