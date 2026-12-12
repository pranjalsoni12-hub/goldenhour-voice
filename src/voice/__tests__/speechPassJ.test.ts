import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { echoesLine } from '../echoGuard';
import { CLIP_MAX_S, COUNT_WORDS, tightenSamples } from '../cprCountClips';
import { handleStt, sarvamLanguageCode, SARVAM_STT_URL } from '../../../api/stt';

/**
 * Pass J - speech in and out, from the 8:16 PM live recording:
 *  - "लेकिन कहाँ आ रही है?" (and "आपको मेरी आवाज़ आ रही है?") were dropped as echoes of the bot's
 *    "…आ रही है" line: a question word the line never had means the caller is asking;
 *  - the bystander's cloud STT is pinned to the call language (hi-IN / en-IN), never auto-detect;
 *  - line 1 waited for nothing and came out of the robotic browser voice: it now waits for a probe
 *    still on its way (cold start) and plays on the cloud voice;
 *  - the CPR count clips are trimmed / capped under one 110 BPM beat.
 */
describe('echo guard: the caller asking about our own words is not an echo', () => {
  const pause = 'ठीक है, गिनती रोक दी है। अगर पास कोई है तो बारी बदलें — एम्बुलेंस 4 मिनट में आ रही है।';
  it('"लेकिन कहाँ आ रही है?" after "…4 मिनट में आ रही है" is the caller', () => {
    expect(echoesLine('लेकिन कहाँ आ रही है?', pause)).toBe(false);
  });
  it('"आपको मेरी आवाज़ आ रही है?" is a hearing check, not an echo', () => {
    expect(echoesLine('आपको मेरी आवाज़ आ रही है?', pause)).toBe(false);
  });
  it('a real echo of the line is still caught', () => {
    expect(echoesLine('एम्बुलेंस 4 मिनट में आ रही है', pause)).toBe(true);
    expect(echoesLine('बारी बदलें एम्बुलेंस 4 मिनट में आ रही', pause)).toBe(true);
  });
  it('a question word the line itself had stays an echo', () => {
    const q = 'क्या एम्बुलेंस कहाँ तक पहुँची है, कहाँ हैं आप?';
    expect(echoesLine('कहाँ तक पहुँची है कहाँ हैं आप', q)).toBe(true);
  });
});

describe('bystander STT language pin', () => {
  it('bystander: hi-IN (en-IN in English mode); other roles auto-detect', () => {
    expect(sarvamLanguageCode('bystander', 'hi')).toBe('hi-IN');
    expect(sarvamLanguageCode('bystander', 'en')).toBe('en-IN');
    expect(sarvamLanguageCode('emt', 'en')).toBe('unknown');
    expect(sarvamLanguageCode('hub', 'en')).toBe('unknown');
  });

  it('the Sarvam request carries the pinned language_code', async () => {
    const ok = () => new Response(JSON.stringify({ transcript: 'लेकिन कहाँ आ रही है', language_code: 'hi-IN' }), { status: 200, headers: { 'content-type': 'application/json' } });
    const f = vi.fn().mockImplementation(async () => ok());
    const wav = btoa('RIFF....WAVEfmt ');
    await handleStt({ audio: wav, role: 'bystander' }, { SARVAM_API_KEY: 'sk-test' }, f);
    await handleStt({ audio: wav, role: 'bystander', lang: 'en-IN' }, { SARVAM_API_KEY: 'sk-test' }, f);
    await handleStt({ audio: wav, role: 'er' }, { SARVAM_API_KEY: 'sk-test' }, f);
    const codes = f.mock.calls.map((c) => {
      const [url, init] = c as unknown as [string, RequestInit];
      expect(url).toBe(SARVAM_STT_URL);
      return (init.body as FormData).get('language_code');
    });
    expect(codes).toEqual(['hi-IN', 'en-IN', 'unknown']);
  });
});

describe('Sarvam CPR count clips fit inside one 110 BPM beat', () => {
  const rate = 22050;
  it('leading silence is cut, the clip is capped under a beat and faded out', () => {
    const data = new Float32Array(rate); // 1 s: 0.3 s silence, then a 0.7 s "word"
    for (let i = Math.round(rate * 0.3); i < rate; i++) data[i] = Math.sin(i / 3) * 0.8;
    const out = tightenSamples(data, rate);
    expect(out.length).toBeLessThanOrEqual(Math.round(rate * CLIP_MAX_S));
    expect(out.length / rate).toBeLessThan(60 / 110); // shorter than one beat: never overlaps
    const firstLoud = out.findIndex((x) => Math.abs(x) > 0.05);
    expect(firstLoud / rate).toBeLessThan(0.01); // the word starts on the beat
    expect(Math.abs(out[out.length - 1])).toBeLessThan(0.01); // faded out, no click
  });
  it('a silent clip becomes empty; the count is 1-10 in Hindi and in English', () => {
    expect(tightenSamples(new Float32Array(100), rate).length).toBe(0);
    expect(COUNT_WORDS.hi).toHaveLength(10);
    expect(COUNT_WORDS.en[0]).toBe('One.');
    expect(COUNT_WORDS.hi[3]).toBe('चार।');
  });
});

// ---------------------------------------------------------------- line 1 on the cloud voice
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
  volume = 1;
  onplaying: (() => void) | null = null;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public src: string) {}
  pause() {}
  play() {
    if (this.src.startsWith('blob:')) heard.push('cloud');
    setTimeout(() => this.onplaying?.(), 1);
    setTimeout(() => this.onended?.(), 20);
    return Promise.resolve();
  }
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function loadTts(probeDelayMs: number, probeTimesOut = false) {
  vi.resetModules();
  heard.length = 0;
  let blob = 0;
  vi.stubGlobal('window', { speechSynthesis: fakeSynth });
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('URL', { createObjectURL: () => `blob:${++blob}`, revokeObjectURL: () => undefined });
  let probes = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit & { signal?: AbortSignal }) => {
      if (init?.method !== 'POST') {
        probes += 1;
        if (probeTimesOut && probes === 1) {
          await new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('abort'))));
        }
        await new Promise((r) => setTimeout(r, probeDelayMs));
        return json({ enabled: true });
      }
      await new Promise((r) => setTimeout(r, 30));
      return json({ audio: btoa('x'), mimeType: 'audio/wav', provider: 'sarvam', model: 'bulbul:v4-flash' });
    }),
  );
  const tts = await import('../tts');
  return { tts, probes: () => probes };
}

describe('line 1 on the cloud voice after a cold start', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a line spoken while the probe is still on its way waits for it - no browser voice', async () => {
    const { tts } = await loadTts(2000); // a cold /api/tts takes 2 s to answer the probe
    void tts.initCloudTts();
    expect(tts.cloudTtsStatus()).toBe('unknown');
    const p = tts.speak('आप 108 इमरजेंसी से जुड़े हैं।', 'hi-IN');
    await vi.advanceTimersByTimeAsync(3000);
    await p;
    expect(heard).toEqual(['cloud']);
    expect(heard.some((h) => h.startsWith('browser'))).toBe(false);
  });

  it('a probe that times out once is retried instead of latching the cloud voice off', async () => {
    const { tts, probes } = await loadTts(100, true);
    const ready = tts.initCloudTts();
    await vi.advanceTimersByTimeAsync(tts.PROBE_TIMEOUT_MS + 500);
    await ready;
    expect(probes()).toBe(2);
    expect(tts.cloudTtsStatus()).toBe('on');
  });

  it('prepareCloudVoice pre-generates the opening line while the probe settles', async () => {
    const { tts } = await loadTts(500);
    tts.prepareCloudVoice([{ text: 'आप 108 इमरजेंसी से जुड़े हैं।' }]);
    await vi.advanceTimersByTimeAsync(1000);
    const posts = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST');
    expect(posts.length).toBe(1);
  });
});
