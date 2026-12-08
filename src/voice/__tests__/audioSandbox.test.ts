import { afterEach, describe, expect, it, vi } from 'vitest';
import { StoreCore } from '../../state/storeCore';
import { drainSandboxSpeech, withAudioSandbox } from '../audioSandbox';
import { audioReleaseCount, releaseBystanderAudio } from '../audioOwner';
import { metronome } from '../metronome';
import { speechRecognitionSupported } from '../recognition';
import { speak, speakLine } from '../tts';

afterEach(() => vi.unstubAllGlobals());

describe('audio sandbox (evaluation runs)', () => {
  it('records speech instead of playing it, with both voices’ spoken text', async () => {
    await withAudioSandbox(async () => {
      await speak('SpO2 80, dropping.', 'en-IN', undefined, { role: 'emt' });
      await speakLine({ roman: 'x', dev: 'मैंने व्हाट्सऐप पर भेजा है।', en: 'x' }, { dialect: 'bun' });
      const rec = drainSandboxSpeech();
      expect(rec).toHaveLength(2);
      expect(rec[0]).toMatchObject({ role: 'emt', lang: 'en-IN', browser: 'S P O 2 80, dropping.' });
      expect(rec[1]).toMatchObject({ dialect: 'bun', cloud: 'मैंने WhatsApp पर भेजा है।', browser: 'मैंने वॉट्सऐप पर भेजा है।' });
    });
  });

  it('simulates the metronome and the recogniser, and leaves live audio alone', async () => {
    const before = audioReleaseCount();
    await withAudioSandbox(() => {
      expect(speechRecognitionSupported()).toBe(true);
      metronome.start(110);
      expect(metronome.running).toBe(true);
      releaseBystanderAudio();
      expect(metronome.running).toBe(false);
    });
    expect(audioReleaseCount()).toBe(before + 1);
    expect(metronome.running).toBe(false);
  });

  it('an ephemeral store never reads or writes the shared snapshot', () => {
    const storage = { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() };
    vi.stubGlobal('localStorage', storage);
    const store = new StoreCore(() => undefined, 'eval', { ephemeral: true });
    store.dispatch({ type: 'START', caseId: 'GH-EVAL' });
    expect(store.getState().caseId).toBe('GH-EVAL');
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
  });
});
