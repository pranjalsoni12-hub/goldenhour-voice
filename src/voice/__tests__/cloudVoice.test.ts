import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Cloud voice resilience (a live test fell back to the browser voice after ONE Sarvam timeout
 * and stayed there for the rest of the call):
 *  - a failed line is spoken on the browser voice for that line only - the next line tries
 *    Sarvam again;
 *  - only 3 failures in a row pause the cloud, for 10 s at most, then it recovers by itself;
 *  - a transient 429 / 5xx is retried once before the browser voice;
 *  - long lines go out sentence by sentence, all requested at once (fetch-ahead);
 *  - presenter mute plays nothing but still logs.
 */
const heard: string[] = [];
const fakeSynth = {
  speaking: false,
  paused: false,
  getVoices: () => [],
  addEventListener: () => undefined,
  cancel: () => undefined,
  resume: () => undefined,
  speak(u: { text: string; onstart?: () => void; onend?: () => void }) {
    heard.push(`browser:${u.text}`);
    setTimeout(() => u.onstart?.(), 0);
    setTimeout(() => u.onend?.(), 20);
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
class FakeAudio {
  currentTime = 0;
  onplaying: (() => void) | null = null;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public src: string) {}
  pause() {}
  play() {
    heard.push(`cloud:${clipText.get(this.src) ?? '?'}`);
    setTimeout(() => this.onplaying?.(), 1);
    setTimeout(() => this.onended?.(), 20);
    return Promise.resolve();
  }
}
const clipText = new Map<string, string>();
let blobN = 0;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** Per-request outcome: 'ok' or a 503 reason. */
let plan: Array<'ok' | string> = [];
const posted: Array<{ text: string; at: number }> = [];

async function load() {
  vi.resetModules();
  heard.length = 0;
  posted.length = 0;
  clipText.clear();
  vi.stubGlobal('window', { speechSynthesis: fakeSynth });
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('URL', {
    createObjectURL: (b: Blob & { __text?: string }) => {
      const url = `blob:${++blobN}`;
      clipText.set(url, b.__text ?? '');
      return url;
    },
    revokeObjectURL: () => undefined,
  });
  vi.stubGlobal(
    'Blob',
    class {
      __text: string;
      constructor(parts: Uint8Array[]) {
        this.__text = new TextDecoder().decode(parts[0]);
      }
    },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return json({ enabled: true });
      const { text } = JSON.parse(init.body as string) as { text: string };
      posted.push({ text, at: Date.now() });
      const outcome = plan.shift() ?? 'ok';
      await new Promise((r) => setTimeout(r, 30));
      if (outcome !== 'ok') return json({ audio: null, reason: outcome }, 503);
      const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(text)));
      return json({ audio: b64, mimeType: 'audio/wav', provider: 'sarvam', model: 'bulbul:v4-flash' });
    }),
  );
  const tts = await import('../tts');
  const mute = await import('../mute');
  await tts.initCloudTts();
  return { tts, mute };
}

beforeEach(() => {
  vi.useFakeTimers();
  plan = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const run = async <T>(p: Promise<T>) => {
  await vi.advanceTimersByTimeAsync(2000);
  return p;
};

describe('splitForSpeech', () => {
  it('splits at sentence ends, merges tiny pieces, and caps every chunk', async () => {
    const { tts } = await load();
    expect(tts.splitForSpeech('जी। दोनों हाथ छाती के बीच रखिए। ज़ोर से और तेज़ दबाइए, मैं गिनती गिनूँगी।')).toEqual(['जी। दोनों हाथ छाती के बीच रखिए।', 'ज़ोर से और तेज़ दबाइए, मैं गिनती गिनूँगी।']);
    expect(tts.splitForSpeech('SpO2 2.5 is fine. Next?')).toEqual(['SpO2 2.5 is fine. Next?']);
    const long = `${'बहुत लंबा वाक्य '.repeat(20)}है।`;
    for (const c of tts.splitForSpeech(long)) expect(c.length).toBeLessThanOrEqual(tts.CHUNK_MAX_CHARS);
    expect(tts.splitForSpeech(long).join(' ').replace(/\s+/g, ' ')).toBe(long.replace(/\s+/g, ' ').trim());
  });
});

describe('cloud voice never latches to the browser voice', () => {
  it('a timeout plays THAT line on the browser voice; the next line is Sarvam again', async () => {
    const { tts } = await load();
    plan = ['sarvam_timeout', 'ok'];
    await run(tts.speak('पहली लाइन।', 'hi-IN'));
    await run(tts.speak('दूसरी लाइन।', 'hi-IN'));
    expect(heard).toEqual(['browser:पहली लाइन।', 'cloud:दूसरी लाइन।']);
    expect(tts.voiceStats()).toEqual({ cloud: 1, browser: 1, lastReason: 'sarvam_timeout' });
    expect(tts.cloudBackingOff()).toBe(false);
  });

  it('a 429 rate limit is retried once and the line is still her voice; a timeout is never retried', async () => {
    const { tts } = await load();
    plan = ['sarvam_http_429', 'ok'];
    await run(tts.speak('एक।', 'hi-IN'));
    expect(posted.length).toBe(2);
    expect(heard).toEqual(['cloud:एक।']);
    plan = ['sarvam_timeout', 'ok'];
    await run(tts.speak('दो।', 'hi-IN'));
    expect(posted.length).toBe(3);
    expect(heard[heard.length - 1]).toBe('browser:दो।');
  });

  it('3 failures in a row pause the cloud briefly (10 s), then it recovers on its own', async () => {
    const { tts } = await load();
    expect(tts.CLOUD_BACKOFF_MS).toBe(10_000);
    plan = ['sarvam_timeout', 'sarvam_empty', 'sarvam_timeout'];
    for (const t of ['एक।', 'दो।', 'तीन।']) await run(tts.speak(t, 'hi-IN'));
    expect(tts.cloudBackingOff()).toBe(true);
    const before = posted.length;
    await run(tts.speak('चार।', 'hi-IN')); // during the pause: straight to the browser, no request
    expect(posted.length).toBe(before);
    expect(heard[heard.length - 1]).toBe('browser:चार।');
    await vi.advanceTimersByTimeAsync(tts.CLOUD_BACKOFF_MS);
    expect(tts.cloudBackingOff()).toBe(false);
    await run(tts.speak('पाँच।', 'hi-IN'));
    expect(heard[heard.length - 1]).toBe('cloud:पाँच।');
  });

  it('one success resets the streak (2 failures, a success, 2 failures: no pause)', async () => {
    const { tts } = await load();
    plan = ['x', 'x', 'ok', 'x', 'x'];
    for (const t of ['a.', 'b.', 'c.', 'd.', 'e.']) await run(tts.speak(t, 'en-IN'));
    expect(tts.cloudBackingOff()).toBe(false);
  });

  it('long lines: every sentence is requested at once, played in order; one failed chunk falls back alone', async () => {
    const { tts } = await load();
    plan = ['ok', 'sarvam_timeout', 'ok'];
    const line = 'सिर से खून बह रहा है तो साफ कपड़ा घाव पर रखिए। ज़ोर से दबाकर रखिए, कपड़ा मत हटाइए। सिर और गर्दन बिल्कुल स्थिर रखिए।';
    const done = tts.speakLine({ roman: 'x', dev: line, en: 'x' });
    await vi.advanceTimersByTimeAsync(5);
    expect(posted.length).toBe(3); // fetch-ahead: all chunks requested before the first one plays
    await run(done);
    expect(heard).toEqual(['cloud:सिर से खून बह रहा है तो साफ कपड़ा घाव पर रखिए।', 'browser:ज़ोर से दबाकर रखिए, कपड़ा मत हटाइए।', 'cloud:सिर और गर्दन बिल्कुल स्थिर रखिए।']);
  });

  it('pre-warmed lines play from cache without a second request', async () => {
    const { tts } = await load();
    await run(tts.prewarmSpeech([{ text: 'घबराइए मत, मैं आपके साथ हूँ।' }]));
    expect(posted.length).toBe(1);
    await run(tts.speakLine({ roman: 'x', dev: 'घबराइए मत, मैं आपके साथ हूँ।', en: 'x' }));
    expect(posted.length).toBe(1);
    expect(heard).toEqual(['cloud:घबराइए मत, मैं आपके साथ हूँ।']);
  });
});

describe('barge-in on the live voice', () => {
  it('a cut stops the line and empties the queue; a false alarm replays the cut line once', async () => {
    const { tts } = await load();
    const first = tts.speak('पहली लंबी लाइन है।', 'hi-IN');
    void tts.speak('दूसरी लाइन जो कतार में है।', 'hi-IN');
    await vi.advanceTimersByTimeAsync(35); // first clip fetched and playing
    expect(tts.isSpeaking()).toBe(true);
    tts.cutSpeechForBargeIn();
    expect(tts.isSpeaking()).toBe(false);
    await run(first);
    expect(heard).toEqual(['cloud:पहली लंबी लाइन है।']); // the queued line never played
    expect(tts.replayCutLine()).toBe(true); // empty transcript / echo: say it again
    await vi.advanceTimersByTimeAsync(2000);
    expect(heard).toEqual(['cloud:पहली लंबी लाइन है।', 'cloud:पहली लंबी लाइन है।']);
    expect(tts.replayCutLine()).toBe(false); // only once
  });

  it('a real interruption keeps the line cut; a stale cut is never replayed', async () => {
    const { tts } = await load();
    void tts.speak('एक लाइन।', 'hi-IN');
    await vi.advanceTimersByTimeAsync(35);
    tts.cutSpeechForBargeIn();
    tts.clearCutLine();
    expect(tts.replayCutLine()).toBe(false);
    void tts.speak('दूसरी लाइन।', 'hi-IN');
    await vi.advanceTimersByTimeAsync(35);
    tts.cutSpeechForBargeIn();
    expect(tts.replayCutLine(Date.now() + tts.CUT_REPLAY_WINDOW_MS + 1)).toBe(false);
  });
});

describe('presenter mute', () => {
  it('plays nothing while muted (the line is still remembered), and stops what is playing', async () => {
    const { tts, mute } = await load();
    mute.setAudioMuted(true);
    await run(tts.speak('चुप।', 'hi-IN'));
    expect(heard).toEqual([]);
    expect(tts.recentSpokenLines()).toContain('चुप।');
    mute.setAudioMuted(false);
    await run(tts.speak('फिर से।', 'hi-IN'));
    expect(heard).toEqual(['cloud:फिर से।']);
  });
});
