import type { DemoFallbacks } from '../demo/fallbackSwitches';
import type {
  AlertCall,
  SpokenLocation,
  VoiceTraumaIndicator,
  Breathing,
  DoorTargetId,
  HubMessage,
  HubReport,
  FirstAidStep,
  Flag,
  GpsFix,
  GpsSource,
  LockSource,
  HandoffBy,
  NewMessage,
  PendingQuestion,
  ScenePhotoTag,
  Phase,
  AbcdeLetter,
  Trend,
  TrendKey,
  TranscriptEntry,
  VitalsValues,
} from '../types';
import type { IncomingNote } from '../logic/orders';

/**
 * Shared actions are pure data. Every tab runs the same reducer on the same
 * actions, so state converges without a server. `id` de-duplicates, `at` is
 * the wall-clock time stamped once by the originating tab.
 */
export type SharedActionBody =
  | { type: 'RESET' }
  | { type: 'START'; caseId: string }
  /** silent: no location pin message (Demo "Force No GPS": the approximate corridor, nothing shared). */
  | { type: 'SET_GPS'; gps: Omit<GpsFix, 'ts'>; messageId: string; silent?: boolean }
  | { type: 'SET_SPOKEN_LOCATION'; location: Omit<SpokenLocation, 'at'> }
  | { type: 'SET_CPR_PAUSED'; paused: boolean }
  | { type: 'SET_BYSTANDER_LANG'; lang: 'hi' | 'en' }
  | { type: 'ADD_VOICE_INDICATORS'; indicators: Omit<VoiceTraumaIndicator, 'at'>[] }
  | { type: 'SET_DEMO_FALLBACKS'; fallbacks: DemoFallbacks }
  | { type: 'ADD_MESSAGE'; message: NewMessage }
  | { type: 'ADD_FLAGS'; flags: Flag[] }
  | { type: 'SET_STEPS'; steps: FirstAidStep[]; index: number }
  | { type: 'SET_STEP_INDEX'; index: number }
  | { type: 'STEP_GIVEN'; step: { id: string; roman: string; en: string } }
  /** A coached step: done, or the bystander could not do it (synced to the EMT as a gap). */
  | { type: 'SET_BYSTANDER_STEP'; stepId: string; status: 'done' | 'unable'; label: string; reason?: string }
  | { type: 'SET_PHASE'; phase: Phase }
  | { type: 'SET_BREATHING'; value: Breathing }
  /** EMT gear prep: tick / untick items (tap or voice). */
  | { type: 'SET_GEAR_READY'; items: string[]; ready: boolean }
  | { type: 'APPLY_GEAR'; items: string[]; applied: boolean }
  | { type: 'REFER_PATIENT'; to: string }
  | { type: 'REFERRAL_EMAIL'; mode: 'sent' | 'receipt'; recipient: string }
  | { type: 'SET_DOOR_TARGET'; target: DoorTargetId; status: 'ready' | 'done' | 'clear' }
  | { type: 'SEND_HUB_REPORT'; report: Omit<HubReport, 'sentAt'> }
  | { type: 'HUB_MESSAGE'; message: Omit<HubMessage, 'at'> }
  | { type: 'ADD_SPECIALIST_NOTE'; note: Omit<IncomingNote, 'at'> }
  | { type: 'ORDER_STATUS'; ids: string[] | null; status: 'acknowledged' | 'started' }
  /** ER hospital readiness: tick / untick checklist item ids (tap or voice). */
  | { type: 'SET_ER_READY'; ids: string[]; ready: boolean }
  | { type: 'SET_PENDING_QUESTION'; question: PendingQuestion }
  | { type: 'SET_NOISE'; active: boolean }
  | { type: 'ADD_TRANSCRIPT'; entry: Omit<TranscriptEntry, 'ts'> }
  | { type: 'SET_PENDING_VITALS'; values: VitalsValues; readback: string }
  | { type: 'CONFIRM_VITALS' }
  | { type: 'DISCARD_PENDING_VITALS' }
  | { type: 'SET_WALKING'; value: boolean }
  | { type: 'SET_ARRIVED' }
  | { type: 'HANDOFF'; by: HandoffBy }
  | { type: 'ALERT_CALL'; mode: AlertCall['mode']; trigger: AlertCall['trigger'] }
  | { type: 'ACCEPT_PATIENT' }
  | { type: 'DIVERT'; to: string; reason: string }
  | { type: 'SEND_ER_ALERT' }
  /** Hands-free instant save (trend updates): no read-back step; "undo" restores the previous values. */
  | { type: 'SAVE_VITALS'; values: VitalsValues; trend?: { key: TrendKey; trend: Trend } }
  | { type: 'UNDO_VITALS' }
  | { type: 'SET_ABCDE_NOTES'; notes: Partial<Record<AbcdeLetter, string>> }
  | { type: 'ER_UPDATE'; text: string; critical: boolean }
  | { type: 'SET_ETA'; deltaMs: number }
  /** Simulated 108 unit leaves its base for the accident site. */
  | { type: 'DISPATCH_AMBULANCE' }
  /** Recompute the unit's position / legs at this action's time (idempotent, any tab may send it). */
  | { type: 'UPDATE_AMBULANCE_POS' }
  /** Demo playback: 0 = pause, 1 = real time, 10 = fast-forward. */
  | { type: 'SET_AMBULANCE_RATE'; rate: number }
  /** The caller's phone: opened the SMS live link (true) or a basic / keypad phone (false). */
  | { type: 'SET_SMARTPHONE'; available: boolean }
  /** Caller's name for the records, or anonymous (declined - Section 134A). */
  | { type: 'SET_CALLER_NAME'; name: string | null; anonymous: boolean }
  /**
   * Scene location locked (a spoken landmark, or the pin from the live link): the 108 unit is
   * dispatched in the same step, its ETA counted from now.
   */
  | { type: 'LOCK_LOCATION'; source: LockSource; text: string; quote?: string; gps?: { lat: number; lng: number; accuracy: number | null; source: GpsSource }; messageId?: string }
  /** The bystander ended (true) or reconnected (false) the 108 call; the case stays live. */
  | { type: 'SET_CALL_ENDED'; ended: boolean }
  /** EMT scene / injury photo for the ER (capped, idempotent by id). */
  | { type: 'ADD_SCENE_PHOTO'; photo: { id: string; tag: ScenePhotoTag; dataUrl: string } }
  /** `photoId`, not `id`: every synced action already carries its own `id` for de-duplication. */
  | { type: 'REMOVE_SCENE_PHOTO'; photoId: string };

export type SharedAction = SharedActionBody & { id: string; at: number };
