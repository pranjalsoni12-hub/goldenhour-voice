import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIC_CONSTRAINTS } from '../capture';
import { MIN_INSIDE_PLAYBACK_MS, PlaybackTracker, segmentVerdict, type PlaybackWindow } from '../playbackGate';
import { chooseAdapter, SarvamSttAdapter } from '../sttAdapter';
import { noteSttResult, resetSttStats, sarvamBackingOff, STT_BACKOFF_MS, sttEngineLabel, sttStats } from '../sttStats';
import { VAD_PLAYBACK_TUNING, VAD_TUNING } from '../vad';

const T = 1_000_000;
/** The assistant spoke from T-3000 to T. */
const played: PlaybackWindow = { speakingNow: false, startedAt: T - 3000, endedAt: T };

describe('credit guard: which VAD segments may reach /api/stt', () => {
  it('a 250 ms "हाँ" starting 300 ms before the end of a line is SENT', () => {
    expect(segmentVerdict({ startedAt: T - 300, closedAt: T + 500, speechMs: 250 }, played)).toBe('send');
    // even if the VAD closed it a hair before the line ended: it began in the 400 ms tail
    expect(segmentVerdict({ startedAt: T - 300, closedAt: T - 10, speechMs: 250 }, played)).toBe('send');
  });

  it('a 400 ms blip fully inside playback is DROPPED; 600 ms+ of real talk-over is sent', () => {
    expect(segmentVerdict({ startedAt: T - 2500, closedAt: T - 1500, speechMs: 400 }, played)).toBe('drop_in_playback');
    expect(segmentVerdict({ startedAt: T - 2500, closedAt: T - 1200, speechMs: MIN_INSIDE_PLAYBACK_MS }, played)).toBe('send');
    // still speaking when the segment closed: inside
    expect(segmentVerdict({ startedAt: T - 600, closedAt: T - 100, speechMs: 300 }, { ...played, speakingNow: true, endedAt: 0 })).toBe('drop_in_playback');
  });

  it('a segment that runs past the end of playback is sent whatever its length; no playback -> sent', () => {
    expect(segmentVerdict({ startedAt: T - 2000, closedAt: T + 300, speechMs: 210 }, played)).toBe('send');
    expect(segmentVerdict({ startedAt: T + 2000, closedAt: T + 2600, speechMs: 200 }, played)).toBe('send');
    expect(segmentVerdict({ startedAt: T, closedAt: T + 500, speechMs: 200 }, { speakingNow: false, startedAt: 0, endedAt: 0 })).toBe('send');
  });

  it('getUserMedia keeps echo cancellation + noise suppression on; VAD raises its bar during playback', () => {
    expect(MIC_CONSTRAINTS.audio).toMatchObject({ echoCancellation: true, noiseSuppression: true, autoGainControl: true });
    expect(VAD_TUNING).toMatchObject({ minSpeechMs: 200, preSpeechPadMs: 300, positiveSpeechThreshold: 0.7 });
    expect(VAD_PLAYBACK_TUNING.positiveSpeechThreshold).toBe(0.9);
  });

  it('PlaybackTracker follows the speaking signal', () => {
    let l: (s: boolean) => void = () => undefined;
    let now = 100;
    const tr = new PlaybackTracker((fn) => ((l = fn), () => undefined), () => false, () => now);
    l(true);
    now = 900;
    l(false);
    expect(tr.window()).toEqual({ speakingNow: false, startedAt: 100, endedAt: 900 });
  });
});

describe('SarvamSttAdapter', () => {
  let speaking = false;
  const tracker = () => new PlaybackTracker(() => () => undefined, () => speaking);
  beforeEach(() => {
    resetSttStats();
    speaking = false;
  });
  afterEach(() => vi.useRealTimers());

  it('posts one WAV per segment with its role and hands back the transcript', async () => {
    const post = vi.fn(async () => ({ text: 'हाँ है', model: 'saaras:v4' }));
    const onResult = vi.fn();
    const a = new SarvamSttAdapter({ onResult }, 'emt', post, tracker());
    a.start();
    a.pushSegment(new Float32Array(16_000 * 0.3));
    await vi.waitFor(() => expect(onResult).toHaveBeenCalledWith('हाँ है', 0));
    const [url, body] = post.mock.calls[0] as unknown as [string, { audio: string; role: string }];
    expect(url).toBe('/api/stt');
    expect(body.role).toBe('emt');
    expect(atob(body.audio).slice(0, 4)).toBe('RIFF');
    expect(sttStats()).toMatchObject({ sent: 1, ok: 1, model: 'saaras:v4' });
  });

  it('drops in-playback blips before any request and counts them', () => {
    const post = vi.fn(async () => ({ text: 'x' }));
    const tr = { window: () => ({ speakingNow: true, startedAt: Date.now() - 2000, endedAt: 0 }), destroy: () => undefined } as unknown as PlaybackTracker;
    const a = new SarvamSttAdapter({ onResult: vi.fn() }, 'bystander', post, tr);
    a.start();
    const now = Date.now();
    a.pushSegment(new Float32Array(100), { startedAt: now - 900, closedAt: now - 100, speechMs: 300 });
    expect(post).not.toHaveBeenCalled();
    expect(sttStats().droppedInPlayback).toBe(1);
  });

  it('one request in flight + one queued (newest wins); empty transcript -> onSilence', async () => {
    let release: (v: Record<string, unknown>) => void = () => undefined;
    const post = vi
      .fn()
      .mockImplementationOnce(() => new Promise((r) => (release = r)))
      .mockResolvedValue({ text: '' });
    const onSilence = vi.fn();
    const a = new SarvamSttAdapter({ onResult: vi.fn(), onSilence }, 'er', post, tracker());
    a.start();
    a.pushSegment(new Float32Array(10));
    a.pushSegment(new Float32Array(20));
    a.pushSegment(new Float32Array(30));
    expect(post).toHaveBeenCalledTimes(1);
    expect(sttStats().droppedBusy).toBe(1);
    release({ text: '' });
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(onSilence).toHaveBeenCalledTimes(2));
  });

  it('3 failures in a row -> backoff (browser for 30 s) and onBackoff once; then Sarvam again', async () => {
    const post = vi.fn(async () => ({ text: null, reason: 'sarvam_stt_timeout' }));
    const onBackoff = vi.fn();
    const a = new SarvamSttAdapter({ onResult: vi.fn(), onBackoff }, 'emt', post, tracker());
    a.start();
    for (let i = 0; i < 3; i++) {
      a.pushSegment(new Float32Array(10));
      await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(i + 1));
      await new Promise((r) => setTimeout(r, 0));
    }
    await vi.waitFor(() => expect(onBackoff).toHaveBeenCalledTimes(1));
    expect(sarvamBackingOff()).toBe(true);
    expect(sarvamBackingOff(Date.now() + STT_BACKOFF_MS + 1)).toBe(false);
    expect(sttStats()).toMatchObject({ failed: 3, lastReason: 'sarvam_stt_timeout' });
  });

  it('a success resets the failure streak', () => {
    noteSttResult({ ok: false, reason: 'a' });
    noteSttResult({ ok: false, reason: 'b' });
    noteSttResult({ ok: true, ms: 400 });
    noteSttResult({ ok: false, reason: 'c' });
    noteSttResult({ ok: false, reason: 'd' });
    expect(sarvamBackingOff()).toBe(false);
  });

  it('a stopped adapter sends nothing', async () => {
    const onResult = vi.fn();
    const post = vi.fn(async () => ({ text: 'ok' }));
    const a = new SarvamSttAdapter({ onResult }, 'bystander', post, tracker());
    a.start();
    a.stop();
    a.pushSegment(new Float32Array(10)); // stopped: nothing sent
    expect(post).not.toHaveBeenCalled();
  });
});

describe('diagnostics + adapter choice', () => {
  it('labels the engine for Demo -> Diagnostics', () => {
    expect(sttEngineLabel({ ...sttStats(), engine: 'sarvam', vad: 'on' })).toBe('STT: Sarvam + Silero VAD');
    expect(sttEngineLabel({ ...sttStats(), engine: 'browser' })).toBe('STT: Browser (RMS meter)');
    expect(sttEngineLabel({ ...sttStats(), engine: 'backoff' })).toBe('STT: Browser · Sarvam backoff');
  });

  it('/api/stt {adapter: sarvam} selects the Sarvam adapter', () => {
    expect(chooseAdapter({ enabled: true, adapter: 'sarvam', model: 'saaras:v4' })).toEqual({ adapter: 'sarvam', model: 'saaras:v4' });
  });
});
