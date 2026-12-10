/**
 * Credit guard for cloud speech-to-text: the mic stays open while the assistant talks (the
 * browser's echo cancellation is on), so a reply right after a question is caught whole - but
 * laptop-speaker playback must not turn into a stream of paid /api/stt requests.
 *
 *   - A VAD segment that runs PAST the end of playback, or starts in its last 400 ms, is always
 *     sent, whatever its length: a 250 ms "हाँ" said over the tail of a question gets through.
 *   - A segment that stays entirely INSIDE playback is sent only if it is >= 600 ms of speech
 *     (someone really talking over the assistant); shorter blips are dropped before any request.
 *   - Everything outside playback is sent.
 * The transcript of anything sent still passes the text echo check (isLikelyEcho).
 */
export const PLAYBACK_TAIL_MS = 400;
export const MIN_INSIDE_PLAYBACK_MS = 600;

export interface SegmentTiming {
  /** VAD speech start (ms epoch). */
  startedAt: number;
  /** When the VAD closed the segment (ms epoch). */
  closedAt: number;
  /** Speech duration (ms). */
  speechMs: number;
}

export interface PlaybackWindow {
  speakingNow: boolean;
  /** Start of the current / last playback (0 = never played). */
  startedAt: number;
  /** End of the last playback (0 = never ended). */
  endedAt: number;
}

export type SegmentVerdict = 'send' | 'drop_in_playback';

export function segmentVerdict(seg: SegmentTiming, play: PlaybackWindow): SegmentVerdict {
  if (!play.startedAt) return 'send';
  const playEnd = play.speakingNow ? Infinity : play.endedAt;
  const overlaps = seg.startedAt < playEnd && seg.closedAt > play.startedAt;
  if (!overlaps) return 'send';
  // Extends past the end of playback, or begins in its last 400 ms: a real answer.
  if (!play.speakingNow && (seg.closedAt > play.endedAt || seg.startedAt >= play.endedAt - PLAYBACK_TAIL_MS)) return 'send';
  return seg.speechMs >= MIN_INSIDE_PLAYBACK_MS ? 'send' : 'drop_in_playback';
}

/** Live playback window from the TTS speaking signal. */
export class PlaybackTracker {
  private startedAt = 0;
  private endedAt = 0;
  private speaking = false;
  private unsubscribe: () => void;

  constructor(onSpeakingChange: (l: (speaking: boolean) => void) => () => void, isSpeaking: () => boolean, private now: () => number = Date.now) {
    this.speaking = isSpeaking();
    if (this.speaking) this.startedAt = now();
    this.unsubscribe = onSpeakingChange((s) => {
      if (s === this.speaking) return;
      this.speaking = s;
      if (s) this.startedAt = this.now();
      else this.endedAt = this.now();
    });
  }

  window(): PlaybackWindow {
    return { speakingNow: this.speaking, startedAt: this.startedAt, endedAt: this.endedAt };
  }

  destroy(): void {
    this.unsubscribe();
  }
}
