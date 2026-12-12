import { describe, expect, it } from 'vitest';
import { createInitialState, reducer } from '../reducer';
import type { SharedActionBody } from '../actions';
import type { SharedState } from '../../types';
import { callerLabel, callerRecord, missingItems, receivedMedia } from '../../logic/media';
import { buildHandoverReport } from '../../report/handoverReport';
import { buildHubReport } from '../../logic/hub';
import { buildReferralEmail } from '../../report/referralEmail';

/**
 * Pass J - the call's records from second 1: caller name, the location lock (the ONLY moment the
 * 108 unit is dispatched), the caller's live-link media (photo + video) and "call ended", all in
 * shared state and in every report.
 */
const T0 = 1_765_000_000_000;
let n = 0;
const run = (actions: SharedActionBody[], s: SharedState = createInitialState()) =>
  actions.reduce((acc, a, i) => reducer(acc, { ...a, id: `a${++n}`, at: T0 + i * 1000 } as never), s);
const started = () => run([{ type: 'START', caseId: 'GH-J1' }]);

describe('location lock = dispatch', () => {
  it('START never dispatches: no ambulance, no tracking card, no dispatch line', () => {
    const s = started();
    expect(s.ambulance).toBeNull();
    expect(s.locationLockedAt).toBeNull();
    expect(s.messages.some((m) => m.kind === 'ambulance')).toBe(false);
  });

  it('a spoken landmark locks the location and dispatches the unit once, ETA from the lock', () => {
    const s = run([{ type: 'LOCK_LOCATION', source: 'spoken_landmark', text: 'Silk Board flyover', quote: 'सिल्क बोर्ड के पास' }], started());
    expect(s.locationLockedAt).not.toBeNull();
    expect(s.spokenLocation?.text).toBe('Silk Board flyover');
    expect(s.ambulance?.dispatchedAt).toBe(s.locationLockedAt);
    const again = run([{ type: 'LOCK_LOCATION', source: 'link_pin', text: 'pin', gps: { lat: 12.9, lng: 77.6, accuracy: 20, source: 'demo' } }], s);
    expect(again.messages.filter((m) => m.kind === 'ambulance')).toHaveLength(1);
    expect(again.locationLockSource).toBe('spoken_landmark');
  });

  it('the live-link pin locks with GPS, a pin message and the link source', () => {
    const s = run([{ type: 'LOCK_LOCATION', source: 'link_pin', text: 'Live link pin', gps: { lat: 12.8452, lng: 77.6602, accuracy: 15, source: 'demo' }, messageId: 'g1' }], started());
    expect(s.gps?.lat).toBe(12.8452);
    expect(s.locationSource).toBe('link_pin');
    expect(s.messages.some((m) => m.kind === 'gps')).toBe(true);
    expect(callerRecord(s).location).toMatch(/live link pin/);
  });
});

describe('caller name, media and call ended', () => {
  it('a name, or Anonymous (Good Samaritan) when declined', () => {
    const s = run([{ type: 'SET_CALLER_NAME', name: 'Rahul', anonymous: false }], started());
    expect(callerLabel(s)).toBe('Rahul');
    const anon = run([{ type: 'SET_CALLER_NAME', name: null, anonymous: true }], started());
    expect(callerLabel(anon)).toBe('Anonymous (Good Samaritan)');
    expect(anon.transcript.some((t) => t.text === 'Caller: Anonymous (Good Samaritan)')).toBe(true);
  });

  it('received / missing items follow the lock and the caller media', () => {
    let s = started();
    expect(missingItems(s)).toEqual(['location', 'photo', 'video']);
    s = run([{ type: 'ADD_MESSAGE', message: { id: 'v1', from: 'bystander', kind: 'video', posterUrl: 'data:image/jpeg;base64,x', durationSec: 8 } }], s);
    expect(receivedMedia(s)).toEqual({ location: false, photo: false, video: true });
    expect(missingItems(s)).toEqual(['location']);
    expect(s.transcript.some((t) => t.text === '[Video sent · 0:08]')).toBe(true);
  });

  it('call ended is shared state; reconnect clears it', () => {
    const ended = run([{ type: 'SET_CALL_ENDED', ended: true }], started());
    expect(ended.callEndedAt).not.toBeNull();
    expect(run([{ type: 'SET_CALL_ENDED', ended: false }], ended).callEndedAt).toBeNull();
  });

  it('handover, Hub report and referral email carry the caller, the locked place and the video', () => {
    const s = run(
      [
        { type: 'SET_CALLER_NAME', name: 'Priya', anonymous: false },
        { type: 'LOCK_LOCATION', source: 'spoken_landmark', text: 'Electronic City Phase 1', quote: 'इलेक्ट्रॉनिक सिटी फेज़ 1 के पास' },
        { type: 'ADD_MESSAGE', message: { id: 'v1', from: 'bystander', kind: 'video', posterUrl: 'data:image/jpeg;base64,x', durationSec: 8 } },
      ],
      started(),
    );
    const h = buildHandoverReport(s);
    expect(h.caller).toBe('Priya');
    expect(h.location).toMatch(/^Electronic City Phase 1 \(spoken landmark, locked/);
    expect(h.callerMedia).toBe("0 photos, 1 video (0:08) from the caller's live link");
    const hub = buildHubReport(s, T0 + 10_000);
    expect(hub).toMatchObject({ caller: 'Priya', videos: 1 });
    const mail = buildReferralEmail(s, T0 + 10_000);
    expect(mail.text).toContain('108 caller: Priya');
  });
});
