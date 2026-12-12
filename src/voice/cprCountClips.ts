import { audioSandboxed } from './audioSandbox';
import { metronome } from './metronome';
import { fetchCloudAudio } from './tts';

/**
 * The CPR count in the agent's own (Sarvam) voice: "एक … दस" (or "One … Ten" in English mode),
 * fetched once in the background after the opening line, decoded, trimmed and then played by the
 * metronome exactly on its 110 BPM beat (545 ms). The browser voice count stays the fallback
 * whenever the clips are not ready or the cloud voice is down.
 *
 * Each clip is tightened so the beat never drifts or overlaps through laptop speakers:
 * leading silence is cut, the clip is capped at CLIP_MAX_S and faded out over FADE_S.
 */
export type CountLang = 'hi' | 'en';

export const COUNT_WORDS: Record<CountLang, readonly string[]> = {
  hi: ['एक।', 'दो।', 'तीन।', 'चार।', 'पाँच।', 'छह।', 'सात।', 'आठ।', 'नौ।', 'दस।'],
  en: ['One.', 'Two.', 'Three.', 'Four.', 'Five.', 'Six.', 'Seven.', 'Eight.', 'Nine.', 'Ten.'],
};
/** Under one beat (545 ms at 110 BPM): a number never runs into the next one. */
export const CLIP_MAX_S = 0.48;
export const FADE_S = 0.04;
/** A sample this loud (relative to the clip's peak) is where the spoken word starts. */
export const ONSET_RATIO = 0.06;

const ready: Partial<Record<CountLang, AudioBuffer[]>> = {};
const loading: Partial<Record<CountLang, Promise<boolean>>> = {};

/**
 * Trim + cap + fade one decoded clip (pure on the sample data, so it is unit-tested). Returns the
 * start offset and the number of samples kept, and applies the fade in place on `out`.
 */
export function tightenSamples(data: Float32Array, sampleRate: number): Float32Array {
  let peak = 0;
  for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
  if (peak === 0) return new Float32Array(0);
  const threshold = peak * ONSET_RATIO;
  let start = 0;
  while (start < data.length && Math.abs(data[start]) < threshold) start++;
  start = Math.max(0, start - Math.round(sampleRate * 0.005)); // keep the consonant's attack
  const length = Math.min(data.length - start, Math.round(sampleRate * CLIP_MAX_S));
  const out = data.slice(start, start + length);
  const fade = Math.min(length, Math.round(sampleRate * FADE_S));
  for (let i = 0; i < fade; i++) out[length - fade + i] *= 1 - (i + 1) / fade;
  return out;
}

function tighten(ctx: BaseAudioContext, buf: AudioBuffer): AudioBuffer {
  const mono = tightenSamples(buf.getChannelData(0), buf.sampleRate);
  const out = ctx.createBuffer(1, Math.max(1, mono.length), buf.sampleRate);
  out.copyToChannel(mono.length ? mono : new Float32Array(1), 0);
  return out;
}

/** Pause between the sequential count-clip requests. */
export const COUNT_FETCH_GAP_MS = 150;

/** Fetch + decode the ten count clips for `lang` once per session (background, never throws). */
export function prepareCprCount(lang: CountLang, dialect: 'hi' | 'bun' = 'hi'): Promise<boolean> {
  if (audioSandboxed() || typeof window === 'undefined') return Promise.resolve(false);
  if (ready[lang]) return Promise.resolve(true);
  const already = loading[lang];
  if (already) return already;
  const job = (async () => {
    const ctx = metronome.audioContext();
    if (!ctx) return false;
    const buffers: AudioBuffer[] = [];
    for (const [i, word] of COUNT_WORDS[lang].entries()) {
      // One clip at a time with a short gap: a burst of ten requests tripped Sarvam's 429.
      if (i > 0) await new Promise((r) => setTimeout(r, COUNT_FETCH_GAP_MS));
      const bytes = await fetchCloudAudio(word, lang === 'en' ? 'en-IN' : 'hi-IN', { role: 'bystander', dialect });
      if (!bytes) return false;
      try {
        buffers.push(tighten(ctx, await ctx.decodeAudioData(bytes)));
      } catch {
        return false;
      }
    }
    ready[lang] = buffers;
    metronome.setCountVoice(lang, buffers);
    return true;
  })().finally(() => {
    delete loading[lang];
  });
  loading[lang] = job;
  return job;
}

/** Clips for `lang` are decoded and the metronome can voice the count. */
export const cprCountReady = (lang: CountLang): boolean => Boolean(ready[lang]);

/** Tests only. */
export function resetCprCount(): void {
  delete ready.hi;
  delete ready.en;
}
