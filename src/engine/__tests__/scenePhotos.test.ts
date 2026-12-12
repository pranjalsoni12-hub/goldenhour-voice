import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isScenePhotoDataUrl, nextDemoTag, SCENE_PHOTO_CAP, SCENE_PHOTO_MAX_CHARS } from '../../logic/scenePhotos';
import { buildHandoverReport } from '../../report/handoverReport';
import { buildMlcPdf } from '../../report/mlcReport';
import type { SharedAction, SharedActionBody } from '../../state/actions';
import { createInitialState, reducer } from '../../state/reducer';
import { StoreCore } from '../../state/storeCore';
import type { ChatMessage, SharedState } from '../../types';
import { makeDemoScenePhoto } from '../../utils/image';
import { EmtEngine } from '../emtEngine';

const JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
let n = 0;
const run = (steps: SharedActionBody[], s: SharedState = createInitialState()) =>
  steps.reduce((acc, a) => reducer(acc, { ...a, id: `p${n++}`, at: 1_000 + n } as SharedAction), s);
const add = (id: string, tag: 'scene' | 'injury' = 'scene', dataUrl = JPEG): SharedActionBody => ({ type: 'ADD_SCENE_PHOTO', photo: { id, tag, dataUrl } });
const live = () => run([{ type: 'START', caseId: 'GH-PHOTO' }]);

describe('scene / injury photos in the shared state', () => {
  it('capped at 4 per case (the earliest kept), idempotent by id, removable, cleared by a new case', () => {
    let s = run([add('a'), add('b', 'injury'), add('c'), add('d', 'injury'), add('e')], live());
    expect(s.scenePhotos.map((p) => p.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(SCENE_PHOTO_CAP).toBe(4);
    s = run([add('a')], s);
    expect(s.scenePhotos).toHaveLength(4);
    s = run([{ type: 'REMOVE_SCENE_PHOTO', photoId: 'b' }], s);
    expect(s.scenePhotos.map((p) => p.id)).toEqual(['a', 'c', 'd']);
    expect(s.transcript.map((t) => t.text)).toEqual(expect.arrayContaining(['[EMT scene photo]', '[EMT injury photo]', '[EMT injury photo removed]']));
    s = run([add('e', 'injury')], s);
    expect(s.scenePhotos.map((p) => p.id)).toEqual(['a', 'c', 'd', 'e']);
    expect(run([{ type: 'START', caseId: 'GH-NEXT' }], s).scenePhotos).toEqual([]);
    expect(run([{ type: 'RESET' }], s).scenePhotos).toEqual([]);
    expect(run([add('x')]).scenePhotos).toEqual([]); // no live case
  });

  it('accepts image data URLs only (JPEG / PNG / WebP / the SVG stand-in), within the size limit', () => {
    for (const ok of [JPEG, 'data:image/png;base64,AAAA', 'data:image/webp;base64,AAAA', 'data:image/svg+xml;charset=utf-8,%3Csvg%3E']) {
      expect(isScenePhotoDataUrl(ok), ok).toBe(true);
      expect(run([add('ok', 'scene', ok)], live()).scenePhotos).toHaveLength(1);
    }
    for (const bad of ['data:text/html,<script>', 'https://example.com/a.jpg', 'data:image/gif;base64,AAAA', `data:image/jpeg;base64,${'A'.repeat(SCENE_PHOTO_MAX_CHARS)}`]) {
      expect(isScenePhotoDataUrl(bad)).toBe(false);
      expect(run([add('bad', 'scene', bad)], live()).scenePhotos).toEqual([]);
    }
    const wrongTag = { type: 'ADD_SCENE_PHOTO', photo: { id: 'w', tag: 'selfie', dataUrl: JPEG } } as unknown as SharedActionBody;
    expect(run([wrongTag], live()).scenePhotos).toEqual([]);
  });

  it('the demo button alternates scene -> injury so both tags are covered', () => {
    expect(nextDemoTag([])).toBe('scene');
    expect(nextDemoTag([{ tag: 'scene' }])).toBe('injury');
    expect(nextDemoTag([{ tag: 'scene' }, { tag: 'injury' }])).toBe('scene');
    expect(nextDemoTag([{ tag: 'injury' }])).toBe('scene');
  });
});

describe('EMT capture -> ER, live across tabs', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Two tabs wired like the BroadcastChannel: every action of one is delivered to the other. */
  function twoTabs() {
    const emtTab = new StoreCore(() => undefined, 'emt-tab', { ephemeral: true });
    const erTab = new StoreCore(() => undefined, 'er-tab', { ephemeral: true });
    type Wire = { onEnvelope(env: { kind: 'ACTION'; from: string; action: SharedAction }): void };
    emtTab.subscribe((action) => (erTab as unknown as Wire).onEnvelope({ kind: 'ACTION', from: 'emt-tab', action }));
    erTab.subscribe((action) => (emtTab as unknown as Wire).onEnvelope({ kind: 'ACTION', from: 'er-tab', action }));
    emtTab.setLocal({ online: true, simulateOffline: false, view: 'emt' });
    erTab.setLocal({ online: true, simulateOffline: false, view: 'er' });
    return { emtTab, erTab, emt: new EmtEngine(emtTab) };
  }

  it('demo taps attach one scene and one injury photo; the ER tab has them at once; a 5th is refused', async () => {
    const { emtTab, erTab, emt } = twoTabs();
    emtTab.dispatch({ type: 'START', caseId: 'GH-SYNC' });
    expect(await emt.addScenePhoto(null)).toBe(true);
    expect(await emt.addScenePhoto(null)).toBe(true);
    expect(erTab.getState().scenePhotos.map((p) => p.tag)).toEqual(['scene', 'injury']);
    expect(await emt.addScenePhoto(null, 'scene')).toBe(true);
    expect(await emt.addScenePhoto(null, 'injury')).toBe(true);
    expect(await emt.addScenePhoto(null)).toBe(false);
    expect(erTab.getState().scenePhotos).toHaveLength(4);
    emt.removeScenePhoto(erTab.getState().scenePhotos[0].id);
    expect(erTab.getState().scenePhotos).toHaveLength(3);
    expect(emtTab.getState().scenePhotos).toEqual(erTab.getState().scenePhotos);
    // Light enough to travel over BroadcastChannel / localStorage.
    expect(JSON.stringify(erTab.getState().scenePhotos).length).toBeLessThan(SCENE_PHOTO_CAP * SCENE_PHOTO_MAX_CHARS);
    expect(buildHandoverReport(erTab.getState()).photos).toBe('Scene & injury photos attached (3)');
  });

  it('without a canvas (Node / headless) the demo photo is the SVG stand-in, still accepted', async () => {
    for (const tag of ['scene', 'injury'] as const) {
      const url = await makeDemoScenePhoto(tag);
      expect(url).toMatch(/^data:image\/svg\+xml/);
      expect(isScenePhotoDataUrl(url)).toBe(true);
    }
  });
});

describe('handover / MLC report', () => {
  it('lists the photos only when the EMT attached any', () => {
    expect(buildHandoverReport(live()).photos).toBeNull();
    expect(buildHandoverReport(run([add('a'), add('b', 'injury')], live())).photos).toBe('Scene & injury photos attached (2)');
  });

  it('the EMT photos always print, even with 4 caller live-link photos in the chat', () => {
    const chat: SharedActionBody[] = [1, 2, 3, 4].map((i) => ({
      type: 'ADD_MESSAGE',
      message: { id: `w${i}`, from: 'bystander', kind: 'photo', imageUrl: JPEG } as Omit<ChatMessage, 'ts'>,
    }));
    const s = run([...chat, add('a'), add('b', 'injury'), add('c'), add('d', 'injury', 'data:image/svg+xml;charset=utf-8,%3Csvg%3E')], live());
    // PDF text strings escape parentheses: "(4)" is written as "\(4\)".
    const out = buildMlcPdf(s, 1_764_400_100_000).output().replace(/\\([()])/g, '$1');
    expect(out).toContain('Scene & injury photos attached (4)');
    expect(out).toContain('EMT scene & injury photos (4)');
    expect(out).toContain('Caller live-link media (4)');
    expect(out.match(/\((?:Scene|Injury) \d[^)]*\) Tj/g)).toHaveLength(4); // all four EMT captions
    expect(out).toContain('image attached'); // the SVG stand-in is listed (placeholder), not dropped
  });
});
