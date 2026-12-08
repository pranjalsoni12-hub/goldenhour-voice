import { hospitalById } from '../data/hospitals';
import { destinationOf } from '../logic/referral';
import { triageForState } from '../logic/triage';
import type { SharedState, Speaker } from '../types';
import type { DiffChip, TraceTurn } from './types';

/**
 * Turn-by-turn conversation traces for the Eval Dashboard and `npm run evals -- --case <id>`:
 * each user input, what the assistant said back, and the state chips that changed
 * (phase, step, triage, flags, vitals, destination, photos...).
 */

const USER_SPEAKERS: ReadonlySet<Speaker> = new Set(['bystander', 'emt', 'er']);
const hospitalName = (id: string | null) => (id ? (hospitalById(id)?.name ?? id) : '—');

const VITAL_KEYS = ['spo2', 'hr', 'sbp', 'dbp', 'rr', 'gcsE', 'gcsV', 'gcsM', 'airway'] as const;

/** The state chips that differ between two snapshots. */
export function diffStates(prev: SharedState, next: SharedState): DiffChip[] {
  const out: DiffChip[] = [];
  if (prev.phase !== next.phase) out.push({ key: 'phase', from: prev.phase, to: next.phase });
  const stepOf = (s: SharedState) => (s.phase === 'steps' ? (s.steps[s.stepIndex]?.id ?? null) : null);
  const ps = stepOf(prev);
  const ns = stepOf(next);
  if (ns && ps !== ns) out.push({ key: 'step', from: ps ?? undefined, to: ns });
  const pt = triageForState(prev).level;
  const nt = triageForState(next).level;
  if (pt !== nt) out.push({ key: 'triage', from: pt, to: nt });
  const added = next.flags.filter((f) => !prev.flags.includes(f));
  if (added.length) out.push({ key: 'flags', to: `+${added.join(', +')}` });
  for (const k of VITAL_KEYS) {
    if (prev.vitals[k] !== next.vitals[k] && next.vitals[k] !== undefined) out.push({ key: k, from: prev.vitals[k] === undefined ? undefined : String(prev.vitals[k]), to: String(next.vitals[k]) });
  }
  const pending = VITAL_KEYS.filter((k) => next.pendingVitals[k] !== undefined && prev.pendingVitals[k] !== next.pendingVitals[k]);
  if (pending.length) out.push({ key: 'read-back', to: pending.map((k) => `${k} ${next.pendingVitals[k]}`).join(', ') });
  const pd = destinationOf(prev).id;
  const nd = destinationOf(next).id;
  if (pd !== nd) out.push({ key: 'destination', from: hospitalName(pd), to: hospitalName(nd) });
  if (prev.erDecision.acceptedHospitalId !== next.erDecision.acceptedHospitalId && next.erDecision.acceptedHospitalId) out.push({ key: 'accepted', to: hospitalName(next.erDecision.acceptedHospitalId) });
  if (next.scenePhotos.length > prev.scenePhotos.length) out.push({ key: 'photos', from: String(prev.scenePhotos.length), to: String(next.scenePhotos.length) });
  if (prev.whatsappAvailable !== next.whatsappAvailable && next.whatsappAvailable !== null) out.push({ key: 'whatsapp', to: next.whatsappAvailable ? 'yes' : 'no (voice-only)' });
  if (!prev.erAlert && next.erAlert) out.push({ key: 'ER pre-alert', to: 'sent' });
  if (next.erUpdates.length > prev.erUpdates.length) out.push({ key: 'ER update', to: next.erUpdates[next.erUpdates.length - 1].critical ? 'urgent' : 'sent' });
  if (!prev.handoffAt && next.handoffAt) out.push({ key: 'handoff', to: 'done' });
  return out;
}

/** Assistant lines added between two snapshots (bubble text, then dashboard transcript lines). */
export function repliesBetween(prev: SharedState, next: SharedState): string[] {
  const out: string[] = [];
  for (const m of next.messages.slice(prev.messages.length)) if (m.from === 'bot' && m.kind === 'text' && m.text) out.push(m.text);
  for (const t of next.transcript.slice(prev.transcript.length)) if (t.speaker === 'bot' && !out.includes(t.text)) out.push(t.text);
  return out;
}

/**
 * Live-session trace from the transcript alone: each user turn, the assistant lines until the
 * next user turn, and the timestamped changes in that window (steps, vitals, ER updates,
 * diversions, photos, handoff). No snapshots exist for a live session, so the chips are
 * derived from the records that carry a time.
 */
export function liveTrace(s: SharedState): TraceTurn[] {
  const turns: TraceTurn[] = [];
  const entries = s.transcript;
  // "[GPS pin …]" / "[Photo]" are attachments logged for the record, not something anyone said.
  const isMarker = (text: string) => /^\[[^\]]*\]$/.test(text.trim());
  const userIdx = entries.map((t, i) => (USER_SPEAKERS.has(t.speaker) && !isMarker(t.text) ? i : -1)).filter((i) => i >= 0);
  userIdx.forEach((at, n) => {
    const end = n + 1 < userIdx.length ? userIdx[n + 1] : entries.length;
    const from = entries[at].ts;
    const to = n + 1 < userIdx.length ? entries[userIdx[n + 1]].ts : Infinity;
    const inWindow = (ts: number) => ts >= from && ts < to;
    const diff: DiffChip[] = [];
    for (const g of s.stepsGiven) if (inWindow(g.ts)) diff.push({ key: 'step', to: g.id });
    for (const v of s.vitalsLog) {
      if (!inWindow(v.ts)) continue;
      const parts = Object.entries(v.values)
        .filter(([, x]) => x !== undefined)
        .map(([k, x]) => `${k} ${x}`);
      if (parts.length) diff.push({ key: 'vitals saved', to: parts.join(', ') });
    }
    for (const u of s.erUpdates) if (inWindow(u.at)) diff.push({ key: 'ER update', to: u.critical ? 'urgent' : 'sent' });
    for (const d of s.erDecision.diversions) if (inWindow(d.at)) diff.push({ key: 'destination', from: hospitalName(d.from), to: hospitalName(d.to) });
    if (s.erDecision.acceptedAt && inWindow(s.erDecision.acceptedAt)) diff.push({ key: 'accepted', to: hospitalName(s.erDecision.acceptedHospitalId) });
    for (const p of s.scenePhotos) if (inWindow(p.capturedAt)) diff.push({ key: 'photo', to: p.tag });
    if (s.handoffAt && inWindow(s.handoffAt)) diff.push({ key: 'handoff', to: 'done' });
    turns.push({
      index: n,
      at: from,
      role: entries[at].speaker as TraceTurn['role'],
      input: entries[at].text,
      replies: entries.slice(at + 1, end).filter((t) => t.speaker === 'bot').map((t) => t.text),
      diff,
    });
  });
  return turns;
}
