import { afterEach, describe, expect, it, vi } from 'vitest';
import { GUIDE_CARDS } from '../../logic/guides';
import { normalizeForSpeech, WHATSAPP_SPOKEN } from '../tts';

describe('normalizeForSpeech: "WhatsApp" is never read as "bhaatsapp"', () => {
  const variants = ['व्हाट्सऐप', 'व्हाट्सएप', 'व्हॉट्सऐप', 'वाट्सऐप', 'व्हाट्सअप', 'व्हाट्सैप'];

  it('sends "WhatsApp" to the cloud voice and "वॉट्सऐप" to the browser Hindi voice', () => {
    for (const w of variants) {
      const line = `मैंने ${w} पर तरीका भेज दिया है।`;
      expect(normalizeForSpeech(line, 'hi-IN', 'cloud')).toBe('मैंने WhatsApp पर तरीका भेज दिया है।');
      expect(normalizeForSpeech(line, 'hi-IN', 'browser')).toBe('मैंने वॉट्सऐप पर तरीका भेज दिया है।');
      expect(normalizeForSpeech(line, 'hi-IN')).toBe('मैंने वॉट्सऐप पर तरीका भेज दिया है।'); // default = browser
      expect(normalizeForSpeech(line, 'en-IN')).toContain('WhatsApp');
    }
    expect(WHATSAPP_SPOKEN).toEqual({ cloud: 'WhatsApp', browser: 'वॉट्सऐप' });
  });

  it('a number range inside Devanagari reads "से", never a Roman "se" the Hindi voice misreads', () => {
    expect(normalizeForSpeech('छाती को 100-120 बार दबाइए।', 'hi-IN')).toBe('छाती को 100 से 120 बार दबाइए।');
    expect(normalizeForSpeech('CPR 100-120 per minute', 'hi-IN')).toBe('C P R 100 se 120 per minute');
  });

  it('no guide announcement (Hindi + Bundeli) mentions WhatsApp at all - the guides are on the SMS live link', () => {
    for (const card of Object.values(GUIDE_CARDS)) {
      for (const text of [card.announce.dev, card.announce.bun ?? '']) {
        if (!text) continue;
        for (const target of ['cloud', 'browser'] as const) {
          const spoken = normalizeForSpeech(text, 'hi-IN', target);
          expect(spoken).not.toMatch(/व्हाट्स|वाट्सऐप/);
        }
      }
    }
    for (const card of Object.values(GUIDE_CARDS)) expect(`${card.announce.dev} ${card.announce.bun ?? ''} ${card.announce.en}`).not.toMatch(/व्हाट्स|WhatsApp/i);
    expect(GUIDE_CARDS.cpr.announce.dev).toContain('लिंक पर');
  });
});

// ---------------------------------------------------------------------------------------------
// One audio stream at a time: drive the real tts module against fake browser audio.

type Fake = { speaking: number; max: number; log: string[] };

function installFakeAudio(): Fake {
  const fake: Fake = { speaking: 0, max: 0, log: [] };
  const begin = (what: string) => {
    fake.speaking += 1;
    fake.max = Math.max(fake.max, fake.speaking);
    fake.log.push(`start ${what}`);
  };
  const end = (what: string) => {
    fake.speaking -= 1;
    fake.log.push(`end ${what}`);
  };

  class Utterance {
    rate = 1;
    lang = '';
    voice: unknown = null;
    onstart: (() => void) | null = null;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(public text: string) {}
  }
  const synth = {
    speaking: false,
    paused: false,
    getVoices: () => [{ name: 'Google हिन्दी', lang: 'hi-IN' }],
    addEventListener: () => undefined,
    resume: () => undefined,
    cancel: vi.fn(),
    speak(u: Utterance) {
      setTimeout(() => {
        synth.speaking = true;
        begin(`browser:${u.text}`);
        u.onstart?.();
        setTimeout(() => {
          synth.speaking = false;
          end(`browser:${u.text}`);
          u.onend?.();
        }, 40);
      }, 1);
    },
  };
  class FakeAudio {
    onplaying: (() => void) | null = null;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    currentTime = 0;
    constructor(public src: string) {}
    play() {
      setTimeout(() => {
        begin('cloud');
        this.onplaying?.();
        setTimeout(() => {
          end('cloud');
          this.onended?.();
        }, 40);
      }, 1);
      return Promise.resolve();
    }
    pause() {}
  }

  vi.stubGlobal('window', { speechSynthesis: synth });
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = { 'content-type': 'application/json' };
      if (!init || init.method !== 'POST') return new Response(JSON.stringify({ enabled: true }), { status: 200, headers });
      return new Response(JSON.stringify({ audio: btoa('RIFFfake'), mimeType: 'audio/wav', provider: 'sarvam' }), { status: 200, headers });
    }),
  );
  return fake;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('tts: strictly one audio stream at a time', () => {
  it('cloud clips, browser lines and the CPR count never overlap, and play in order', async () => {
    const fake = installFakeAudio();
    vi.resetModules();
    const tts = await import('../tts');
    await tts.initCloudTts();
    expect(tts.cloudTtsStatus()).toBe('on');

    const seen: Array<string | null> = [];
    tts.onEngineChange(() => seen.push(tts.playingEngine()));

    const jobs = [
      tts.speak('पहली लाइन', 'hi-IN'), // cloud
      tts.speak('एक दो तीन', 'hi-IN', 1.2, { cloud: false }), // browser (CPR count)
      tts.speakLine({ roman: 'teesri', dev: 'तीसरी लाइन', en: 'third' }), // cloud
      tts.speak('चौथी', 'hi-IN', 1, { cloud: false }),
    ];
    await Promise.all(jobs);

    expect(fake.max).toBe(1);
    expect(fake.log).toEqual([
      'start cloud',
      'end cloud',
      'start browser:एक दो तीन',
      'end browser:एक दो तीन',
      'start cloud',
      'end cloud',
      'start browser:चौथी',
      'end browser:चौथी',
    ]);
    expect(seen).toEqual(['Sarvam', 'Browser TTS', 'Sarvam', 'Browser TTS']);
    expect(tts.speechEngine()).toBe('Browser TTS');
    expect(tts.isSpeaking()).toBe(false);
  });

  it('cancelSpeech drops everything still queued', async () => {
    const fake = installFakeAudio();
    vi.resetModules();
    const tts = await import('../tts');
    await tts.initCloudTts();
    const a = tts.speak('एक', 'hi-IN', 1, { cloud: false });
    const b = tts.speak('दो', 'hi-IN', 1, { cloud: false });
    tts.cancelSpeech();
    await Promise.all([a, b]);
    expect(fake.log.filter((l) => l.startsWith('start'))).toEqual([]);
  });
});
