import { useState } from 'react';
import { clipLength } from '../../logic/media';
import { useStore } from '../../state/store';
import type { ChatMessage } from '../../types';
import { cn } from '../../utils/misc';
import { formatTime } from '../../utils/time';
import { Card } from '../ui/Card';

const isEmt = (m: ChatMessage) => m.from === 'emt';

/**
 * Media from the caller's SMS live link - photos AND short videos - synced live to the EMT and ER
 * screens (the EMT's own tagged scene / injury photos are in ScenePhotosCard). A video plays where
 * its clip lives (this browser); elsewhere its poster frame is shown.
 */
export function MediaThumbs() {
  const { state } = useStore();
  const [open, setOpen] = useState<ChatMessage | null>(null);
  const media = state.messages.filter((m) => m.kind === 'photo' || (m.kind === 'video' && m.from === 'bystander'));
  const emtCount = media.filter(isEmt).length;
  const videos = media.filter((m) => m.kind === 'video').length;
  const linkPhotos = media.length - emtCount - videos;

  return (
    <Card
      title="Media"
      right={
        <span className="text-xs text-slate-400" data-testid="media-counts">
          Caller link {linkPhotos} photo{linkPhotos === 1 ? '' : 's'} · {videos} video{videos === 1 ? '' : 's'} · Ambulance {emtCount}
        </span>
      }
    >
      {media.length === 0 ? (
        <p className="text-sm text-slate-400">No photos or videos yet.</p>
      ) : (
        <div className="grid grid-cols-3 gap-2" data-testid="media-thumbs">
          {media.map((p) => {
            const src = p.kind === 'video' ? p.posterUrl : p.imageUrl;
            return (
              <button
                key={p.id}
                type="button"
                data-kind={p.kind}
                onClick={() => setOpen(p)}
                className="group relative aspect-[4/3] overflow-hidden rounded-lg bg-slate-200 ring-1 ring-slate-200"
              >
                {src ? (
                  <img src={src} alt={p.kind === 'video' ? 'Caller video' : isEmt(p) ? 'Ambulance photo' : 'Scene'} className={cn('h-full w-full object-cover', p.blurry && 'blur-[3px]')} />
                ) : (
                  <span className="text-[10px] text-slate-500">image not cached</span>
                )}
                {isEmt(p) && <span className="absolute left-1 top-1 rounded bg-sky-600 px-1 text-[9px] font-bold uppercase text-white">EMT photo</span>}
                {p.kind === 'video' && (
                  <span className="absolute inset-0 grid place-items-center">
                    <span className="grid h-8 w-8 place-items-center rounded-full bg-black/55 text-white">▶</span>
                  </span>
                )}
                <span className="absolute bottom-0 left-0 right-0 bg-black/50 px-1 text-[10px] text-white">
                  {formatTime(p.ts)}
                  {p.kind === 'video' && ` · video ${clipLength(p.durationSec)}`}
                  {p.demo && ' · demo'}
                  {p.blurry && ' · blurry'}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {open && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-6" onClick={() => setOpen(null)}>
          <figure className="max-w-3xl" onClick={(e) => e.stopPropagation()}>
            {open.kind === 'video' ? (
              open.videoUrl ? (
                <video src={open.videoUrl} poster={open.posterUrl} controls autoPlay muted className="max-h-[75vh] rounded-xl" />
              ) : (
                open.posterUrl && <img src={open.posterUrl} alt="Caller video" className="max-h-[75vh] rounded-xl" />
              )
            ) : (
              open.imageUrl && <img src={open.imageUrl} alt="Scene" className={cn('max-h-[75vh] rounded-xl', open.blurry && 'blur-[6px]')} />
            )}
            <figcaption className="mt-2 flex justify-between text-sm text-white">
              <span>
                {isEmt(open) ? 'EMT photo' : open.kind === 'video' ? `Caller video ${clipLength(open.durationSec)}` : 'Caller photo (live link)'} · {formatTime(open.ts, true)}
                {open.demo && ' · demo sample'}
                {open.blurry && ' · marked blurry (Photo saaf nahi)'}
              </span>
              <button type="button" onClick={() => setOpen(null)} className="font-semibold underline">
                Close
              </button>
            </figcaption>
          </figure>
        </div>
      )}
    </Card>
  );
}
