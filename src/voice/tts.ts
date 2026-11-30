import type { ScriptLine } from '../types';

/**
 * SpeechSynthesis wrapper that tracks whether the app is currently talking.
 * Speech recognition subscribes to this to avoid hearing its own voice (echo).
 */
export type TtsLang = 'hi-IN' | 'en-IN';
type Listener = (speaking: boolean) => void;

const synth: SpeechSynthesis | null =
  typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null;

let voices: SpeechSynthesisVoice[] = [];
let active = 0;
let generation = 0;
const listeners = new Set<Listener>();

function refreshVoices() {
  if (synth) voices = synth.getVoices();
}
if (synth) {
  refreshVoices();
  synth.addEventListener('voiceschanged', refreshVoices);
}

function setActive(next: number) {
  const was = active > 0;
  active = Math.max(0, next);
  const now = active > 0;
  if (was !== now) listeners.forEach((l) => l(now));
}

export const ttsSupported = () => synth !== null;
export const isSpeaking = () => active > 0;

export function onSpeakingChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function findVoice(lang: string): SpeechSynthesisVoice | undefined {
  const want = lang.toLowerCase();
  return (
    voices.find((v) => v.lang.toLowerCase().replace('_', '-') === want) ??
    voices.find((v) => v.lang.toLowerCase().startsWith(want.slice(0, 2)))
  );
}

export function speak(text: string, lang: TtsLang, rate = 1): Promise<void> {
  if (!synth || !text.trim()) return Promise.resolve();
  return new Promise((resolve) => {
    const gen = generation;
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = lang;
    utter.rate = rate;
    const voice = findVoice(lang);
    if (voice) utter.voice = voice;

    let finished = false;
    setActive(active + 1);
    // Chrome occasionally never fires onend - a generous guard keeps state sane.
    const guard = setTimeout(() => finish(), (text.length * 120) / rate + 3000);
    function finish() {
      if (finished) return;
      finished = true;
      clearTimeout(guard);
      if (gen === generation) setActive(active - 1);
      resolve();
    }
    utter.onend = finish;
    utter.onerror = finish;
    try {
      if (synth.paused) synth.resume();
      synth.speak(utter);
    } catch {
      finish();
    }
  });
}

/**
 * Speak a script line: Devanagari with a hi-IN voice when one exists,
 * otherwise the romanised text with an en-IN voice (still intelligible).
 */
export function speakLine(line: ScriptLine, opts: { rate?: number } = {}): Promise<void> {
  const useHindi = voices.length === 0 || Boolean(findVoice('hi-IN'));
  const rate = opts.rate ?? 0.95;
  return useHindi ? speak(line.dev, 'hi-IN', rate) : speak(line.roman, 'en-IN', rate);
}

export function cancelSpeech(): void {
  if (!synth) return;
  generation += 1;
  synth.cancel();
  setActive(0);
}

/** Resolves once nothing is being spoken (or after maxMs). */
export function whenIdle(maxMs = 15000): Promise<void> {
  if (!isSpeaking()) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, maxMs);
    const unsub = onSpeakingChange((speaking) => {
      if (!speaking) done();
    });
    function done() {
      clearTimeout(timer);
      unsub();
      resolve();
    }
  });
}
