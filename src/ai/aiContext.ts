import { HOSPITALS } from '../data/hospitals';
import { erClosingPrompt, routeSecondsTo } from '../logic/erBrief';
import { buildSteps, currentCardLine } from '../logic/firstAid';
import { capabilityGaps, destinationOf } from '../logic/referral';
import { liveAmbulance, shortHospitalName } from '../logic/telemetry';
import { triageForState } from '../logic/triage';
import { buildDialogueWindow, buildIncidentMemory } from '../memory/incidentMemory';
import type { Dialect, LocalState, SharedState } from '../types';
import { formatTime } from '../utils/time';

/** Turns of conversation sent with every request. */
export const AI_RECENT_TURNS = 10;
/** Upper bound for the JSON (the server accepts 12000 chars with the incident memory). */
export const AI_CONTEXT_MAX_CHARS = 8000;

export interface AiContextOptions {
  role: 'bystander' | 'emt' | 'er';
  dialect?: Dialect;
  now?: number;
  /** Bystander: the WhatsApp / consciousness question is waiting for its answer. */
  awaitingWhatsapp?: boolean;
  awaitingConscious?: boolean;
  /** What the first-aid protocol / the app would say next (the scripted fallback, as plain text). */
  plannedInstruction?: string;
  erOptions?: LocalState['erOptions'];
}

const mins = (seconds: number) => Math.max(0, Math.round(seconds / 60));
const km1 = (km: number) => Math.round(km * 10) / 10;

/**
 * Compact live snapshot sent to /api/chat on every turn (all three screens): the case state,
 * live 108 telemetry, hospitals with live minutes, scene photos and the last 10 turns. The model
 * is told to use only these numbers; the client checks its reply against them again.
 */
export function buildAiContext(s: SharedState, opts: AiContextOptions): Record<string, unknown> {
  const now = opts.now ?? Date.now();
  const dest = destinationOf(s);
  const amb = liveAmbulance(s, now);
  const card = currentCardLine(s);
  const remaining = s.phase === 'steps' ? s.steps.slice(s.stepIndex + 1) : s.phase === 'intake' ? buildSteps(s.flags) : [];
  const closing = erClosingPrompt(s, now);
  const destSeconds = routeSecondsTo(s, dest, now);
  const ctx: Record<string, unknown> = {
    role: opts.role,
    dialect: opts.dialect ?? 'hi',
    caseId: s.caseId,
    phase: s.phase,
    step: { id: s.phase === 'steps' ? (s.steps[s.stepIndex]?.id ?? null) : s.phase, line: card.line.dev, remaining: remaining.map((st) => st.id) },
    plannedInstruction: opts.plannedInstruction ?? null,
    pendingQuestion: s.pendingQuestion,
    whatsappAvailable: s.whatsappAvailable,
    awaitingWhatsapp: Boolean(opts.awaitingWhatsapp),
    awaitingConscious: Boolean(opts.awaitingConscious),
    flags: s.flags,
    breathing: s.breathing,
    vitals: s.vitals,
    pendingVitals: s.pendingVitals,
    trends: s.trends,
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
    accepted: s.erDecision.acceptedHospitalId === dest.id,
    capabilityGaps: capabilityGaps(dest, s.flags).map((g) => g.specialty),
    erClosingPrompt: closing.kind === 'none' ? null : { kind: closing.kind, text: closing.text },
    erOptions: opts.erOptions?.ids ?? null,
    hospitals: HOSPITALS.map((h) => {
      const sec = routeSecondsTo(s, h, now);
      return {
        id: h.id,
        name: shortHospitalName(h),
        specialties: h.specialties,
        icuBeds: h.icuBedsAvailable,
        km: h.distanceKm,
        minutes: mins(sec),
        extraMinutes: h.id === dest.id ? 0 : Math.round((sec - destSeconds) / 60),
        gaps: capabilityGaps(h, s.flags).map((g) => g.specialty),
      };
    }),
    recentTurns: buildDialogueWindow(s, AI_RECENT_TURNS).map((t) => ({ who: t.who, text: t.text })),
    incidentMemory: buildIncidentMemory(s, now).clinicalFactSheet,
  };
  // Keep it bounded: drop the oldest turns first, then the per-hospital detail, then the fact sheet.
  const size = () => JSON.stringify(ctx).length;
  const turns = ctx.recentTurns as unknown[];
  while (size() > AI_CONTEXT_MAX_CHARS && turns.length > 2) turns.shift();
  if (size() > AI_CONTEXT_MAX_CHARS) ctx.hospitals = (ctx.hospitals as Array<Record<string, unknown>>).map(({ id, name, minutes, extraMinutes }) => ({ id, name, minutes, extraMinutes }));
  if (size() > AI_CONTEXT_MAX_CHARS) delete ctx.incidentMemory;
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
