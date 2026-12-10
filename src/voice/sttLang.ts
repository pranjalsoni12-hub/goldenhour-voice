/**
 * Browser-recogniser language per screen - the compact "हिं / En" toggle shown only when the
 * cloud recogniser (Sarvam, which auto-detects Hindi / English / Hinglish) is not in use.
 * Remembered per browser (localStorage, best effort); defaults: Bystander हिं, others En.
 */
export type SttScreen = 'bystander' | 'emt' | 'er' | 'hub';
export type BrowserLang = 'hi-IN' | 'en-IN';

const KEY = 'goldenhour.sttLang.v1';
const DEFAULTS: Record<SttScreen, BrowserLang> = { bystander: 'hi-IN', emt: 'en-IN', er: 'en-IN', hub: 'en-IN' };
const listeners = new Set<(screen: SttScreen) => void>();

function load(): Partial<Record<SttScreen, BrowserLang>> {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const out: Partial<Record<SttScreen, BrowserLang>> = {};
    for (const k of Object.keys(DEFAULTS) as SttScreen[]) if (parsed[k] === 'hi-IN' || parsed[k] === 'en-IN') out[k] = parsed[k] as BrowserLang;
    return out;
  } catch {
    return {};
  }
}

let chosen = load();

export const browserSttLang = (screen: SttScreen): BrowserLang => chosen[screen] ?? DEFAULTS[screen];

export function setBrowserSttLang(screen: SttScreen, lang: BrowserLang): void {
  if (browserSttLang(screen) === lang) return;
  chosen = { ...chosen, [screen]: lang };
  try {
    localStorage.setItem(KEY, JSON.stringify(chosen));
  } catch {
    // private window / blocked storage: the choice lasts for this page only
  }
  listeners.forEach((l) => l(screen));
}

export function onBrowserSttLangChange(listener: (screen: SttScreen) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
