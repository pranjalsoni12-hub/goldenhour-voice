import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A Sarvam clip that starts playing and then errors must not be spoken again in full on the
 * browser voice (the "line spoken twice back-to-back" report). A clip that never started
 * still falls back, so nothing is ever lost.
 */
const synthSpoken: string[] = [];
const fakeSynth = {
  speaking: false,
  paused: false,
  getVoices: () => [],
  addEventListener: () => undefined,
  cancel: () => undefined,
  resume: () => undefined,
  speak(u: { text: string; onstart?: () => void; onend?: () => void }) {
    synthSpoken.push(u.text);
    setTimeout(() => u.onstart?.(), 0);
    setTimeout(() => u.onend?.(), 50);
  },
};
class FakeUtterance {
  rate = 1;
  lang = '';
  voice: unknown = null;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public text: string) {}
}

let clipBehaviour: 'plays-then-errors' | 'never-starts' = 'plays-then-errors';
class FakeAudio {
  currentTime = 0;
  onplaying: (() => void) | null = null;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public src: string) {}
  pause() {}
  play() {
    if (clipBehaviour === 'never-starts') {
      setTimeout(() => this.onerror?.(), 5);
      return Promise.resolve();
    }
    setTimeout(() => this.onplaying?.(), 5);
    setTimeout(() => this.onerror?.(), 500); // decode / network error part-way through
    return Promise.resolve();
  }
}

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

async function load() {
  vi.resetModules();
  synthSpoken.length = 0;
  vi.stubGlobal('window', { speechSynthesis: fakeSynth });
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => (init?.method === 'POST' ? json({ audio: 'UklGRg==', mimeType: 'audio/wav', provider: 'sarvam' }) : json({ enabled: true }))),
  );
  const tts = await import('../tts');
  await tts.initCloudTts();
  return tts;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('cloud clip failing part-way', () => {
  it('is not replayed on the browser voice once sound has come out', async () => {
    clipBehaviour = 'plays-then-errors';
    const tts = await load();
    const done = tts.speakLine({ roman: 'Dono haath chhaati ke beech', dev: 'दोनों हाथ छाती के बीच, ज़ोर से और तेज़ दबाइए।', en: 'x' });
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(synthSpoken).toEqual([]);
  });

  it('a clip that never started still falls back to the browser voice (same words)', async () => {
    clipBehaviour = 'never-starts';
    const tts = await load();
    const done = tts.speakLine({ roman: 'Dono haath chhaati ke beech', dev: 'दोनों हाथ छाती के बीच, ज़ोर से और तेज़ दबाइए।', en: 'x' });
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(synthSpoken).toEqual(['दोनों हाथ छाती के बीच, ज़ोर से और तेज़ दबाइए।']);
  });
});
