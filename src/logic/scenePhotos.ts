import type { ScenePhoto, ScenePhotoTag } from '../types';

/** EMT scene / injury photos per case: small enough for cross-tab sync and localStorage snapshots. */
export const SCENE_PHOTO_CAP = 4;
/** Longest data URL accepted (~90 KB of image); a 480 px JPEG at 0.65 is usually ~30 KB. */
export const SCENE_PHOTO_MAX_CHARS = 120_000;

/** Image data URLs only (JPEG / PNG / WebP, or the SVG stand-in when no canvas is available). */
export function isScenePhotoDataUrl(url: unknown): url is string {
  return typeof url === 'string' && url.length <= SCENE_PHOTO_MAX_CHARS && /^data:image\/(?:jpeg|png|webp|svg\+xml)[;,]/.test(url);
}

/** Demo button: scene first, then injury, alternating, so both tags are covered. */
export function nextDemoTag(photos: readonly Pick<ScenePhoto, 'tag'>[]): ScenePhotoTag {
  const scene = photos.filter((p) => p.tag === 'scene').length;
  return scene <= photos.length - scene ? 'scene' : 'injury';
}

export const SCENE_TAG_LABEL: Record<ScenePhotoTag, string> = { scene: 'Scene', injury: 'Injury' };

/** Handover / MLC line, or null when there are no EMT photos. */
export const scenePhotosLine = (n: number): string | null => (n > 0 ? `Scene & injury photos attached (${n})` : null);
