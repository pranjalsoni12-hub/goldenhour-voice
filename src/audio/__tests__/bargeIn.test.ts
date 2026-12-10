import { describe, expect, it, vi } from 'vitest';
import { BARGE_IN_MS, BargeInController } from '../bargeInController';
import { PlaybackTracker } from '../playbackGate';
import { SarvamSttAdapter } from '../sttAdapter';
import { resetSttStats, sttEngineLabel, sttStats } from '../sttStats';
import { FIRST_CHUNK_MAX_CHARS, LEAD_CLIPS, splitForSpeech } from '../../voice/tts';

/**
 * Barge-in (live test: the assistant kept talking over the crew, turns took 7-15 s):
 *  - the user's voice during playback ducks the line at once and, after >= 240 ms of sustained
 *    speech, cuts it mid-sentence (queued chunks and in-flight fetches cleared);
 *  - a short blip / echo only ducks, then the volume comes back;
 *  - if the "interruption" turns out to be nothing (empty transcript or our own echo), the cut
 *    line is replayed once.
 */
function harness(opts: { speaking?: boolean; enabled?: boolean } = {}) {
  let speaking = opts.speaking ?? true;
  const duck = vi.fn();
  const cut = vi.fn(() => {
    speaking = false;
  });
  const c = new BargeInController({ isSpeaking: () => speaking, duck, cut, enabled: () => opts.enabled ?? true });
  return { c, duck, cut, stop: () => (speaking = false) };
}
const frames = (c: BargeInController, n: number, prob = 0.95, ms = 32) => {
  for (let i = 0; i < n; i++) c.frame(prob, ms);
};

describe('BargeInController', () => {
  it('user speech while the assistant talks: duck at once, cut after >= 240 ms of real voice', () => {
    const { c, duck, cut } = harness();
    c.speechStart();
    expect(duck).toHaveBeenCalledWith(true);
    frames(c, Math.floor(BARGE_IN_MS / 32)); // 224 ms: not yet
    expect(cut).not.toHaveBeenCalled();
    frames(c, 1); // 256 ms
    expect(cut).toHaveBeenCalledTimes(1);
    expect(c.cuts).toBe(1);
    frames(c, 10);
    expect(cut).toHaveBeenCalledTimes(1); // once per segment
  });

  it('a short blip or the speaker echo (below the 0.9 bar) only ducks, then restores the volume', () => {
    const { c, duck, cut } = harness();
    c.speechStart();
    frames(c, 4); // 128 ms of voice
    frames(c, 20, 0.6); // echo residue: never counts
    c.speechEnd();
    expect(cut).not.toHaveBeenCalled();
    expect(duck.mock.calls).toEqual([[true], [false]]);
  });

  it('nothing to cut when the assistant is silent, or while barge-in is disabled (CPR count)', () => {
    const quiet = harness({ speaking: false });
    quiet.c.speechStart();
    frames(quiet.c, 20);
    expect(quiet.duck).not.toHaveBeenCalled();
    expect(quiet.cut).not.toHaveBeenCalled();

    const cpr = harness({ enabled: false });
    cpr.c.speechStart();
    frames(cpr.c, 20);
    expect(cpr.cut).not.toHaveBeenCalled();
  });

  it('the line ending by itself mid-segment just releases the duck', () => {
    const { c, duck, cut, stop } = harness();
    c.speechStart();
    frames(c, 3);
    stop();
    frames(c, 10);
    expect(cut).not.toHaveBeenCalled();
    expect(duck.mock.calls).toEqual([[true], [false]]);
  });
});

describe('false-alarm replay + "Transcribing…" through the Sarvam adapter', () => {
  const tracker = () => new PlaybackTracker(() => () => undefined, () => false);

  it('reports transcribing while the segment is with the recogniser', async () => {
    resetSttStats();
    let release: (v: Record<string, unknown>) => void = () => undefined;
    const post = vi.fn(() => new Promise<Record<string, unknown>>((r) => (release = r)));
    const onTranscribing = vi.fn();
    const onResult = vi.fn();
    const a = new SarvamSttAdapter({ onResult, onTranscribing }, 'emt', post, tracker());
    a.start();
    a.pushSegment(new Float32Array(160));
    expect(onTranscribing).toHaveBeenLastCalledWith(true);
    release({ text: 'confirm' });
    await vi.waitFor(() => expect(onTranscribing).toHaveBeenLastCalledWith(false));
    expect(onResult).toHaveBeenCalledWith('confirm', 0);
  });
});

describe('first audio fast: short first chunk, fixed lead clips never merged', () => {
  it('the first chunk is <= 80 characters; the rest is fetched ahead', () => {
    const line = 'Incoming RED trauma, six minutes out, breathing back after CPR at scene and a suspected head injury. Need orders.';
    const chunks = splitForSpeech(line);
    expect(chunks[0].length).toBeLessThanOrEqual(FIRST_CHUNK_MAX_CHARS);
    expect(chunks.join(' ').replace(/\s+/g, ' ')).toBe(line);
  });

  it('"Saved." stays its own (cached) chunk', () => {
    expect(splitForSpeech('Saved. SpO2 89 and BP 100 by 70.')).toEqual(['Saved.', 'SpO2 89 and BP 100 by 70.']);
    expect(LEAD_CLIPS).toEqual(expect.arrayContaining(['Saved.', 'Confirmed.', "Report sent to Doctor's Hub.", 'All gear marked ready.']));
  });
});

describe('Diagnostics', () => {
  it('a tap-to-talk Hub mic between voice notes reads "VAD idle", never "loading … off"', () => {
    resetSttStats();
    expect(sttEngineLabel({ ...sttStats(), engine: 'sarvam', vad: 'off' })).toBe('STT: Sarvam · VAD idle (tap-to-talk)');
    expect(sttEngineLabel({ ...sttStats(), engine: 'sarvam', vad: 'on' })).toBe('STT: Sarvam + Silero VAD');
    expect(sttStats().bargeIns).toBe(0);
  });
});
