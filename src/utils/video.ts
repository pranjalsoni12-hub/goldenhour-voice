/**
 * Caller video from the live link: a small JPEG poster frame (synced to every screen and printed
 * in the MLC report) plus the clip's length. The clip itself stays a local blob: URL.
 */
export async function videoPoster(file: File, maxWidth = 480): Promise<{ posterUrl: string | null; durationSec: number; videoUrl: string }> {
  const videoUrl = URL.createObjectURL(file);
  if (typeof document === 'undefined') return { posterUrl: null, durationSec: 0, videoUrl };
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = videoUrl;
  const settle = <T>(p: Promise<T>, ms: number, fallback: T) => Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);
  const loaded = await settle(
    new Promise<boolean>((resolve) => {
      video.onloadeddata = () => resolve(true);
      video.onerror = () => resolve(false);
    }),
    4000,
    false,
  );
  const durationSec = Number.isFinite(video.duration) ? Math.round(video.duration) : 0;
  if (!loaded) return { posterUrl: null, durationSec, videoUrl };
  try {
    if (video.duration > 1) {
      video.currentTime = Math.min(1, video.duration / 2);
      await settle(new Promise<void>((r) => (video.onseeked = () => r())), 1500, undefined);
    }
    const scale = Math.min(1, maxWidth / (video.videoWidth || maxWidth));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round((video.videoWidth || maxWidth) * scale);
    canvas.height = Math.round((video.videoHeight || maxWidth * 0.75) * scale);
    canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
    return { posterUrl: canvas.toDataURL('image/jpeg', 0.7), durationSec, videoUrl };
  } catch {
    return { posterUrl: null, durationSec, videoUrl };
  }
}
