import { useRef, useState } from 'react';
import { useEngines } from '../../hooks/useEngines';
import { useStore } from '../../state/store';
import type { ChatMessage } from '../../types';
import { cn } from '../../utils/misc';
import { formatTime } from '../../utils/time';
import { Card } from '../ui/Card';

const isEmt = (m: ChatMessage) => m.from === 'emt';

/**
 * Scene media: WhatsApp photos from the bystander + ambulance photos from the EMT.
 * `allowUpload` (EMT dashboard only) adds "+ Add Ambulance Photo" - same compression
 * pipeline as WhatsApp, synced live to the ER Trauma Bay and the MLC PDF.
 */
export function MediaThumbs({ allowUpload = false }: { allowUpload?: boolean }) {
  const { state } = useStore();
  const { emt } = useEngines();
  const [open, setOpen] = useState<ChatMessage | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const photos = state.messages.filter((m) => m.kind === 'photo');
  const emtCount = photos.filter(isEmt).length;

  return (
    <Card
      title="Media"
      right={
        <span className="text-xs text-slate-400">
          WhatsApp {photos.length - emtCount} · Ambulance {emtCount}
        </span>
      }
    >
      {allowUpload && (
        <div className="mb-3">
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              e.target.value = '';
              if (file) void emt.addPhoto(file);
            }}
          />
          <button
            type="button"
            disabled={!state.started}
            onClick={() => fileRef.current?.click()}
            className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-slate-700 disabled:opacity-40"
          >
            + Add Ambulance Photo
          </button>
        </div>
      )}

      {photos.length === 0 ? (
        <p className="text-sm text-slate-400">No photos yet.</p>
      ) : (
        <div className="grid grid-cols-3 gap-2">
          {photos.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setOpen(p)}
              className="group relative aspect-[4/3] overflow-hidden rounded-lg bg-slate-200 ring-1 ring-slate-200"
            >
              {p.imageUrl ? (
                <img src={p.imageUrl} alt={isEmt(p) ? 'Ambulance photo' : 'Scene'} className={cn('h-full w-full object-cover', p.blurry && 'blur-[3px]')} />
              ) : (
                <span className="text-[10px] text-slate-500">image not cached</span>
              )}
              {isEmt(p) && (
                <span className="absolute left-1 top-1 rounded bg-sky-600 px-1 text-[9px] font-bold uppercase text-white">EMT photo</span>
              )}
              <span className="absolute bottom-0 left-0 right-0 bg-black/50 px-1 text-[10px] text-white">
                {formatTime(p.ts)} {p.blurry && '· blurry'}
              </span>
            </button>
          ))}
        </div>
      )}

      {open && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-6" onClick={() => setOpen(null)}>
          <figure className="max-w-3xl" onClick={(e) => e.stopPropagation()}>
            {open.imageUrl && (
              <img src={open.imageUrl} alt="Scene" className={cn('max-h-[75vh] rounded-xl', open.blurry && 'blur-[6px]')} />
            )}
            <figcaption className="mt-2 flex justify-between text-sm text-white">
              <span>
                {isEmt(open) ? 'EMT photo' : 'WhatsApp photo'} · {formatTime(open.ts, true)}{' '}
                {open.blurry && '· marked blurry (Photo saaf nahi)'}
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
