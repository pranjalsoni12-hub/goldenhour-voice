import type { ChatMessage, SharedState } from '../types';
import { formatTime } from '../utils/time';

/**
 * One set of selectors for the call's records, used by every screen and report (Bystander → EMT →
 * ER → Doctor's Hub → MLC / handover / referral), so they can never disagree.
 */
export type MediaKind = 'location' | 'photo' | 'video';

export interface ReceivedMedia {
  location: boolean;
  photo: boolean;
  video: boolean;
}

/** The scene location is locked (spoken landmark or the live-link pin): the unit was dispatched. */
export const locationLocked = (s: Pick<SharedState, 'locationLockedAt'>): boolean => s.locationLockedAt != null;

/** What the caller has sent so far. The location counts once it is locked, by voice or by link. */
export function receivedMedia(s: Pick<SharedState, 'locationLockedAt' | 'messages'>): ReceivedMedia {
  const mine = (m: ChatMessage) => m.from === 'bystander';
  return {
    location: locationLocked(s),
    photo: s.messages.some((m) => mine(m) && m.kind === 'photo'),
    video: s.messages.some((m) => mine(m) && m.kind === 'video'),
  };
}

/** Items still missing from the caller (location first - the unit cannot leave without it). */
export function missingItems(s: Pick<SharedState, 'locationLockedAt' | 'messages'>): MediaKind[] {
  const r = receivedMedia(s);
  const out: MediaKind[] = [];
  if (!r.location) out.push('location');
  if (!r.photo && !r.video) out.push('photo', 'video');
  return out;
}

export const ANONYMOUS_CALLER = 'Anonymous (Good Samaritan)';

/** "Rahul" / "Anonymous (Good Samaritan)" / null while not given. */
export function callerLabel(s: Pick<SharedState, 'callerName'>): string | null {
  const c = s.callerName;
  if (!c) return null;
  return c.anonymous || !c.name ? ANONYMOUS_CALLER : c.name;
}

/** Where the unit is going, for every screen: the locked place, or null while unknown. */
export function lockedPlace(s: Pick<SharedState, 'locationLockedAt' | 'locationLockSource' | 'spokenLocation'>): string | null {
  if (!locationLocked(s)) return null;
  if (s.locationLockSource === 'spoken_landmark' && s.spokenLocation) return s.spokenLocation.text;
  return 'Live link pin';
}

/** Videos the caller sent (newest last). */
export const callerVideos = (s: Pick<SharedState, 'messages'>): ChatMessage[] => s.messages.filter((m) => m.kind === 'video' && m.from === 'bystander');

/** "0:08" */
export const clipLength = (sec: number | undefined): string => {
  const n = Math.max(0, Math.round(sec ?? 0));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
};

/** All photos on the case: the caller's live-link photos + the EMT's scene photos. */
export const casePhotoTotal = (s: Pick<SharedState, 'messages' | 'scenePhotos'>): number => s.messages.filter((m) => m.kind === 'photo').length + s.scenePhotos.length;

type RecordState = Pick<SharedState, 'callerName' | 'locationLockedAt' | 'locationLockSource' | 'spokenLocation' | 'messages' | 'gps'>;

/**
 * The call's records in one place for the MLC, handover, referral and Hub reports: who called,
 * where the unit was sent (and how that was known), and what the caller sent from the live link.
 */
export function callerRecord(s: RecordState): { caller: string; location: string; media: string } {
  const r = receivedMedia(s);
  const photos = s.messages.filter((m) => m.from === 'bystander' && m.kind === 'photo').length;
  const videos = callerVideos(s);
  const how = s.locationLockSource === 'link_pin' ? 'live link pin' : 'spoken landmark';
  const pin = s.locationLockSource === 'link_pin' && s.gps ? ` ${s.gps.lat.toFixed(5)}, ${s.gps.lng.toFixed(5)}` : '';
  return {
    caller: callerLabel(s) ?? 'Not given',
    location: r.location && s.locationLockedAt != null ? `${lockedPlace(s)}${pin} (${how}, locked ${formatTime(s.locationLockedAt)})` : 'Not locked - caller location not received',
    media: `${photos} photo${photos === 1 ? '' : 's'}, ${videos.length} video${videos.length === 1 ? '' : 's'}${videos.length ? ` (${videos.map((v) => clipLength(v.durationSec)).join(', ')})` : ''} from the caller's live link`,
  };
}
