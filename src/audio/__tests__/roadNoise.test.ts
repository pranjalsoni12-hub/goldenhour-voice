import { describe, expect, it, vi } from 'vitest';
import { isLikelyEcho } from '../../voice/echoGuard';
import { echoOverlap, hasActionIntent, newActionSignal } from '../bargeIn';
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

describe('layer 3: echo guard (mic paused while speaking, late echoes dropped)', () => {
  const asking = 'क्या खून बह रहा है? Kya khoon beh raha hai?';
  const T = 100_000;
  /** Heard 1.5 s after the line finished playing. */
  const echo = (heard: string, line = asking) => isLikelyEcho(heard, T, [line], T - 1500, false);

  it('echo overlap is measured against the HEARD words', () => {
    expect(echoOverlap('खून बह रहा', asking)).toBe(1); // short echoed fragment
    expect(echoOverlap('रुको', asking)).toBe(0);
    expect(echoOverlap('', asking)).toBe(0);
  });

  it('drops the assistant hearing itself shortly after a line', () => {
    expect(echo('क्या खून बह रहा है')).toBe(true);
    expect(echo('khoon beh raha hai')).toBe(true);
    expect(echo("Didn't catch a vital still need away RR and spo2", "Didn't catch a vital — still need Airway, RR and SpO2. Try saying Airway clear, RR 28, or SpO2 94.")).toBe(true);
    expect(echo('say divert to reroute or keep same', 'Electronic City Trauma Centre, 5 more minutes. Say divert to reroute, or keep same.')).toBe(true);
  });

  it('short answers, new actions and anything well after playback are never echo', () => {
    expect(echo('रुको')).toBe(false); // under 3 words: a real answer
    expect(echo('हाँ बह रहा')).toBe(false); // the answer repeats the question's words
    expect(echo('हाँ खून बह रहा है')).toBe(false);
    // Speaker echo keeps the line's order: an answer that OPENS with "no" is the caller.
    expect(echo('no it is not', 'Is it 5 minutes? Say yes or no.')).toBe(false);
    expect(echo('say yes or no', 'Is it 5 minutes? Say yes or no.')).toBe(true); // the line's own tail
    expect(echo('divert to electronic city', 'Electronic City Trauma Centre, 5 more minutes.')).toBe(false); // a command it did not say
    expect(echo('एम्बुलेंस आ गई है अब', 'नज़र रखिए, एम्बुलेंस आ रही है')).toBe(false); // a new action
    expect(echo('साँस नहीं चल रही है', 'क्या साँस चल रही है?')).toBe(false);
    expect(isLikelyEcho('क्या खून बह रहा है', T, [asking], T - 4000, false)).toBe(false); // 4 s later: the caller repeating
    expect(isLikelyEcho('क्या खून बह रहा है', T, [asking], 0, false)).toBe(false); // nothing has played
    expect(isLikelyEcho('क्या खून बह रहा है', T, [asking], 0, true)).toBe(true); // still speaking
  });

  it('a new action is one the line did not carry', () => {
    expect(newActionSignal('साँस नहीं चल रही', 'क्या साँस चल रही है?')).toBe(true);
    expect(newActionSignal('एम्बुलेंस आ गई', 'नज़र रखिए, एम्बुलेंस आ रही है')).toBe(true);
    expect(newActionSignal('क्या साँस चल रही है', 'क्या साँस चल रही है? Kya saans chal rahi hai?')).toBe(false);
    expect(newActionSignal('ठीक है', asking)).toBe(false);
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
