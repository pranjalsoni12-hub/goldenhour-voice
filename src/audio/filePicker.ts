/**
 * While the OS file picker is open (choosing a scene photo) the page keeps its mic, and a live
 * test posted a stray bubble from that moment. Speech segments are dropped from the click on a
 * file input until the window has focus again (plus a short settle).
 */
let openSince: number | null = null;
let installed = false;
const SETTLE_MS = 400;

export function filePickerOpen(now = Date.now()): boolean {
  return openSince !== null && now >= openSince;
}

export function installFilePickerGuard(): void {
  if (installed || typeof window === 'undefined' || typeof document === 'undefined') return;
  installed = true;
  document.addEventListener(
    'click',
    (e) => {
      const el = e.target as HTMLInputElement | null;
      if (el && el.tagName === 'INPUT' && el.type === 'file') openSince = Date.now();
    },
    true,
  );
  const close = () => {
    if (openSince === null) return;
    setTimeout(() => (openSince = null), SETTLE_MS);
  };
  window.addEventListener('focus', close);
  document.addEventListener('change', (e) => (e.target as HTMLInputElement | null)?.type === 'file' && close(), true);
}

/** Tests. */
export function setFilePickerOpen(open: boolean): void {
  openSince = open ? Date.now() : null;
}
