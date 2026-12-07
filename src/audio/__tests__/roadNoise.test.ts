import { describe, expect, it, vi } from 'vitest';
import { echoOverlap, hasActionIntent, shouldBargeIn } from '../bargeIn';
import { FILTER_CHAIN, MIC_CONSTRAINTS } from '../capture';
import { NoiseMonitor, rmsDbfs } from '../noiseMonitor';
import { RoadNoiseGuard, shouldReleaseCapture } from '../roadNoise';
import { VAD_ASSET_PATH, VAD_TUNING } from '../vad';

describe('layer 1: DSP constraints + band-pass', () => {
  it('asks the browser for noise suppression, echo cancellation and AGC', () => {
    expect(MIC_CONSTRAINTS.audio).toMatchObject({ noiseSuppression: true, echoCancellation: true, autoGainControl: true });
  });
  it('high-passes at 110 Hz and low-passes at 3800 Hz', () => {
    expect(FILTER_CHAIN).toEqual([
      { type: 'highpass', hz: 110 },
      { type: 'lowpass', hz: 3800 },
    ]);
  });
});

describe('layer 2: Silero VAD tuning', () => {
  it('uses a 0.7 speech threshold and ~550 ms of silence, served from /vad/', () => {
    expect(VAD_TUNING).toMatchObject({ positiveSpeechThreshold: 0.7, redemptionMs: 550 });
    expect(VAD_ASSET_PATH).toBe('/vad/');
  });
});

describe('layer 3: word-gated barge-in', () => {
  const asking = 'क्या खून बह रहा है? Kya khoon beh raha hai?';

  it('echo overlap is measured against the HEARD words', () => {
    expect(echoOverlap('खून बह रहा', asking)).toBe(1); // short echoed fragment
    expect(echoOverlap('रुको', asking)).toBe(0);
    expect(echoOverlap('', asking)).toBe(0);
  });

  it('drops the bot hearing itself, noise and words with no action', () => {
    expect(shouldBargeIn('क्या खून बह रहा है', asking)).toBe(false);
    expect(shouldBargeIn('khoon beh raha', asking)).toBe(false);
    expect(shouldBargeIn('...', asking)).toBe(false);
    expect(shouldBargeIn('gaadi wahan', asking)).toBe(false);
    expect(shouldBargeIn('ठीक है', asking)).toBe(false);
  });

  it('lets action words through: stop, not breathing, arrival', () => {
    expect(shouldBargeIn('रुको', asking)).toBe(true);
    expect(shouldBargeIn('ruko ruko', asking)).toBe(true);
    expect(shouldBargeIn('साँस नहीं चल रही', 'दोनों हाथ छाती के बीच')).toBe(true);
    expect(shouldBargeIn('एम्बुलेंस आ गई', 'नज़र रखिए, एम्बुलेंस आ रही है')).toBe(true);
    expect(shouldBargeIn('saans aa gayi', 'एक, दो, तीन, चार')).toBe(true);
  });

  it('when the neural VAD runs and hears no person, nothing interrupts (horn / truck)', () => {
    expect(shouldBargeIn('रुको', asking, false)).toBe(false);
    expect(shouldBargeIn('रुको', asking, true)).toBe(true);
    expect(shouldBargeIn('रुको', asking, null)).toBe(true); // VAD unavailable -> words alone decide
  });

  it('action intent covers flags and arrival', () => {
    expect(hasActionIntent('behosh hai')).toBe(true);
    expect(hasActionIntent('doctor aa gaye')).toBe(true);
    expect(hasActionIntent('accha')).toBe(false);
  });
});

describe('layer 4: High-Noise Mode auto-trigger', () => {
  it('rmsDbfs: silence is -Infinity, full-scale sine is about -3 dBFS', () => {
    expect(rmsDbfs(new Float32Array(64))).toBe(-Infinity);
    const sine = Float32Array.from({ length: 4800 }, (_, i) => Math.sin((2 * Math.PI * i) / 48));
    expect(rmsDbfs(sine)).toBeCloseTo(-3.01, 1);
  });

  it('turns on only after 3 s of sustained noise', () => {
    const m = new NoiseMonitor();
    for (let t = 0; t <= 2900; t += 100) expect(m.feed(-20, t)).toBe(false);
    expect(m.feed(-20, 3000)).toBe(true);
  });

  it('a short horn or quiet gap resets the timer', () => {
    const m = new NoiseMonitor();
    for (let t = 0; t <= 2000; t += 100) m.feed(-20, t);
    m.feed(-60, 2100); // gap
    for (let t = 2200; t <= 5000; t += 100) expect(m.feed(-20, t)).toBe(false);
    expect(m.feed(-20, 5200)).toBe(true);
  });

  it('never counts a person speaking or the bot talking as road noise', () => {
    const m = new NoiseMonitor();
    for (let t = 0; t <= 10_000; t += 100) m.feed(-15, t, { speech: true });
    expect(m.highNoise).toBe(false);
    for (let t = 0; t <= 10_000; t += 100) m.feed(-15, t, { botSpeaking: true });
    expect(m.highNoise).toBe(false);
  });

  it('releases after 8 s of quiet', () => {
    const m = new NoiseMonitor();
    for (let t = 0; t <= 3000; t += 100) m.feed(-20, t);
    expect(m.highNoise).toBe(true);
    for (let t = 3100; t < 11_100; t += 100) expect(m.feed(-60, t)).toBe(true);
    expect(m.feed(-60, 11_100)).toBe(false);
  });
});

describe('barge-in: echoes of action words vs new actions', () => {
  it('the bot saying "खून" or "साँस" never interrupts itself', () => {
    expect(shouldBargeIn('क्या साँस चल रही है', 'क्या साँस चल रही है? Kya saans chal rahi hai?')).toBe(false);
    expect(shouldBargeIn('हिलाइए मत', 'नज़र रखिए, हिलाइए मत, एम्बुलेंस आ रही है।')).toBe(false);
  });
  it('a new action the bot is not saying always gets through', () => {
    expect(shouldBargeIn('साँस नहीं चल रही', 'क्या साँस चल रही है?')).toBe(true);
  });
});

describe('no raw mic held open during browser TTS when the VAD is unavailable', () => {
  it('shouldReleaseCapture only for VAD unavailable + browser speech playing', () => {
    expect(shouldReleaseCapture('unavailable', true, 'Browser TTS')).toBe(true);
    expect(shouldReleaseCapture('unavailable', true, 'Sarvam')).toBe(false); // cloud clip: no 8 kHz call profile
    expect(shouldReleaseCapture('on', true, 'Browser TTS')).toBe(false); // the VAD needs the stream
    expect(shouldReleaseCapture('unavailable', false, 'Browser TTS')).toBe(false);
  });

  it('releases the capture for the length of a browser line and reopens it afterwards', async () => {
    let ttsListener: ((speaking: boolean) => void) | null = null;
    let engine: 'Browser TTS' | 'Sarvam' | null = null;
    const captures: Array<{ stop: ReturnType<typeof vi.fn> }> = [];
    const startCapture = vi.fn(async () => {
      const c = {
        stream: {} as MediaStream,
        filtered: {} as MediaStream,
        ctx: {} as AudioContext,
        analyser: { fftSize: 32, getFloatTimeDomainData: () => undefined } as unknown as AnalyserNode,
        stop: vi.fn(),
      };
      captures.push(c);
      return c;
    });
    const guard = new RoadNoiseGuard({
      captureSupported: () => true,
      startCapture,
      loadVad: async () => null, // VAD failed to load
      isSpeaking: () => false,
      onSpeakingChange: (l) => {
        ttsListener = l;
        return () => {
          ttsListener = null;
        };
      },
      playingEngine: () => engine,
    });
    await guard.start({ onHighNoise: () => undefined });
    expect(guard.vadState).toBe('unavailable');
    expect(guard.capturing).toBe(true);

    engine = 'Sarvam';
    ttsListener!(true);
    expect(guard.capturing).toBe(true); // cloud clip: keep the meter running
    ttsListener!(false);

    engine = 'Browser TTS';
    ttsListener!(true);
    expect(captures[0].stop).toHaveBeenCalled();
    expect(guard.capturing).toBe(false);

    engine = null;
    ttsListener!(false);
    await Promise.resolve();
    await Promise.resolve();
    expect(startCapture).toHaveBeenCalledTimes(2);
    expect(guard.capturing).toBe(true);

    guard.stop();
    expect(captures[1].stop).toHaveBeenCalled();
    expect(ttsListener).toBeNull();
  });
});
