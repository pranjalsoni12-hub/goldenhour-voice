import { SCENE_PHOTO_MAX_CHARS } from '../logic/scenePhotos';
import type { ScenePhotoTag } from '../types';

/**
 * Downscale a photo to a small JPEG data URL so it can travel over
 * BroadcastChannel and fit inside localStorage snapshots.
 */
export function downscaleImage(file: File, maxSide = 640, quality = 0.72): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      URL.revokeObjectURL(url);
      if (!ctx) {
        reject(new Error('Canvas unavailable'));
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read image'));
    };
    img.src = url;
  });
}


/** EMT scene / injury photos: 480 px wide JPEG at 0.65 (~30 KB) for light cross-tab sync. */
export const SCENE_PHOTO_MAX_W = 480;
export const SCENE_PHOTO_QUALITY = 0.65;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read image'));
    img.src = src;
  });
}

/** Draw an image at most `maxW` wide onto a canvas and encode it as JPEG. */
function toJpeg(img: HTMLImageElement, maxW: number, quality: number): string {
  const scale = Math.min(1, maxW / img.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', quality);
}

/**
 * Camera / gallery photo -> 480 px JPEG at 0.65. A very detailed photo that is still too big
 * is re-encoded smaller, so every accepted photo stays light enough to sync between tabs.
 */
export async function compressScenePhoto(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    for (const [w, q] of [
      [SCENE_PHOTO_MAX_W, SCENE_PHOTO_QUALITY],
      [400, 0.5],
      [320, 0.4],
    ] as const) {
      const out = toJpeg(img, w, q);
      if (out.length <= SCENE_PHOTO_MAX_CHARS) return out;
    }
    throw new Error('Photo too large');
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Illustrated stand-in injury photo (demo only; no real patient). */
const INJURY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360" viewBox="0 0 480 360">
  <rect width="480" height="360" fill="#e2e8f0"/>
  <rect x="0" y="250" width="480" height="110" fill="#94a3b8"/>
  <path d="M40 210 C120 170 300 165 450 185 L450 262 C300 250 130 255 40 285 Z" fill="#c68863"/>
  <path d="M40 210 C120 170 300 165 450 185" fill="none" stroke="#a16207" stroke-width="3" opacity="0.4"/>
  <rect x="190" y="182" width="120" height="66" rx="10" fill="#f8fafc" stroke="#cbd5e1" stroke-width="3" transform="rotate(-4 250 215)"/>
  <path d="M205 214 q22 -10 45 0 t45 0" fill="none" stroke="#dc2626" stroke-width="6" opacity="0.55" transform="rotate(-4 250 215)"/>
  <path d="M120 238 l14 -6 M150 244 l12 -8 M345 230 l14 -4" stroke="#b91c1c" stroke-width="4" stroke-linecap="round" opacity="0.6"/>
  <rect x="12" y="12" width="250" height="28" rx="6" fill="#000" opacity="0.5"/>
  <text x="22" y="32" font-family="Arial, sans-serif" font-size="15" fill="#fff">Injury - left forearm (demo)</text>
</svg>`;

/**
 * 1-tap demo photo for laptops and headless runs (no camera): the illustrated scene or
 * injury, rasterised to the same 480 px JPEG as a camera photo. Without a canvas (Node) the
 * SVG itself is used.
 */
export async function makeDemoScenePhoto(tag: ScenePhotoTag): Promise<string> {
  const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(tag === 'scene' ? SCENE_SVG : INJURY_SVG)}`;
  if (typeof document === 'undefined' || typeof Image === 'undefined') return svgUrl;
  try {
    return toJpeg(await loadImage(svgUrl), SCENE_PHOTO_MAX_W, SCENE_PHOTO_QUALITY);
  } catch {
    return svgUrl;
  }
}

/** Illustrated stand-in crash-scene photo for demos (no camera needed). */
export function makeDemoPhoto(): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(SCENE_SVG)}`;
}

const SCENE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360" viewBox="0 0 480 360">
  <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f59e0b"/><stop offset="1" stop-color="#fde68a"/></linearGradient></defs>
  <rect width="480" height="360" fill="url(#sky)"/>
  <circle cx="390" cy="88" r="38" fill="#fff7ed" opacity="0.9"/>
  <rect y="170" width="480" height="190" fill="#a8a29e"/>
  <polygon points="0,360 190,170 290,170 480,360" fill="#57534e"/>
  <line x1="240" y1="176" x2="240" y2="360" stroke="#fafafa" stroke-width="6" stroke-dasharray="26 22"/>
  <g transform="translate(95 250) rotate(-18)">
    <circle cx="0" cy="40" r="30" fill="none" stroke="#111827" stroke-width="9"/>
    <circle cx="120" cy="40" r="30" fill="none" stroke="#111827" stroke-width="9"/>
    <path d="M0 40 L45 0 L95 0 L120 40" fill="none" stroke="#b91c1c" stroke-width="12" stroke-linejoin="round"/>
    <rect x="40" y="-14" width="50" height="16" rx="6" fill="#1f2937"/>
  </g>
  <g transform="translate(292 300)">
    <circle cx="0" cy="0" r="19" fill="#2563eb"/>
    <rect x="14" y="-12" width="92" height="24" rx="12" fill="#334155"/>
    <rect x="102" y="-8" width="50" height="16" rx="8" fill="#1e293b"/>
  </g>
  <path d="M330 318 q30 18 72 10" stroke="#b91c1c" stroke-width="9" fill="none" opacity="0.8"/>
  <rect x="12" y="12" width="238" height="28" rx="6" fill="#000" opacity="0.45"/>
  <text x="22" y="32" font-family="Arial, sans-serif" font-size="15" fill="#fff">Hosur Road - Electronic City</text>
</svg>`;
