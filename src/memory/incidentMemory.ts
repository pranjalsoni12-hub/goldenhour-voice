import { buildAbcdeRows } from '../logic/abcde';
import { gcsTotal } from '../logic/gcs';
import { capabilityGaps, destinationOf, rankDiversions } from '../logic/referral';
import { etaMinutes, liveAmbulance, UNIT_LABEL } from '../logic/telemetry';
import { transcriptLabel } from '../logic/transcript';
import { displayTriage, type DisplayTriage } from '../logic/triage';
import type { StoreHandle } from '../state/storeCore';
import { FLAG_META, type Breathing, type Dialect, type Flag, type PendingQuestion, type Phase, type SharedState, type Speaker, type VitalsValues } from '../types';
import { makeId } from '../utils/id';

/**
 * Two-tier incident memory for the (optional) AI layer.
 *
 *  Tier 1 - dialogueWindow:    the last 8 turns across bystander / bot / EMT / ER doctor, with timestamps.
 *  Tier 2 - clinicalFactSheet: a structured summary of everything the deterministic engine knows
 *                              (flags, steps done vs left, breathing, confirmed vitals, ABCDE findings,
 *                              GCS, triage, ER pre-alert, receiving hospital + capability gaps and the
 *                              recommended diversion), so the AI never "forgets" an earlier symptom.
 *
 * Everything is derived from SharedState with pure functions; IncidentMemorySync mirrors
 * the result to localStorage ('goldenhour-memory') and BroadcastChannel so every tab
 * (bystander, EMT, ER) holds the same memory for the active case.
 */

export const MEMORY_KEY = 'goldenhour-memory';
export const MEMORY_CHANNEL = 'goldenhour-memory';
export const DIALOGUE_WINDOW = 8;
/** Upper bound for the JSON sent to /api/chat (oldest dialogue turns are dropped first). */
export const MEMORY_CONTEXT_MAX_BYTES = 3500;
const TEXT_CAP = 160;

export interface DialogueTurn {
  role: Speaker;
  /** Display label: Bystander / EMT / ER Doctor / GoldenHour Voice. */
  who: string;
  text: string;
  ts: number;
}

export interface StepRef {
  id: string;
  en: string;
  /** Hindi (romanised) wording - only on the current step, so the AI can echo it. */
  hi?: string;
}

export interface ClinicalFactSheet {
  caseId: string | null;
  phase: Phase;
  /** Open question on the pinned card, e.g. 'bleeding' = "Kya khoon beh raha hai?". */
  pendingQuestion: PendingQuestion;
  flags: Array<{ id: Flag; label: string }>;
  steps: { completed: StepRef[]; current: StepRef | null; remaining: StepRef[] };
  breathing: Breathing;
  /** Confirmed vitals only - pending read-backs are never treated as facts - plus spoken trends. */
  vitals: VitalsValues & { spo2Trend?: string; bpTrend?: string; hrTrend?: string };
  gcs: { total: number; e: number; v: number; m: number } | null;
  triage: DisplayTriage;
  erAlert: { status: 'sent' | 'not_sent'; mode?: 'manual' | 'auto'; sentAt?: number; etaMin?: number };
  /** Confirmed WHO ABCDE findings per letter (vitals + bystander-reported flags). */
  abcde: Partial<Record<'A' | 'B' | 'C' | 'D' | 'E', string>>;
  /** Receiving hospital and what it lacks for this patient. */
  destination: { name: string; etaMins: number; missingSpecialties: string[]; accepted: boolean };
  /** Nearest fully capable alternative when the destination has a gap. */
  recommendedDiversion: { name: string; etaMins: number } | null;
  /** Simulated 108 unit: status and live legs (null until dispatched). */
  ambulance: { unit: string; status: string; toSceneMin: number; toHospitalMin: number; toHospitalKm: number; viaScene: boolean } | null;
  handoff: boolean;
}

export interface IncidentMemory {
  version: 1;
  caseId: string | null;
  updatedAt: number;
  dialogueWindow: DialogueTurn[];
  clinicalFactSheet: ClinicalFactSheet;
}

const cap = (t: string, n = TEXT_CAP) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

export function buildDialogueWindow(s: Pick<SharedState, 'transcript'>, size = DIALOGUE_WINDOW): DialogueTurn[] {
  return s.transcript.slice(-size).map((t) => ({ role: t.speaker, who: transcriptLabel(t.speaker), text: cap(t.text), ts: t.ts }));
}

export function buildFactSheet(s: SharedState, now = Date.now()): ClinicalFactSheet {
  const ref = (st: { id: string; en: string }): StepRef => ({ id: st.id, en: st.en });
  const inSteps = s.phase === 'steps';
  const doneAll = s.phase === 'monitoring' || s.phase === 'cpr';
  const completed = doneAll ? s.steps.map(ref) : inSteps ? s.steps.slice(0, Math.max(0, s.stepIndex)).map(ref) : [];
  const cur = inSteps ? s.steps[s.stepIndex] : undefined;
  const current: StepRef | null = cur
    ? { ...ref(cur), hi: cur.roman }
    : s.phase === 'monitoring'
      ? { id: 'monitor', en: 'Keep watching, do not move them, ambulance coming' }
      : s.phase === 'cpr'
        ? { id: 'cpr', en: 'Hands-only CPR at 110/min' }
        : null;
  const remaining = inSteps ? s.steps.slice(s.stepIndex + 1).map(ref) : [];

  const v = s.vitals;
  const total = gcsTotal(v.gcsE, v.gcsV, v.gcsM);
  const a = s.erAlert;
  const abcde: ClinicalFactSheet['abcde'] = {};
  for (const row of buildAbcdeRows(s, { confirmedOnly: true })) {
    if (row.findings.length) abcde[row.letter] = row.findings.map((f) => `${f.label} ${f.value}`).join('; ');
  }
  const dest = destinationOf(s);
  const amb = liveAmbulance(s, now);
  const gaps = capabilityGaps(dest, s.flags).map((g) => g.specialty);
  const best = gaps.length ? rankDiversions(s.flags, dest.id).find((r) => r.capable) : undefined;
  return {
    caseId: s.caseId,
    phase: s.phase,
    pendingQuestion: s.pendingQuestion,
    flags: s.flags.map((f) => ({ id: f, label: FLAG_META[f].label })),
    steps: { completed, current, remaining },
    breathing: s.breathing,
    vitals: { ...v, ...(s.trends?.spo2 ? { spo2Trend: s.trends.spo2 } : {}), ...(s.trends?.sbp ? { bpTrend: s.trends.sbp } : {}), ...(s.trends?.hr ? { hrTrend: s.trends.hr } : {}) },
    gcs: total !== null ? { total, e: v.gcsE!, v: v.gcsV!, m: v.gcsM! } : null,
    triage: displayTriage(s),
    erAlert: a
      ? { status: 'sent', mode: a.mode, sentAt: a.sentAt, etaMin: Math.max(0, Math.ceil((a.etaAt - now) / 60_000)) }
      : { status: 'not_sent' },
    abcde,
    destination: { name: dest.name, etaMins: dest.etaMins, missingSpecialties: gaps, accepted: s.erDecision.acceptedHospitalId === dest.id },
    recommendedDiversion: best ? { name: best.hospital.name, etaMins: best.hospital.etaMins } : null,
    ambulance: amb
      ? {
          unit: UNIT_LABEL,
          status: amb.status,
          toSceneMin: etaMinutes(amb.toScene.etaSeconds),
          toHospitalMin: etaMinutes(amb.toHospital.etaSeconds),
          toHospitalKm: Math.round(amb.toHospital.distanceKm * 10) / 10,
          viaScene: amb.toHospital.viaScene,
        }
      : null,
    handoff: s.handoffAt !== null,
  };
}

export function buildIncidentMemory(s: SharedState, now = Date.now()): IncidentMemory {
  return {
    version: 1,
    caseId: s.caseId,
    updatedAt: s.updatedAt,
    dialogueWindow: buildDialogueWindow(s),
    clinicalFactSheet: buildFactSheet(s, now),
  };
}

export interface MemoryContextOptions {
  /** Who is asking: the bystander, the EMT or the ER doctor. */
  role?: 'bystander' | 'emt' | 'er';
  dialect?: Dialect;
  now?: number;
}

/**
 * Compact JSON payload for the AI layer: who is speaking, the dialogue window and the full
 * clinical fact sheet. If it would exceed MEMORY_CONTEXT_MAX_BYTES the oldest dialogue turns
 * are dropped first - the fact sheet is always sent whole.
 */
export function buildMemoryContext(s: SharedState, opts: MemoryContextOptions = {}): string {
  const base = buildIncidentMemory(s, opts.now ?? Date.now());
  const mem = { request: { role: opts.role ?? 'bystander', dialect: opts.role && opts.role !== 'bystander' ? 'hi' : (opts.dialect ?? 'hi') }, ...base };
  let json = JSON.stringify(mem);
  while (json.length > MEMORY_CONTEXT_MAX_BYTES && mem.dialogueWindow.length > 2) {
    mem.dialogueWindow = mem.dialogueWindow.slice(1);
    json = JSON.stringify(mem);
  }
  return json;
}

// ------------------------------------------------------------------ cross-tab mirror

type MemoryEnvelope =
  | { kind: 'MEMORY'; from: string; memory: IncidentMemory }
  | { kind: 'MEMORY_RESET'; from: string };

function readStored(): IncidentMemory | null {
  try {
    const raw = localStorage.getItem(MEMORY_KEY);
    const m = raw ? (JSON.parse(raw) as IncidentMemory) : null;
    return m && m.version === 1 && Array.isArray(m.dialogueWindow) ? m : null;
  } catch {
    return null;
  }
}

function writeStored(m: IncidentMemory | null): void {
  try {
    if (m) localStorage.setItem(MEMORY_KEY, JSON.stringify(m));
    else localStorage.removeItem(MEMORY_KEY);
  } catch {
    // storage blocked / quota - memory is still derivable from the store
  }
}

/**
 * Keeps the incident memory for the active case in localStorage + BroadcastChannel.
 * Resets cleanly when a case is reset or a new case starts (caseId changes).
 */
export class IncidentMemorySync {
  private store: StoreHandle;
  private tabId = makeId();
  private channel: BroadcastChannel | null = null;
  private memory: IncidentMemory | null = null;
  private unsubscribe: () => void;

  constructor(store: StoreHandle) {
    this.store = store;
    const s = store.getState();
    const saved = readStored();
    // Only trust a stored memory that belongs to the case this tab is showing.
    this.memory = s.started && saved?.caseId === s.caseId ? saved : null;
    if (!s.started && saved) writeStored(null);
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        this.channel = new BroadcastChannel(MEMORY_CHANNEL);
        this.channel.onmessage = (e: MessageEvent<MemoryEnvelope>) => this.onEnvelope(e.data);
      }
    } catch {
      this.channel = null;
    }
    this.unsubscribe = store.subscribe((a) => {
      if (a.type === 'RESET' || a.type === 'START') this.reset();
      if (a.type !== 'RESET') this.refresh();
    });
  }

  /** Memory for the current case (recomputed if the store moved on, e.g. after a snapshot hydrate). */
  current(): IncidentMemory | null {
    const s = this.store.getState();
    if (!s.started) return null;
    if (!this.memory || this.memory.caseId !== s.caseId || this.memory.updatedAt < s.updatedAt) this.refresh();
    return this.memory;
  }

  dispose(): void {
    this.unsubscribe();
    this.channel?.close();
    this.channel = null;
  }

  private refresh() {
    const s = this.store.getState();
    if (!s.started) return;
    this.memory = buildIncidentMemory(s);
    writeStored(this.memory);
    this.post({ kind: 'MEMORY', from: this.tabId, memory: this.memory });
  }

  private reset() {
    this.memory = null;
    writeStored(null);
    this.post({ kind: 'MEMORY_RESET', from: this.tabId });
  }

  private onEnvelope(env: MemoryEnvelope | undefined) {
    if (!env || typeof env !== 'object' || env.from === this.tabId) return;
    if (env.kind === 'MEMORY_RESET') {
      this.memory = null;
      return;
    }
    const caseId = this.store.getState().caseId;
    if (env.kind === 'MEMORY' && env.memory.caseId === caseId && (!this.memory || env.memory.updatedAt > this.memory.updatedAt)) {
      this.memory = env.memory;
    }
  }

  private post(env: MemoryEnvelope) {
    try {
      this.channel?.postMessage(env);
    } catch {
      // ignore
    }
  }
}
