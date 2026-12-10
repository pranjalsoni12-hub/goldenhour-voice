import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The live-test failure: on EMT / ER the mic stayed open while the assistant spoke, Chrome
 * finalised the assistant's own words after the 300 ms echo tail, and they came back as the
 * crew's utterance ("Didn't catch a vital still need away RR and spo2…", "…say divert to
 * reroute or keep same" -> a divert nobody ordered). Fake recogniser + fake speechSynthesis.
 */

type Handler<E = unknown> = ((e: E) => void) | null;
class FakeRecognition {
  static last: FakeRecognition | null = null;
  lang = '';
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  starts = 0;
  aborts = 0;
  running = false;
  onstart: Handler = null;
  onresult: Handler<unknown> = null;
  onerror: Handler<unknown> = null;
  onend: Handler = null;
  constructor() {
    FakeRecognition.last = this;
  }
  start() {
    this.starts += 1;
    this.running = true;
    this.onstart?.(new Event('start'));
  }
  stop() {
    this.end();
  }
  abort() {
    this.aborts += 1;
    this.end();
  }
  private end() {
    if (!this.running) return;
    this.running = false;
    this.onend?.(new Event('end'));
  }
  /** A final result arrives from the speech service. */
  hear(text: string) {
    this.onresult?.({ resultIndex: 0, results: { length: 1, 0: { isFinal: true, length: 1, 0: { transcript: text, confidence: 0.9 } } } });
  }
}

class FakeUtterance {
  rate = 1;
  lang = '';
  voice: unknown = null;
  onstart: Handler = null;
  onend: Handler = null;
  onerror: Handler = null;
  constructor(public text: string) {}
}
/** speechSynthesis that "plays" each line for 2 s. */
const fakeSynth = {
  speaking: false,
  paused: false,
  current: null as FakeUtterance | null,
  getVoices: () => [],
  addEventListener: () => undefined,
  cancel() {
    const u = this.current;
    this.current = null;
    u?.onend?.(new Event('end'));
  },
  resume: () => undefined,
  speak(u: FakeUtterance) {
    this.current = u;
    setTimeout(() => u.onstart?.(new Event('start')), 0);
    setTimeout(() => {
      if (this.current === u) {
        this.current = null;
        u.onend?.(new Event('end'));
      }
    }, 2000);
  },
};

const MISS = "Didn't catch a vital — still need Airway, RR and SpO2. Try saying Airway clear, RR 28, or SpO2 94.";

async function load() {
  vi.resetModules();
  vi.stubGlobal('window', { SpeechRecognition: FakeRecognition, speechSynthesis: fakeSynth });
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  const tts = await import('../tts');
  const { VoiceInput } = await import('../recognition');
  const heard: string[] = [];
  const input = new VoiceInput({ lang: 'en-IN', onResult: (t) => heard.push(t) });
  input.start();
  await vi.advanceTimersByTimeAsync(1);
  return { tts, input, heard, rec: FakeRecognition.last! };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('mic self-echo loop (EMT / ER / bystander)', () => {
  it('the recogniser is aborted the moment the assistant starts speaking and restarts 250 ms after it ends', async () => {
    const { tts, rec } = await load();
    expect(rec.running).toBe(true);
    void tts.speak(MISS, 'en-IN', 1, { role: 'emt', cloud: false });
    await vi.advanceTimersByTimeAsync(1);
    expect(tts.isSpeaking()).toBe(true);
    expect(rec.running).toBe(false);
    expect(rec.aborts).toBe(1);
    const starts = rec.starts;
    await vi.advanceTimersByTimeAsync(2000); // line ends
    expect(tts.isSpeaking()).toBe(false);
    await vi.advanceTimersByTimeAsync(150);
    expect(rec.starts).toBe(starts); // still in the post-playback cooldown
    await vi.advanceTimersByTimeAsync(150);
    expect(rec.starts).toBe(starts + 1);
  });

  it('drops a result inside the cooldown and the assistant\'s own line heard back 1.5 s later; a genuine reading passes', async () => {
    const { tts, rec, heard } = await load();
    void tts.speak(MISS, 'en-IN', 1, { role: 'emt', cloud: false });
    await vi.advanceTimersByTimeAsync(2001);
    rec.hear('try saying airway clear'); // inside 400 ms
    await vi.advanceTimersByTimeAsync(1500);
    rec.hear("Didn't catch a vital still need away RR and spo2 try saying a way clear");
    expect(heard).toEqual([]);
    rec.hear('SpO2 90, pulse 120');
    expect(heard).toEqual(['SpO2 90, pulse 120']);
  });

  it('a later repeat by the crew (over 3 s after playback) is heard', async () => {
    const { tts, rec, heard } = await load();
    void tts.speak('Electronic City Trauma Centre, 5 more minutes. Say divert to reroute, or keep same.', 'en-IN', 1, { role: 'emt', cloud: false });
    await vi.advanceTimersByTimeAsync(2001 + 1200);
    rec.hear('say divert to reroute or keep same'); // echo: dropped
    await vi.advanceTimersByTimeAsync(3000);
    rec.hear('electronic city trauma centre divert'); // the doctor, 4 s later
    expect(heard).toEqual(['electronic city trauma centre divert']);
  });
});
