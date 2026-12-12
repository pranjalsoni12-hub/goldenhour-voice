import { HOSPITALS } from '../data/hospitals';
import { erClosingPrompt, routeSecondsTo } from '../logic/erBrief';
import { buildSteps, currentCardLine } from '../logic/firstAid';
import { gcsOf } from '../logic/gcs';
import { gearForState } from '../logic/gear';
import { buildReadiness } from '../logic/readiness';
import { capabilityGaps, destinationOf } from '../logic/referral';
import { liveAmbulance, shortHospitalName } from '../logic/telemetry';
import { computeAlerts, triageForState } from '../logic/triage';
import { buildDialogueWindow } from '../memory/incidentMemory';
import type { Dialect, LocalState, SharedState } from '../types';
import { callerLabel, locationLocked, lockedPlace, missingItems, receivedMedia } from '../logic/media';
import { formatTime } from '../utils/time';

/** Turns of conversation sent with every request (the incident memory carries the longer window). */
export const AI_RECENT_TURNS = 6;
/**
 * Upper bound for the JSON. Kept small on purpose: every turn is billed in tokens and a large
 * prompt both slows the reply and hits the provider's tokens-per-minute limit.
 */
export const AI_CONTEXT_MAX_CHARS = 3500;

export interface AiContextOptions {
  role: 'bystander' | 'emt' | 'er';
  dialect?: Dialect;
  now?: number;
  /** Bystander: the consciousness question is waiting for its answer. */
  awaitingConscious?: boolean;
  /** What the first-aid protocol / the app would say next (the scripted fallback, as plain text). */
  plannedInstruction?: string;
  erOptions?: LocalState['erOptions'];
}

const mins = (seconds: number) => Math.max(0, Math.round(seconds / 60));
const km1 = (km: number) => Math.round(km * 10) / 10;

/**
 * What the speaker's screen shows right now (EMT / ER): the gear checklist, the GCS panel, the
 * read-back waiting for "confirm", active alerts and the ER readiness checklist - so a question
 * like "what's left?" or "are we ready?" is answered from the same facts the person sees.
 */
export function screenContext(s: SharedState, role: 'emt' | 'er'): Record<string, unknown> {
  const comp = (k: 'gcsE' | 'gcsV' | 'gcsM') =>
    s.pendingVitals[k] !== undefined ? { value: s.pendingVitals[k], status: 'pending' } : s.vitals[k] !== undefined ? { value: s.vitals[k], status: 'confirmed' } : null;
  // "Applied" items are on the patient - never suggested again ("collar, spine board…" was offered
  // after they were all on).
  const gear = gearForState(s).map((g) => ({ item: g.item, ready: s.gearReady.includes(g.item), applied: s.gearApplied.some((a) => a.item === g.item) }));
  const out: Record<string, unknown> = {
    view: role === 'emt' ? 'EMT dashboard' : 'ER trauma bay',
    gcsPanel: { E: comp('gcsE'), V: comp('gcsV'), M: comp('gcsM'), total: gcsOf(s.vitals), reportedTotalOnly: s.vitals.gcs !== undefined && gcsOf({ ...s.vitals, gcs: undefined }) === null },
    readbackAwaitingConfirm: s.readback,
    alerts: computeAlerts(s.vitals)
      .filter((a) => a.active)
      .map((a) => a.detail),
    gearChecklist: { ready: gear.filter((g) => g.ready).length, total: gear.length, items: gear },
  };
  if (role === 'er') {
    const items = buildReadiness(s).map((it) => ({ id: it.id, item: it.item, ready: s.erReady.includes(it.id) }));
    out.readinessChecklist = { ready: items.filter((i) => i.ready).length, total: items.length, items };
  }
  return out;
}

/**
 * Compact live snapshot sent to /api/chat on every turn: the case state, live 108 telemetry,
 * the last few turns and, per role, what that person needs (the bystander: first-aid steps;
 * EMT / ER: hospitals with live minutes and what their screen shows). The incident memory with
 * the longer dialogue window travels separately (memoryContext), so it is not repeated here.
 * The model is told to use only these numbers; the client checks its reply against them again.
 */
export function buildAiContext(s: SharedState, opts: AiContextOptions): Record<string, unknown> {
  const now = opts.now ?? Date.now();
  const dest = destinationOf(s);
  const amb = liveAmbulance(s, now);
  const clinical = opts.role !== 'bystander';
  const ctx: Record<string, unknown> = {
    role: opts.role,
    caseId: s.caseId,
    phase: s.phase,
    plannedInstruction: opts.plannedInstruction ?? null,
    flags: s.flags,
    breathing: s.breathing,
    ...(s.cprEndedAt ? { cprEnded: formatTime(s.cprEndedAt) } : {}),
    triage: triageForState(s),
    handoff: s.handoffAt !== null,
    scenePhotos: { count: s.scenePhotos.length, photos: s.scenePhotos.map((p) => ({ tag: p.tag, at: formatTime(p.capturedAt) })) },
    ambulance: amb
      ? {
          unit: amb.unitId,
          status: amb.status,
          toScene: { km: km1(amb.toScene.distanceKm), minutes: mins(amb.toScene.etaSeconds) },
          toHospital: { km: km1(amb.toHospital.distanceKm), minutes: mins(amb.toHospital.etaSeconds), viaScene: amb.toHospital.viaScene },
          hospitalId: amb.hospitalId,
        }
      : null,
    destinationId: dest.id,
    destination: shortHospitalName(dest),
    recentTurns: buildDialogueWindow(s, AI_RECENT_TURNS).map((t) => ({ who: t.who, text: t.text })),
  };
  if (!clinical) {
    const card = currentCardLine(s);
    const remaining = s.phase === 'steps' ? s.steps.slice(s.stepIndex + 1) : s.phase === 'intake' ? buildSteps(s.flags) : [];
    // The call's records and its honest state: the model never claims a dispatch that has not
    // happened, never asks for the name again, and never repeats its own last replies.
    const locked = locationLocked(s);
    const bot = s.transcript.filter((t) => t.speaker === 'bot').slice(-2).map((t) => t.text);
    Object.assign(ctx, {
      dialect: opts.dialect ?? 'hi',
      bystanderLang: s.bystanderLang,
      step: { id: s.phase === 'steps' ? (s.steps[s.stepIndex]?.id ?? null) : s.phase, line: card.line.dev, remaining: remaining.map((st) => st.id) },
      pendingQuestion: s.pendingQuestion,
      callerName: callerLabel(s),
      locationLocked: locked,
      locationText: locked ? (s.locationLockSource === 'spoken_landmark' ? lockedPlace(s) : 'shared from the live link') : null,
      etaMin: locked && amb ? mins(amb.toScene.etaSeconds) : null,
      basicPhoneMode: s.smartphone === false,
      linkOpened: s.smartphone === true,
      receivedMedia: receivedMedia(s),
      missingItems: missingItems(s),
      cprActive: s.phase === 'cpr' && s.cprPausedAt === null,
      cprPaused: s.phase === 'cpr' && s.cprPausedAt !== null,
      detectedFlags: s.flags,
      voiceIndicators: (s.voiceIndicators ?? []).map((v) => v.suspectedInjury),
      last2AssistantReplies: bot,
      awaitingConscious: Boolean(opts.awaitingConscious),
    });
    // Nothing is dispatched before the location is locked: no ambulance numbers to quote.
    if (!locked) ctx.ambulance = null;
  } else {
    const closing = erClosingPrompt(s, now);
    const destSeconds = routeSecondsTo(s, dest, now);
    Object.assign(ctx, {
      vitals: s.vitals,
      pendingVitals: s.pendingVitals,
      trends: s.trends,
      abcdeNotes: s.abcdeNotes,
      accepted: s.erDecision.acceptedHospitalId === dest.id,
      capabilityGaps: capabilityGaps(dest, s.flags).map((g) => g.specialty),
      erClosingPrompt: closing.kind === 'none' ? null : { kind: closing.kind, text: closing.text },
      erOptions: opts.erOptions?.ids ?? null,
      screen: screenContext(s, opts.role as 'emt' | 'er'),
      hospitals: HOSPITALS.map((h) => {
        const sec = routeSecondsTo(s, h, now);
        return {
          id: h.id,
          name: shortHospitalName(h),
          specialties: h.specialties,
          icuBeds: h.icuBedsAvailable,
          minutes: mins(sec),
          extraMinutes: h.id === dest.id ? 0 : Math.round((sec - destSeconds) / 60),
          gaps: capabilityGaps(h, s.flags).map((g) => g.specialty),
        };
      }),
    });
  }
  // Keep it bounded: drop the oldest turns first, then the per-hospital detail, then photo times.
  const size = () => JSON.stringify(ctx).length;
  const turns = ctx.recentTurns as unknown[];
  while (size() > AI_CONTEXT_MAX_CHARS && turns.length > 2) turns.shift();
  if (size() > AI_CONTEXT_MAX_CHARS && ctx.hospitals) ctx.hospitals = (ctx.hospitals as Array<Record<string, unknown>>).map(({ id, name, minutes, extraMinutes, gaps }) => ({ id, name, minutes, extraMinutes, gaps }));
  if (size() > AI_CONTEXT_MAX_CHARS) ctx.scenePhotos = { count: s.scenePhotos.length };
  while (size() > AI_CONTEXT_MAX_CHARS && turns.length > 0) turns.shift();
  return ctx;
}

/** Every number the context carries (for grounding the model's reply). */
export function contextNumbers(ctx: Record<string, unknown>): Set<number> {
  const out = new Set<number>();
  const walk = (v: unknown) => {
    if (typeof v === 'number' && Number.isFinite(v)) {
      out.add(v);
      out.add(Math.round(v));
    } else if (typeof v === 'string') {
      for (const m of v.match(/\d+(?:\.\d+)?/g) ?? []) out.add(Number(m));
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(ctx);
  return out;
}
