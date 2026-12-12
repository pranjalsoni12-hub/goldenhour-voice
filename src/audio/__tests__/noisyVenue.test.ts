import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setFilePickerOpen } from '../filePicker';
import { AmbientFloor, NEAR_FIELD_SNR_DB, nearFieldVerdict, segmentSpeechDb } from '../nearField';
import { pttDown, pttUp, resetPtt, setPttEnabled } from '../ptt';
import { PlaybackTracker } from '../playbackGate';
import { RoadNoiseGuard } from '../roadNoise';
import { SarvamSttAdapter } from '../sttAdapter';
import { resetSttStats, sttStats } from '../sttStats';
import { VAD_TUNING, type VadCallbacks } from '../vad';
import { repeatsSpokenWords } from '../../voice/echoGuard';

/** A tone-free "signal" at a fixed amplitude (dBFS = 20·log10(a)). */
const level = (amp: number, ms: number) => new Float32Array(Math.round((16000 * ms) / 1000)).fill(amp);
const db = (amp: number) => 20 * Math.log10(amp);

describe('near-field SNR gate (0 ms: arithmetic on audio already in hand)', () => {
  it('learns the ambient floor only from quiet listening, after a 2 s warm-up', () => {
    const f = new AmbientFloor();
    for (let i = 0; i < 10; i++) f.feed(db(0.01), 100);
    expect(f.floorDb).toBeNull(); // 1 s: still warming up
    for (let i = 0; i < 15; i++) f.feed(db(0.01), 100, { speech: i % 2 === 0 }); // speech ticks ignored
    expect(f.floorDb).toBeNull();
    for (let i = 0; i < 20; i++) f.feed(db(0.01), 100, { botSpeaking: false });
    expect(f.floorDb).toBeCloseTo(-40, 0);
  });

  it('the segment level is its voiced part - the redemption tail of silence does not dilute it', () => {
    // a 250 ms "हाँ" inside 300 ms of pre-pad and the 550 ms redemption tail
    const seg = new Float32Array([...level(0.0001, 300), ...level(0.2, 250), ...level(0.0001, VAD_TUNING.redemptionMs)]);
    expect(segmentSpeechDb(seg)).toBeCloseTo(db(0.2), 0);
  });

  it('distant speech (+3 dB over the hall) is dropped, close speech (+15 dB) is sent; no floor yet = send', () => {
    const off = { enabled: false, held: false };
    expect(nearFieldVerdict(-37, -40, off).verdict).toBe('drop_far_field');
    expect(nearFieldVerdict(-40 + NEAR_FIELD_SNR_DB, -40, off).verdict).toBe('send');
    expect(nearFieldVerdict(-25, -40, off).verdict).toBe('send');
    expect(nearFieldVerdict(-37, null, off).verdict).toBe('send');
  });

  it('Noisy venue push-to-talk: only held speech is sent - and held speech BYPASSES the SNR gate', () => {
    expect(nearFieldVerdict(-25, -40, { enabled: true, held: false }).verdict).toBe('drop_ptt_not_held');
    expect(nearFieldVerdict(-39, -40, { enabled: true, held: true }).verdict).toBe('send'); // soft, but intentional
  });
});

describe('RoadNoiseGuard drops far-field segments before /api/stt', () => {
  let vadCb: VadCallbacks = {};
  let amp = 0.01;
  const deps = (ptt?: { enabled: () => boolean; covered: () => boolean }) => ({
    captureSupported: () => true,
    startCapture: async () => ({
      stream: {} as MediaStream,
      filtered: {} as MediaStream,
      ctx: {} as AudioContext,
      analyser: { fftSize: 32, getFloatTimeDomainData: (b: Float32Array) => b.fill(amp) } as unknown as AnalyserNode,
      stop: () => undefined,
    }),
    loadVad: async (_s: MediaStream, _c: AudioContext, cb: VadCallbacks) => ((vadCb = cb), { destroy: () => undefined }),
    isSpeaking: () => false,
    onSpeakingChange: () => () => undefined,
    playingEngine: () => null,
    replay: vi.fn(),
    ...(ptt ? { ptt } : {}),
  });
  beforeEach(() => {
    vi.useFakeTimers();
    resetSttStats();
    amp = 0.01; // hall floor -40 dBFS
  });
  afterEach(() => vi.useRealTimers());

  const speak = (a: number) => {
    vadCb.onSpeechStart?.();
    vi.advanceTimersByTime(400 + VAD_TUNING.redemptionMs);
    vadCb.onSpeechEnd?.(new Float32Array([...level(a, 400), ...level(0.001, VAD_TUNING.redemptionMs)]));
  };

  it('PA across the hall (+3 dB) never reaches the recogniser; the presenter at the mic (+15 dB) does', async () => {
    const onSegment = vi.fn();
    const d = deps();
    const g = new RoadNoiseGuard(d);
    await g.start({ onHighNoise: () => undefined, onSegment });
    vi.advanceTimersByTime(3000); // floor learnt from quiet ticks
    speak(0.0141); // ~+3 dB
    expect(onSegment).not.toHaveBeenCalled();
    expect(sttStats().droppedFarField).toBe(1);
    expect(d.replay).toHaveBeenCalled(); // a line a distant voice cut is said again
    speak(0.056); // ~+15 dB
    expect(onSegment).toHaveBeenCalledTimes(1);
    expect(sttStats().medianSnrDb).not.toBeNull();
    g.stop();
  });

  it('with push-to-talk held, even a soft segment is sent; not held, nothing is', async () => {
    const onSegment = vi.fn();
    let held = false;
    const g = new RoadNoiseGuard(deps({ enabled: () => true, covered: () => held }));
    await g.start({ onHighNoise: () => undefined, onSegment });
    vi.advanceTimersByTime(3000);
    speak(0.056);
    expect(onSegment).not.toHaveBeenCalled();
    expect(sttStats().droppedPtt).toBe(1);
    held = true;
    speak(0.0105); // barely above the floor - intentional push-to-talk
    expect(onSegment).toHaveBeenCalledTimes(1);
    g.stop();
  });
});

describe('push-to-talk module', () => {
  afterEach(() => resetPtt());
  it('Space / touch holds only count while the Noisy venue switch is on', async () => {
    const { pttCovered, pttHeld } = await import('../ptt');
    pttDown(1000);
    expect(pttHeld()).toBe(false); // switch off
    setPttEnabled(true);
    pttDown(1000);
    expect(pttHeld()).toBe(true);
    expect(pttCovered(900, 2000)).toBe(true);
    pttUp(2500);
    expect(pttCovered(2000, 3000)).toBe(true); // released while speaking
    expect(pttCovered(4000, 5000)).toBe(false); // spoke after letting go
  });
});

describe('short answer over the read-back tail', () => {
  const T = Date.now();
  const inPlayback = { window: () => ({ speakingNow: true, startedAt: T - 2000, endedAt: 0 }), destroy: () => undefined } as unknown as PlaybackTracker;
  beforeEach(() => resetSttStats());
  afterEach(() => setFilePickerOpen(false));

  it('a 250 ms "हाँ" said over "…confirm?" is sent when a reading is pending (dropped otherwise)', async () => {
    const post = vi.fn(async () => ({ text: 'हाँ' }));
    const onResult = vi.fn();
    const idle = new SarvamSttAdapter({ onResult }, 'emt', post, inPlayback);
    idle.start();
    idle.pushSegment(new Float32Array(100), { startedAt: T - 900, closedAt: T - 100, speechMs: 250 });
    expect(post).not.toHaveBeenCalled();
    const awaiting = new SarvamSttAdapter({ onResult, awaitingShortAnswer: () => true }, 'emt', post, inPlayback);
    awaiting.start();
    awaiting.pushSegment(new Float32Array(100), { startedAt: T - 900, closedAt: T - 100, speechMs: 250 });
    await vi.waitFor(() => expect(onResult).toHaveBeenCalledWith('हाँ', 0));
  });

  it('…but our own "confirm" coming back over playback is never a confirmation', () => {
    expect(repeatsSpokenWords('confirm', T, ['SpO2 90, confirm?'])).toBe(true);
    expect(repeatsSpokenWords('हाँ', T, ['SpO2 90, confirm?'])).toBe(false);
    expect(repeatsSpokenWords('yes confirm', T, ['SpO2 90, confirm?'])).toBe(false);
  });

  it('nothing is sent while the photo file picker is open', () => {
    const post = vi.fn(async () => ({ text: 'x' }));
    const a = new SarvamSttAdapter({ onResult: vi.fn() }, 'bystander', post, { window: () => ({ speakingNow: false, startedAt: 0, endedAt: 0 }), destroy: () => undefined } as unknown as PlaybackTracker);
    a.start();
    setFilePickerOpen(true);
    a.pushSegment(new Float32Array(100));
    expect(post).not.toHaveBeenCalled();
  });
});

describe('a crew report is never an echo', () => {
  it('"I have put on everything on the checklist" right after "…the rest on the checklist" is the crew talking', async () => {
    const { isLikelyEcho } = await import('../../voice/echoGuard');
    const brief = 'Unconscious, severe bleeding reported — prep the suction, oxygen and the rest on the checklist.';
    const T = 50_000;
    expect(isLikelyEcho('I have put on everything on the checklist', T, [brief], T - 1000, false)).toBe(false);
    expect(isLikelyEcho('SpO2 94 confirm', T, ['SpO2 90, confirm?'], T - 500, false)).toBe(false);
    // our own words coming back are still an echo
    expect(isLikelyEcho('prep the suction oxygen and the rest', T, [brief], T - 1000, false)).toBe(true);
  });
});

describe('answering the ER briefing is never an echo', () => {
  it('"refer to Electronic City" right after "… referring to Electronic City … Refer, or accept here?" is the doctor', async () => {
    const { isLikelyEcho } = await import('../../voice/echoGuard');
    const brief = 'This hospital lacks Neurosurgery — I recommend referring to Electronic City Trauma Centre, 5 more minutes. Refer, or accept here?';
    const T = 80_000;
    expect(isLikelyEcho('refer to Electronic City', T, [brief], T - 800, false)).toBe(false);
    expect(isLikelyEcho('accept the patient here', T, [brief], T - 800, false)).toBe(false);
    expect(isLikelyEcho('refer or accept here', T, [brief], T - 800, false)).toBe(true); // our own words back
  });
});
