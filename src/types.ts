import type { DemoFallbacks } from './demo/fallbackSwitches';
// ---------- Clinical flags (detected deterministically from bystander speech) ----------
export type Flag =
  | 'unconscious'
  | 'helmet_on'
  | 'severe_bleeding'
  | 'suspected_spine'
  | 'suspected_fracture'
  | 'not_breathing'
  /** Breathing came back after CPR (replaces not_breathing): still critical, re-arrest risk. */
  | 'breathing_restored'
  | 'chest_pain'
  | 'suspected_head_injury';

export type FlagTone = 'red' | 'amber' | 'blue';

export const FLAG_META: Record<Flag, { label: string; hi: string; tone: FlagTone }> = {
  unconscious: { label: 'Unconscious', hi: 'Behosh', tone: 'red' },
  helmet_on: { label: 'Helmet on', hi: 'Helmet pehna', tone: 'blue' },
  severe_bleeding: { label: 'Severe bleeding', hi: 'Khoon beh raha', tone: 'red' },
  suspected_spine: { label: 'Suspected spine', hi: 'Gardan / kamar', tone: 'amber' },
  suspected_fracture: { label: 'Suspected fracture', hi: 'Haddi tooti', tone: 'amber' },
  not_breathing: { label: 'Not breathing', hi: 'Saans nahi', tone: 'red' },
  breathing_restored: { label: 'Breathing back after CPR', hi: 'CPR ke baad saans aayi', tone: 'amber' },
  chest_pain: { label: 'Chest pain', hi: 'Chhaati mein dard', tone: 'amber' },
  suspected_head_injury: { label: 'Suspected head injury', hi: 'Sir / kaan se khoon', tone: 'red' },
};

// ---------- Scripts ----------
/** One spoken/displayed line: romanised Hindi (shown), Devanagari (spoken by hi-IN TTS), English subtitle. */
export interface ScriptLine {
  roman: string;
  dev: string;
  en: string;
  /** Bundeli (Bundelkhandi) in phonetic Devanagari - bystander dialect mode only. */
  bun?: string;
}

/** Bystander-only dialect: standard Hindi or Bundeli. EMT / ER screens never use a dialect. */
export type Dialect = 'hi' | 'bun';

export type StepId = 'safety' | 'helmet' | 'head' | 'spine' | 'bleeding' | 'water' | 'breathing_check';

export interface FirstAidStep extends ScriptLine {
  id: StepId;
}

/**
 * Where the scene location came from, best first: live device GPS, the pin shared from the SMS
 * live link, a landmark the caller SAID on the call ("सिल्क बोर्ड के पास"), else the approximate corridor.
 */
export type LocationSource = 'gps' | 'link_pin' | 'spoken_landmark' | 'corridor_approx';

/** A landmark the caller said on the 108 call (no GPS / no WhatsApp pin needed). */
export interface SpokenLocation {
  /** Display form: "Silk Board flyover", "Electronic City Phase 1", "NH-44". */
  text: string;
  /** What the caller actually said (the transcript clause). */
  quote: string;
  at: number;
}

/** The caller, for the records (MLC / handover): a name, or Anonymous (Good Samaritan, Section 134A). */
export interface CallerName {
  name: string | null;
  anonymous: boolean;
  at: number;
}

/** How the scene location was locked (only then is the 108 unit dispatched). */
export type LockSource = 'spoken_landmark' | 'link_pin';

export type VoiceIndicatorId = 'ear_nose_bleed' | 'head_trauma' | 'spinal_limb' | 'severe_bleeding' | 'airway_chest' | 'high_energy';
/** Gear ids the indicators recommend (mapped to the ambulance kit in logic/traumaIndicators). */
export type IndicatorGear = 'collar' | 'suction' | 'oxygen' | 'dressings' | 'spine_board' | 'iv' | 'aed' | 'bvm';

/**
 * A trauma cue the bystander REPORTED on the call (no photo needed), turned into a suspected
 * injury with a field caution and the gear to stage - always "Suspected …", never a diagnosis.
 */
export interface VoiceTraumaIndicator {
  id: VoiceIndicatorId;
  /** The caller's own words that triggered it. */
  cueQuote: string;
  /** "Suspected Skull Base / Head Injury". */
  suspectedInjury: string;
  caution: string;
  recommendedGear: IndicatorGear[];
  severity: 'red' | 'amber';
  at: number;
}

export interface BystanderStepStatus {
  stepId: string;
  status: 'done' | 'unable';
  /** Crew-facing label of what was (not) done: "Bleeding pressure". */
  label: string;
  /** Why it could not be done: "no cloth on scene", "patient trapped". */
  reason?: string;
  at: number;
}

export interface GivenStep {
  id: string;
  roman: string;
  en: string;
  ts: number;
}

// ---------- Case flow ----------
export type Phase = 'idle' | 'intake' | 'steps' | 'monitoring' | 'cpr';
export type Breathing = 'unknown' | 'yes' | 'no';
export type PendingQuestion = 'bleeding' | 'breathing' | null;

/** 'demo' = pinned to the demo corridor (default); 'device' = live GPS (opt-in); 'fallback' = no fix. */
export type GpsSource = 'device' | 'fallback' | 'demo';
export interface GpsFix {
  lat: number;
  lng: number;
  accuracy: number | null;
  source: GpsSource;
  ts: number;
}

/** 'emt' = photo added from the ambulance (EMT dashboard); never shown in the bystander chat. */
export type MessageFrom = 'bystander' | 'bot' | 'system' | 'emt';
/** Visual first-aid guide cards pushed into the companion feed. */
export type GuideId = 'cpr' | 'recovery' | 'bleeding';

export interface ChatMessage {
  id: string;
  from: MessageFrom;
  /** 'ambulance' = live 108 dispatch / tracking card (reads state.ambulance when rendered). */
  kind: 'text' | 'gps' | 'photo' | 'video' | 'guide' | 'ambulance';
  guide?: GuideId;
  text?: string;
  subtitle?: string;
  lowConfidence?: boolean;
  imageUrl?: string;
  /** Video from the live link: a small JPEG poster (synced to every tab) and the clip itself. */
  posterUrl?: string;
  /** blob: URL - plays in this browser's tabs; other devices see the poster. */
  videoUrl?: string;
  durationSec?: number;
  /** The 1-tap demo sample (photo / video), labelled as such everywhere. */
  demo?: boolean;
  blurry?: boolean;
  lat?: number;
  lng?: number;
  gpsSource?: GpsSource;
  quickReplies?: boolean;
  /** 'ai' = phrased by the optional Groq/Gemini layer (deterministic replies leave this unset). */
  source?: 'ai';
  /** Script line this bubble came from (e.g. "LINES.monitoring") - lets the bystander screen show it in Bundeli. */
  lineKey?: string;
  /** Bundeli wording of a generated line (e.g. a live ETA answer) that has no script key. */
  bun?: string;
  /** Devanagari wording of a generated line (what was SPOKEN) - captions show it, never the romanised text. */
  dev?: string;
  ts: number;
}
export type NewMessage = Omit<ChatMessage, 'ts'>;

/** Transcript speakers: bystander, EMT, ER doctor, the assistant ('bot') and timeline events ('system'). */
export type Speaker = 'bystander' | 'bot' | 'emt' | 'er' | 'system';
export interface TranscriptEntry {
  speaker: Speaker;
  text: string;
  en?: string;
  ts: number;
  /** A line of the bystander's call (not the crew's clinical conversation). */
  call?: boolean;
}

// ---------- EMT vitals ----------
export interface VitalsValues {
  airway?: string;
  spo2?: number;
  sbp?: number;
  dbp?: number;
  rr?: number;
  hr?: number;
  gcsE?: number;
  gcsV?: number;
  gcsM?: number;
  /** A GCS total reported without its E / V / M breakdown ("GCS 7"); the components win once all three are in. */
  gcs?: number;
}
export type VitalKey = keyof VitalsValues;
export type NumericVitalKey = 'spo2' | 'sbp' | 'dbp' | 'rr' | 'hr';

export interface VitalsLogEntry {
  ts: number;
  values: VitalsValues;
}

export type TriageLevel = 'RED' | 'YELLOW' | 'GREEN';

/** Direction a vital is moving, as spoken by the crew ("SpO2 dropping, was 90 now 80"). */
export type Trend = 'dropping' | 'rising';
export type TrendKey = 'spo2' | 'sbp' | 'hr' | 'rr';
export type AbcdeLetter = 'A' | 'B' | 'C' | 'D' | 'E';

/** Urgent update pushed from the ambulance to the ER screen (spoken there by the ER assistant). */
export interface ErUpdate {
  id: string;
  at: number;
  text: string;
  critical: boolean;
}

// ---------- Simulated 108 ambulance telemetry ----------
export type AmbulanceStatus = 'dispatched' | 'en_route_scene' | 'at_scene' | 'en_route_hospital' | 'at_hospital';
/** 'scene' = driving to the accident site (Stop 1); 'hospital' = patient on board, driving to Stop 2. */
export type AmbulanceLeg = 'scene' | 'hospital';
export interface LegEta {
  distanceKm: number;
  etaSeconds: number;
}

/**
 * The 108 unit. Position is derived from a time anchor (leg start point + km driven at
 * `anchorAt` + playback `rate`), so every tab computes the same position for the same time
 * and the stored fields are a snapshot of that derivation at `updatedAt`.
 */
export interface Ambulance {
  unitId: string;
  lat: number;
  lng: number;
  status: AmbulanceStatus;
  /** Ambulance -> accident site (0 once the crew has the patient). */
  toScene: LegEta;
  /** Ambulance -> destination hospital; before pickup this goes via the accident site. */
  toHospital: LegEta & { viaScene: boolean };
  /** Hospital the unit is routed to (follows the ER's divert). */
  hospitalId: string;
  leg: AmbulanceLeg;
  legFrom: { lat: number; lng: number };
  anchorAt: number;
  anchorKm: number;
  /** Simulation speed: 0 paused, 1 real time, 10 fast-forward (demo control). */
  rate: number;
  dispatchedAt: number;
  pickedUpAt: number | null;
  /** When the "about 2 minutes away" update was posted (once per case). */
  milestoneAt: number | null;
  updatedAt: number;
}

export type ScenePhotoTag = 'scene' | 'injury';

/** Photo taken by the ambulance crew at the scene: the accident scene or the patient's injury. */
export interface ScenePhoto {
  id: string;
  tag: ScenePhotoTag;
  /** Compressed image data URL (480 px JPEG at 0.65 from the camera; SVG stand-in without a canvas). */
  dataUrl: string;
  capturedAt: number;
}

// ---------- State synced across tabs ----------
export interface SharedState {
  caseId: string | null;
  started: boolean;
  crashTime: number | null;
  gps: GpsFix | null;
  messages: ChatMessage[];
  flags: Flag[];
  steps: FirstAidStep[];
  stepIndex: number;
  stepStartedAt: number | null;
  stepsGiven: GivenStep[];
  /**
   * Bystander first-aid steps confirmed done - or that the bystander could NOT do (with why).
   * The EMT sees the gaps ("Bleeding pressure not applied — no cloth on scene") before arrival.
   */
  bystanderStepStatus: BystanderStepStatus[];
  phase: Phase;
  /** When the current phase began (drives the monitoring timer on the pinned card). */
  phaseStartedAt: number | null;
  breathing: Breathing;
  pendingQuestion: PendingQuestion;
  noiseFallback: boolean;
  /** Confirmed (saved) vitals - the only values used for triage. */
  vitals: VitalsValues;
  /** Parsed but unconfirmed vitals - shown grey until "confirm" / "haan". */
  pendingVitals: VitalsValues;
  readback: string | null;
  vitalsLog: VitalsLogEntry[];
  /** Spoken trends on confirmed vitals (e.g. SpO2 dropping). */
  trends: Partial<Record<TrendKey, Trend>>;
  /** Free-text ABCDE observations by voice ("bleeding controlled", "pupils equal"). */
  abcdeNotes: Partial<Record<AbcdeLetter, string>>;
  /** Urgent EMT -> ER updates, newest last. */
  erUpdates: ErUpdate[];
  /** State before the last instant voice save, so "undo" can restore it. */
  undoVitals: { vitals: VitalsValues; trends: Partial<Record<TrendKey, Trend>> } | null;
  walking: boolean;
  arrivedAt: number | null;
  /**
   * Terminal lock: the ambulance crew has taken over (bystander said "ambulance aa gayi",
   * or the EMT confirmed arrival). The bystander voice, mic and reminders stay off for
   * the rest of this case; only RESET / START clear it.
   */
  handoffAt: number | null;
  handoffBy: HandoffBy | null;
  /** Live dispatch-alert call: placed through Twilio, or shown as the in-app simulation. */
  alertCall: AlertCall | null;
  /** Receiving hospital (null = the nearest one). */
  destinationId: string | null;
  /** Simulated 108 unit (null until dispatched). */
  ambulance: Ambulance | null;
  /** Last clinical update from the ambulance crew (vitals, urgent update, post-handoff findings). */
  lastEmtUpdateAt: number | null;
  /**
   * The caller's phone: true = smartphone (opened the SMS live link), false = basic / keypad phone
   * (voice-only coaching, spoken ETAs), null = not known yet.
   */
  smartphone: boolean | null;
  /** EMT scene / injury photos for the ER (max 4 per case), synced live. */
  scenePhotos: ScenePhoto[];
  /** On-duty ER doctor's decisions: accept, divert / refer. */
  erDecision: ErDecision;
  /** ER pre-alert - set manually by the EMT or automatically by the reducer. */
  erAlert: ErAlert | null;
  /** EMT gear-prep items ticked ready (by tap or voice), synced across tabs. */
  gearReady: string[];
  /** Gear actually used on the patient (Applied / Administered) with the time - shown on the ER. */
  gearApplied: GearApplied[];
  /** The pre-alerted ER referred the patient on (Refer Patient) and the referral email. */
  referral: Referral | null;
  /** Door-to targets (from the ER pre-alert): marked Ready / Done by tap or voice. */
  doorTargets: Partial<Record<DoorTargetId, DoorTargetState>>;
  /** Doctor's Hub: treatment orders from the specialists (numbers only as they said them). */
  specialistOrders: SpecialistOrder[];
  /** Doctor's Hub: contraindications / do-not-give warnings. */
  doNotGive: DoNotGive[];
  /** ER -> Doctor's Hub case bundle (Send Report to Doctor's Hub). */
  hubReport: HubReport | null;
  /** The Doctor's Hub WhatsApp group thread. */
  hubMessages: HubMessage[];
  /** ER hospital-readiness item ids ticked ready (by tap or voice), synced across tabs. */
  erReady: string[];
  /** When CPR ended because breathing came back (the not-breathing badge clears; the history stays). */
  cprEndedAt: number | null;
  /** A landmark the caller said (spoken-location fallback when there is no GPS / pin). */
  spokenLocation: SpokenLocation | null;
  /** Best location source right now (kept by the reducer from gps / whatsapp / spokenLocation). */
  locationSource: LocationSource | null;
  /** Trauma cues from the bystander call - shown on EMT, ER and the Hub, even with zero photos. */
  voiceIndicators: VoiceTraumaIndicator[];
  /** Demo ▾ → Simulate Fallback switches (shared so one flip reaches all four screens). */
  demoFallbacks: DemoFallbacks;
  /** CPR paused by the caller ("बंद कर दीजिए CPR"): the count is stopped, Resume CPR is offered. */
  cprPausedAt: number | null;
  /** Bystander call language: Hindi by default; English only when the caller asks (reset per call). */
  bystanderLang: 'hi' | 'en';
  /** Caller's name for the records - asked first, never blocking care (null = not given yet). */
  callerName: CallerName | null;
  /**
   * When the scene location was locked (spoken landmark or the live link's pin). The 108 unit is
   * dispatched only then - never "ambulance on its way" before anyone knows where to send it.
   */
  locationLockedAt: number | null;
  locationLockSource: LockSource | null;
  /** The bystander ended the 108 call (End on the keypad): the case stays live on EMT / ER / Hub. */
  callEndedAt: number | null;
  transcript: TranscriptEntry[];
  updatedAt: number;
}

export type HandoffBy = 'bystander' | 'emt';

export interface Diversion {
  from: string;
  to: string;
  at: number;
  reason: string;
}

export interface ErDecision {
  /** Set when the receiving hospital's on-duty doctor accepts (ER bay locked). */
  acceptedAt: number | null;
  acceptedHospitalId: string | null;
  diversions: Diversion[];
}

export interface AlertCall {
  at: number;
  mode: 'twilio' | 'simulated';
  trigger: 'auto' | 'manual' | 'fallback';
}

export interface ErAlert {
  sentAt: number;
  mode: 'manual' | 'auto';
  reasons: string[];
  /** Estimated arrival at the trauma bay. */
  etaAt: number;
}

export interface Referral {
  /** Receiving hospital id. */
  to: string;
  /** Referring hospital id (the pre-alerted ER). */
  from: string;
  at: number;
  /** Referral email: 'sent' (email provider configured) or 'receipt' (logged instantly, zero-key). */
  email: { at: number; mode: 'sent' | 'receipt'; recipient: string } | null;
}

/** One specialist order (from a Doctor's Hub voice note, text or quick protocol chip). */
export interface SpecialistOrder {
  id: string;
  /** The hub message it came from. */
  noteId: string;
  /** "Dr. Arvind Nair · Neurosurgery". */
  by: string;
  specialistId: string;
  at: number;
  /** Parsed order line: "Mannitol 20% IV — 20–30 drops/min". */
  text: string;
  /** Drug / measure key for conflict checks ("mannitol", "head_elevation"...). */
  key: string;
  status: 'new' | 'acknowledged' | 'started' | 'superseded' | 'conflict';
  ackAt?: number;
  startedAt?: number;
  /** Order id it conflicts with (different dose of the same drug, or a do-not-give). */
  conflictWith?: string;
  /** Clinical caution shown next to the order (never blocks it): "BP 100/70 after CPR — confirm". */
  caution?: string;
}

export interface DoNotGive {
  id: string;
  noteId: string;
  by: string;
  at: number;
  /** "NO hypotonic fluids (D5W)". */
  text: string;
  key: string;
  /** When the EMT acknowledged it ("orders acknowledged" covers the warnings too). */
  ackAt?: number;
}

/** The live case bundle the ER escalates to the specialists. */
export interface HubReport {
  sentAt: number;
  caseId: string | null;
  triage: TriageLevel;
  /** Live ETA to the receiving hospital (minutes). */
  etaMins: number | null;
  destination: string;
  vitals: string;
  gcs: number | null;
  flags: string[];
  gearApplied: string[];
  photos: number;
  /** Videos the caller sent from the live link. */
  videos?: number;
  /** "Rahul" / "Anonymous (Good Samaritan)" / "Not given". */
  caller?: string;
  /** Locked scene location and how it was known. */
  location?: string;
  readinessGaps: string[];
  /** Bystander first-aid steps that could not be done ("Bleeding pressure not applied — no cloth on scene"). */
  bystanderGaps?: string[];
  /** Trauma cues the bystander reported on the 108 call ("Reported: … → Suspected …"). */
  voiceIndicators?: string[];
  /** The agent's 1-2 sentence spoken brief to the specialists. */
  brief: string;
}

export interface HubMessage {
  id: string;
  at: number;
  from: 'agent' | 'specialist' | 'er' | 'system';
  /** Specialist label ("Dr. Arvind Nair · Neurosurgery") or "ER Trauma Bay". */
  by?: string;
  specialistId?: string;
  /** voice = a voice note (transcript shown), report = the case card, orders = sent orders card. */
  kind: 'text' | 'voice' | 'report' | 'orders';
  text: string;
  orderIds?: string[];
  /** Orders card: the specialist note it confirms (its do-not-give items). */
  noteId?: string;
}

export type DoorTargetId = 'triage' | 'ct' | 'ot';
export interface DoorTargetState {
  readyAt?: number;
  doneAt?: number;
}

/** A pre-hospital intervention: kit item applied to the patient, and when. */
export interface GearApplied {
  item: string;
  at: number;
}

// ---------- Per-tab UI state (never synced) ----------
export type View = 'bystander' | 'emt' | 'er' | 'hub';
export type DemoName = 'bleeding_biker' | 'cpr_mode' | 'noisy_highway';

export interface LocalState {
  view: View;
  simulateBlurry: boolean;
  simulateOffline: boolean;
  online: boolean;
  queued: number;
  demo: DemoName | null;
  /** Auto High-Noise Mode: ambient noise above the floor for 3+ s (road-noise meter). */
  highNoise: boolean;
  /** "Road Noise Test" toggle - forces High-Noise Mode for live demos. */
  noiseTest: boolean;
  /** `alertCall.at` of the crew dispatch alert this tab already played / dismissed. */
  dismissedCallAt: number | null;
  /** Bystander: the 108 call-back is ringing (after Reset Demo) until answered or declined. */
  incomingCall: boolean;
  /** Bystander dialect (मानक हिंदी / बुंदेली). */
  dialect: Dialect;
  /** Eval Inspector overlay open (engineering verification layer; all clinical audio stopped). */
  inspector: boolean;
  /** Live 108 tracker overlay (?view=track). Unlike the inspector it keeps the screen's audio running. */
  tracker: boolean;
  /** Doctor's Hub activity this tab has seen (unread badge). */
  hubSeenAt?: number;
  /** Doctor's Hub: who the presenter is replying as (specialist id). */
  hubSpecialist?: string;
  /** Hospitals the ER assistant just read out after "look for nearby hospitals" (first = "divert" target). */
  erOptions: { ids: string[]; at: number } | null;
}

/** One-tap fallback chips shown in High-Noise Mode. */
export type NoiseChip = 'not_breathing' | 'bleeding' | 'arrived';
