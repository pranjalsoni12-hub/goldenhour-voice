import { useRef, useState } from 'react';
import { useEngines } from '../../hooks/useEngines';
import { nextDemoTag, SCENE_PHOTO_CAP, SCENE_TAG_LABEL } from '../../logic/scenePhotos';
import { useStore } from '../../state/store';
import type { ScenePhotoTag } from '../../types';
import { cn } from '../../utils/misc';
import { formatTime } from '../../utils/time';
import { Card } from '../ui/Card';
import { VoiceIndicatorList } from '../VoiceIndicators';

const TAG_CHIP: Record<ScenePhotoTag, string> = {
  scene: 'bg-sky-600 text-white',
  injury: 'bg-rose-600 text-white',
};

/**
 * EMT scene / injury photos for the ER. On the EMT screen: camera capture (Scene / Injury),
 * a 1-tap demo photo and remove; on the ER screen: read-only, live, with a preview.
 */
export function ScenePhotosCard({ mode }: { mode: 'emt' | 'er' }) {
  const { state } = useStore();
  const { emt } = useEngines();
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const captureTag = useRef<ScenePhotoTag>('scene');
  const photos = state.scenePhotos;
  const waPhotos = state.messages.filter((m) => m.kind === 'photo').length;
  const casePhotos = photos.length + waPhotos;
  const indicators = state.voiceIndicators ?? [];
  const full = photos.length >= SCENE_PHOTO_CAP;
  const open = photos.find((p) => p.id === openId) ?? null;
  const demoTag = nextDemoTag(photos);
  const canAdd = state.started && !full && !busy;

  const add = async (file: File | null, tag?: ScenePhotoTag) => {
    setBusy(true);
    setError(null);
    const ok = await emt.addScenePhoto(file, tag);
    setBusy(false);
    if (!ok && file) setError('Could not attach that photo. Try again or use another image.');
  };
  const capture = (tag: ScenePhotoTag) => {
    captureTag.current = tag;
    fileRef.current?.click();
  };

  return (
    <Card
      title="Scene & injury photos"
      right={
        <span className="text-xs text-slate-400" data-testid="scene-photo-count">
          {mode === 'er' && photos.length > 0 && <span className="mr-1.5 font-bold text-emerald-600">● LIVE</span>}
          {photos.length}/{SCENE_PHOTO_CAP}
        </span>
      }
    >
      <div data-testid="scene-photos" data-count={photos.length}>
        {mode === 'emt' && (
          <div className="mb-3 space-y-2">
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                e.target.value = '';
                if (file) void add(file, captureTag.current);
              }}
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!canAdd}
                onClick={() => capture('scene')}
                className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-slate-700 disabled:opacity-40"
              >
                📷 Scene photo
              </button>
              <button
                type="button"
                disabled={!canAdd}
                onClick={() => capture('injury')}
                className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-slate-700 disabled:opacity-40"
              >
                📷 Injury photo
              </button>
              <button
                type="button"
                data-testid="attach-demo-photo"
                data-next-tag={demoTag}
                disabled={!canAdd}
                onClick={() => void add(null)}
                className="rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 shadow-sm ring-1 ring-slate-300 hover:bg-slate-50 disabled:opacity-40"
              >
                Attach Demo {SCENE_TAG_LABEL[demoTag]} Photo
              </button>
            </div>
            <p className="text-[11px] text-slate-500">
              {full ? `${SCENE_PHOTO_CAP}/${SCENE_PHOTO_CAP} attached. Remove one to add another.` : 'Compressed to 480 px and sent to the ER straight away.'}
            </p>
            {error && <p className="text-[11px] font-semibold text-red-600">{error}</p>}
          </div>
        )}

        {mode === 'emt' && casePhotos === 0 ? (
          // Basic phone / no photos: what the caller SAID is the picture the crew gets.
          <div data-testid="voice-indicators-emt" className="rounded-xl bg-slate-50 p-2.5 ring-1 ring-slate-200">
            <p className="mb-1.5 text-[12px] font-bold uppercase tracking-wide text-slate-600">
              {state.whatsappAvailable === false ? 'Basic Phone / No Photos' : 'No Photos Yet'} — Voice-Reported Trauma Indicators
            </p>
            {indicators.length ? (
              <VoiceIndicatorList list={indicators} variant="rows" />
            ) : (
              <p className="text-sm text-slate-400">No photos yet · no trauma cues reported on the call yet.</p>
            )}
          </div>
        ) : photos.length === 0 ? (
          <p className="text-sm text-slate-400">
            {mode === 'er' ? 'No photos from the ambulance crew yet.' : 'No crew photos yet.'}
            {waPhotos > 0 && <span data-testid="wa-photo-count"> · {waPhotos} bystander WhatsApp photo{waPhotos > 1 ? 's' : ''} in Media.</span>}
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {photos.map((p) => (
              <div key={p.id} className="relative" data-testid="scene-photo" data-tag={p.tag}>
                <button
                  type="button"
                  onClick={() => setOpenId(p.id)}
                  className="block aspect-[4/3] w-full overflow-hidden rounded-lg bg-slate-200 ring-1 ring-slate-200"
                  title={`Open ${SCENE_TAG_LABEL[p.tag].toLowerCase()} photo`}
                >
                  <img src={p.dataUrl} alt={`${SCENE_TAG_LABEL[p.tag]} photo`} className="h-full w-full object-cover" />
                </button>
                <span className={cn('pointer-events-none absolute left-1 top-1 rounded px-1.5 text-[10px] font-bold uppercase', TAG_CHIP[p.tag])}>
                  {SCENE_TAG_LABEL[p.tag]}
                </span>
                <span className="pointer-events-none absolute bottom-0 left-0 right-0 rounded-b-lg bg-black/50 px-1 text-[10px] text-white">
                  {formatTime(p.capturedAt)}
                </span>
                {mode === 'emt' && (
                  <button
                    type="button"
                    onClick={() => emt.removeScenePhoto(p.id)}
                    aria-label={`Remove ${SCENE_TAG_LABEL[p.tag].toLowerCase()} photo`}
                    className="absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-full bg-black/60 text-[11px] font-bold text-white hover:bg-black/80"
                  >
                    ✕
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {mode === 'emt' && casePhotos > 0 && indicators.length > 0 && (
          <div className="mt-2">
            <p className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-500">Voice-reported (from 108 call)</p>
            <VoiceIndicatorList list={indicators} variant="pills" testId="voice-indicators-emt-pills" />
          </div>
        )}
      </div>

      {open && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/75 p-4" onClick={() => setOpenId(null)} data-testid="scene-photo-preview">
          <figure className="max-w-3xl" onClick={(e) => e.stopPropagation()}>
            <img src={open.dataUrl} alt={`${SCENE_TAG_LABEL[open.tag]} photo`} className="max-h-[75vh] max-w-full rounded-xl" />
            <figcaption className="mt-2 flex justify-between gap-4 text-sm text-white">
              <span>
                <span className={cn('mr-2 rounded px-1.5 text-[11px] font-bold uppercase', TAG_CHIP[open.tag])}>{SCENE_TAG_LABEL[open.tag]}</span>
                EMT photo · {formatTime(open.capturedAt, true)}
              </span>
              <button type="button" onClick={() => setOpenId(null)} className="font-semibold underline">
                Close
              </button>
            </figcaption>
          </figure>
        </div>
      )}
    </Card>
  );
}
