import { afterEach, describe, expect, it, vi } from 'vitest';
import { ignoreReason } from '../../logic/ambient';
import { mirrorDemoFallbacks, NO_FALLBACKS } from '../../demo/fallbackSwitches';
import { PlaybackTracker } from '../playbackGate';
import { SarvamSttAdapter } from '../sttAdapter';
import { StoreCore } from '../../state/storeCore';
import { EmtEngine } from '../../engine/emtEngine';

/**
 * Pass H - the client half of the STT fallback chain: a server-side drop ({ ignored: true }) is
 * "(ignored background speech)", never "silence"; the Demo "Sarvam down" switch rides on the
 * request; classic speech-to-text silence hallucinations are dropped before any reply.
 */
afterEach(() => mirrorDemoFallbacks(NO_FALLBACKS));
const tracker = () => new PlaybackTracker(() => () => undefined, () => false);

describe('SarvamSttAdapter: ignored results and the simulate flag', () => {
  it('{ ignored: true } calls onIgnored - not onSilence, not onResult', async () => {
    const post = vi.fn(async () => ({ text: '', ignored: true, reason: 'language', language: 'mr-IN' }));
    const cb = { onResult: vi.fn(), onSilence: vi.fn(), onIgnored: vi.fn() };
    const a = new SarvamSttAdapter(cb, 'bystander', post, tracker());
    a.start();
    a.pushSegment(new Float32Array(16_000 * 0.4));
    await vi.waitFor(() => expect(cb.onIgnored).toHaveBeenCalledWith('language'));
    expect(cb.onSilence).not.toHaveBeenCalled();
    expect(cb.onResult).not.toHaveBeenCalled();
  });

  it('Demo "Force Sarvam STT/TTS Down" adds simulate: sarvam_down to the request', async () => {
    mirrorDemoFallbacks({ ...NO_FALLBACKS, sarvamDown: true });
    const post = vi.fn(async () => ({ text: 'हाँ', model: 'whisper-large-v3-turbo' }));
    const a = new SarvamSttAdapter({ onResult: vi.fn() }, 'bystander', post, tracker());
    a.start();
    a.pushSegment(new Float32Array(16_000 * 0.4));
    await vi.waitFor(() => expect(post).toHaveBeenCalled());
    expect((post.mock.calls[0] as unknown as [string, { simulate?: string }])[1].simulate).toBe('sarvam_down');
  });

  it('the screen shows the drop as ignored speech', () => {
    const store = new StoreCore(() => undefined);
    store.dispatch({ type: 'START', caseId: 'GH-H-IGN' });
    const emt = new EmtEngine(store);
    const before = store.getState().transcript.length;
    (emt as unknown as { silentIgnore(t: string, w: string): void }).silentIgnore('(language)', 'language');
    expect((emt as unknown as { snap: { ignored: boolean } }).snap).toMatchObject({ ignored: true });
    expect(store.getState().transcript.length).toBe(before);
  });
});

describe('STT silence hallucinations are dropped on every screen', () => {
  it.each(['Thank you.', 'Thanks for watching!', 'Please subscribe', 'Bye.', '[Music]', '(applause)', '...', '?!', 'a', 'the the the', 'धन्यवाद।', 'you'])('%s', (t) => {
    expect(ignoreReason(t)).toBe('hallucination');
  });

  it('meaningful repeats and real short answers are kept', () => {
    for (const t of ['नहीं नहीं नहीं', 'haan haan haan', 'help help help', 'हाँ', 'जी', 'no', 'SpO2 92', 'thank you, the patient is breathing now'])
      expect(ignoreReason(t, { pending: true }), t).not.toBe('hallucination');
  });
});
