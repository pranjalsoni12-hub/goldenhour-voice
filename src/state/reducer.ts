import { hospitalById } from '../data/hospitals';
import { mergeOrders } from '../logic/orders';
import { LINES } from '../logic/firstAid';
import { destinationOf } from '../logic/referral';
import { isScenePhotoDataUrl, SCENE_PHOTO_CAP } from '../logic/scenePhotos';
import { advanceAmbulance, dispatchAmbulance, needsMilestone, pickUp, retarget, setAmbulanceRate, UNIT_LABEL } from '../logic/telemetry';
import { erAlertReasons, shouldAutoAlert } from '../logic/triage';
import { NO_FALLBACKS } from '../demo/fallbackSwitches';
import type { ChatMessage, HandoffBy, LocationSource, SharedState, TranscriptEntry, HubMessage, HubReport } from '../types';
import type { SharedAction } from './actions';

/** Default transport estimate shown on the ER banner until the EMT adjusts it. */
export const DEFAULT_ETA_MS = 15 * 60_000;

export function createInitialState(): SharedState {
  return {
    caseId: null,
    started: false,
    crashTime: null,
    gps: null,
    messages: [],
    flags: [],
    steps: [],
    stepIndex: -1,
    stepStartedAt: null,
    stepsGiven: [],
    bystanderStepStatus: [],
    phase: 'idle',
    phaseStartedAt: null,
    breathing: 'unknown',
    pendingQuestion: null,
    noiseFallback: false,
    vitals: {},
    pendingVitals: {},
    readback: null,
    vitalsLog: [],
    trends: {},
    abcdeNotes: {},
    erUpdates: [],
    undoVitals: null,
    walking: false,
    arrivedAt: null,
    handoffAt: null,
    handoffBy: null,
    alertCall: null,
    destinationId: null,
    ambulance: null,
    lastEmtUpdateAt: null,
    smartphone: null,
    scenePhotos: [],
    erDecision: { acceptedAt: null, acceptedHospitalId: null, diversions: [] },
    erAlert: null,
    gearReady: [],
    gearApplied: [],
    referral: null,
    doorTargets: {},
    specialistOrders: [],
    doNotGive: [],
    hubReport: null,
    hubMessages: [],
    erReady: [],
    cprEndedAt: null,
    spokenLocation: null,
    locationSource: null,
    voiceIndicators: [],
    demoFallbacks: NO_FALLBACKS,
    cprPausedAt: null,
    bystanderLang: 'hi',
    callerName: null,
    locationLockedAt: null,
    locationLockSource: null,
    callEndedAt: null,
    transcript: [],
    updatedAt: 0,
  };
}

/**
 * Append a transcript entry in time order. Every tab runs the same reducer, but actions from two
 * tabs can arrive a few ms out of order (the EMT tab's spoken brief vs a bystander line); inserting
 * by timestamp keeps one identical, ordered transcript everywhere.
 */
export function addEntry(list: readonly TranscriptEntry[], entry: TranscriptEntry): TranscriptEntry[] {
  let at = list.length;
  while (at > 0 && list[at - 1].ts > entry.ts) at -= 1;
  return at === list.length ? [...list, entry] : [...list.slice(0, at), entry, ...list.slice(at)];
}

function transcriptFor(m: ChatMessage): TranscriptEntry | null {
  if (m.from === 'emt') return m.kind === 'photo' ? { speaker: 'emt', text: '[EMT photo]', ts: m.ts } : null;
  const speaker = m.from === 'bot' ? 'bot' : m.from === 'system' ? 'system' : 'bystander';
  // The assistant's lines to the bystander are tagged, so the EMT never reads them as replies
  // to the crew ("108 ambulance karib 2 minute..." sat between an EMT read-back and its confirm).
  if (m.kind === 'text' && m.text) return { speaker, text: m.text, en: m.subtitle, ts: m.ts, ...(speaker === 'bot' ? { call: true } : {}) };
  if (m.kind === 'photo') return { speaker, text: m.blurry ? '[Photo sent - blurry]' : '[Photo sent]', ts: m.ts };
  if (m.kind === 'video') return { speaker, text: `[Video sent${m.durationSec ? ` · 0:${String(Math.round(m.durationSec)).padStart(2, '0')}` : ''}]`, ts: m.ts };
  if (m.kind === 'gps') return { speaker, text: `[GPS pin ${m.lat?.toFixed(5)}, ${m.lng?.toFixed(5)}]`, ts: m.ts };
  return null;
}

/**
 * Best location source: device GPS -> the live-link pin (the corridor pin shared from the SMS
 * link) -> a landmark the caller said -> the approximate corridor.
 */
export function locationSourceOf(s: Pick<SharedState, 'started' | 'gps' | 'spokenLocation' | 'smartphone'>): LocationSource | null {
  if (!s.started) return null;
  const src = s.gps?.source;
  if (src === 'device') return 'gps';
  if (src === 'demo') return 'link_pin';
  if (s.spokenLocation) return 'spoken_landmark';
  return 'corridor_approx';
}

/** The simulated 108 unit leaves its base now (once per case), with its live tracking card. */
function dispatched(s: SharedState, at: number): SharedState {
  if (!s.started || s.ambulance) return s;
  const card: ChatMessage = {
    id: `amb-${s.caseId ?? 'case'}`,
    from: 'system',
    kind: 'ambulance',
    text: `🚑 108 एम्बुलेंस रवाना · ${UNIT_LABEL}`,
    subtitle: `108 ambulance dispatched · ${UNIT_LABEL}`,
    ts: at,
  };
  return {
    ...s,
    ambulance: dispatchAmbulance(at, destinationOf(s).id),
    messages: [...s.messages, card],
    transcript: addEntry(s.transcript, { speaker: 'system', text: `108 ambulance dispatched (${UNIT_LABEL})`, ts: at }),
  };
}

function apply(s: SharedState, a: SharedAction): SharedState {
  switch (a.type) {
    case 'RESET':
      return createInitialState();

    case 'START':
      // The Demo fallback switches survive a new case (set them, then start); RESET clears them.
      // Force Basic Phone answers the WhatsApp question up front.
      return {
        ...createInitialState(),
        caseId: a.caseId,
        started: true,
        crashTime: a.at,
        phase: 'intake',
        phaseStartedAt: a.at,
        demoFallbacks: s.demoFallbacks ?? NO_FALLBACKS,
        ...(s.demoFallbacks?.basicPhone ? { smartphone: false } : {}),
      };

    case 'SET_DEMO_FALLBACKS': {
      const f = a.fallbacks;
      // Force Basic Phone applies at once, mid-call too (the WhatsApp card collapses to the pill).
      const basic = f.basicPhone && s.started && s.smartphone !== false ? { smartphone: false } : {};
      return { ...s, demoFallbacks: { ...f }, ...basic };
    }

    case 'SET_CPR_PAUSED':
      return s.phase === 'cpr' || !a.paused ? { ...s, cprPausedAt: a.paused ? a.at : null } : s;

    case 'SET_BYSTANDER_LANG':
      return s.bystanderLang === a.lang ? s : { ...s, bystanderLang: a.lang };

    case 'SET_SPOKEN_LOCATION':
      return s.spokenLocation ? s : { ...s, spokenLocation: { ...a.location, at: a.at } };

    case 'ADD_VOICE_INDICATORS': {
      const have = new Set((s.voiceIndicators ?? []).map((v) => v.id));
      const add = a.indicators.filter((v) => !have.has(v.id)).map((v) => ({ ...v, at: a.at }));
      return add.length ? { ...s, voiceIndicators: [...(s.voiceIndicators ?? []), ...add] } : s;
    }

    case 'SET_GPS': {
      const msg: ChatMessage = {
        id: a.messageId,
        from: 'bystander',
        kind: 'gps',
        lat: a.gps.lat,
        lng: a.gps.lng,
        gpsSource: a.gps.source,
        ts: a.at,
      };
      if (a.silent) return { ...s, gps: { ...a.gps, ts: a.at } };
      const t = transcriptFor(msg);
      return { ...s, gps: { ...a.gps, ts: a.at }, messages: [...s.messages, msg], transcript: t ? addEntry(s.transcript, t) : s.transcript };
    }

    case 'ADD_MESSAGE': {
      const msg: ChatMessage = { ...a.message, ts: a.at };
      const t = transcriptFor(msg);
      return { ...s, messages: [...s.messages, msg], transcript: t ? addEntry(s.transcript, t) : s.transcript };
    }

    case 'ADD_FLAGS': {
      // Re-arrest: "not breathing" after breathing came back replaces "breathing back after CPR"
      // everywhere (EMT brief, ER, Hub) - a stale "Breathing: YES" misled a live test.
      const rearrest = a.flags.includes('not_breathing') && s.flags.includes('breathing_restored');
      const base = rearrest ? s.flags.filter((f) => f !== 'breathing_restored') : s.flags;
      const add = a.flags.filter((f) => !base.includes(f));
      return add.length || rearrest ? { ...s, flags: [...base, ...add] } : s;
    }

    case 'SET_STEPS':
      return {
        ...s,
        steps: a.steps,
        stepIndex: a.index,
        stepStartedAt: a.at,
        phase: 'steps',
        phaseStartedAt: s.phase === 'steps' ? s.phaseStartedAt : a.at,
      };

    case 'SET_STEP_INDEX':
      return { ...s, stepIndex: a.index, stepStartedAt: a.at };

    case 'STEP_GIVEN':
      return { ...s, stepsGiven: [...s.stepsGiven, { ...a.step, ts: a.at }] };

    case 'SET_BYSTANDER_STEP': {
      const rest = (s.bystanderStepStatus ?? []).filter((x) => x.stepId !== a.stepId);
      return { ...s, bystanderStepStatus: [...rest, { stepId: a.stepId, status: a.status, label: a.label, ...(a.reason ? { reason: a.reason } : {}), at: a.at }] };
    }

    case 'SET_PHASE':
      return {
        ...s,
        phase: a.phase,
        phaseStartedAt: a.phase === s.phase ? s.phaseStartedAt : a.at,
        stepStartedAt: a.phase === 'steps' ? s.stepStartedAt : null,
        // Leaving CPR (breathing back, handoff) ends any pause; a new CPR round starts unpaused.
        cprPausedAt: a.phase === s.phase ? s.cprPausedAt : null,
      };

    case 'SET_BREATHING':
      // Breathing came back during CPR: "Not breathing" becomes "Breathing back after CPR"
      // everywhere (badges, ER, readiness, referral) - still RED; cprEndedAt keeps the time.
      if (a.value === 'yes' && (s.phase === 'cpr' || s.flags.includes('not_breathing')))
        return {
          ...s,
          breathing: 'yes',
          flags: [...s.flags.filter((f) => f !== 'not_breathing' && f !== 'breathing_restored'), 'breathing_restored'],
          cprEndedAt: s.phase === 'cpr' || s.cprEndedAt === null ? a.at : s.cprEndedAt,
        };
      if (a.value === 'no' && s.flags.includes('breathing_restored'))
        return { ...s, breathing: 'no', flags: [...s.flags.filter((f) => f !== 'breathing_restored' && f !== 'not_breathing'), 'not_breathing'] };
      return { ...s, breathing: a.value };

    case 'SET_GEAR_READY': {
      const set = new Set(s.gearReady);
      for (const item of a.items) {
        if (a.ready) set.add(item);
        else set.delete(item);
      }
      return { ...s, gearReady: [...set] };
    }

    case 'APPLY_GEAR': {
      if (!a.applied) return { ...s, gearApplied: s.gearApplied.filter((g) => !a.items.includes(g.item)) };
      const have = new Set(s.gearApplied.map((g) => g.item));
      const added = a.items.filter((item) => !have.has(item)).map((item) => ({ item, at: a.at }));
      return added.length ? { ...s, gearApplied: [...s.gearApplied, ...added] } : s;
    }

    case 'SET_ER_READY': {
      const set = new Set(s.erReady);
      for (const id of a.ids) {
        if (a.ready) set.add(id);
        else set.delete(id);
      }
      return { ...s, erReady: [...set] };
    }

    case 'SET_PENDING_QUESTION':
      return { ...s, pendingQuestion: a.question };

    case 'SET_NOISE':
      return { ...s, noiseFallback: a.active };

    case 'ADD_TRANSCRIPT':
      return { ...s, transcript: addEntry(s.transcript, { ...a.entry, ts: a.at }) };

    case 'SET_PENDING_VITALS':
      return { ...s, pendingVitals: { ...s.pendingVitals, ...a.values }, readback: a.readback };

    case 'CONFIRM_VITALS': {
      if (!Object.keys(s.pendingVitals).length) return s;
      // A newer plain reading supersedes an earlier spoken trend on the same vital.
      const trends = { ...s.trends };
      for (const k of ['spo2', 'sbp', 'hr', 'rr'] as const) if (s.pendingVitals[k] !== undefined) delete trends[k];
      return {
        ...s,
        trends,
        vitals: { ...s.vitals, ...s.pendingVitals },
        pendingVitals: {},
        readback: null,
        vitalsLog: [...s.vitalsLog, { ts: a.at, values: s.pendingVitals }],
      };
    }

    case 'SAVE_VITALS': {
      if (!s.started || !Object.keys(a.values).length) return s;
      const trends = a.trend ? { ...s.trends, [a.trend.key]: a.trend.trend } : s.trends;
      return {
        ...s,
        undoVitals: { vitals: s.vitals, trends: s.trends },
        vitals: { ...s.vitals, ...a.values },
        trends,
        vitalsLog: [...s.vitalsLog, { ts: a.at, values: a.values }],
      };
    }

    case 'UNDO_VITALS':
      if (!s.undoVitals) return s;
      return {
        ...s,
        vitals: s.undoVitals.vitals,
        trends: s.undoVitals.trends,
        undoVitals: null,
        vitalsLog: [...s.vitalsLog, { ts: a.at, values: s.undoVitals.vitals }],
      };

    case 'SET_ABCDE_NOTES': {
      if (!s.started) return s;
      const notes = { ...s.abcdeNotes };
      for (const [k, v] of Object.entries(a.notes) as Array<[keyof typeof notes, string]>) {
        const parts = new Set([...(notes[k] ?? '').split(' · ').filter(Boolean), v]);
        notes[k] = [...parts].join(' · ');
      }
      return { ...s, abcdeNotes: notes };
    }

    case 'ER_UPDATE': {
      if (!s.started) return s;
      const next = { ...s, erUpdates: [...s.erUpdates, { id: a.id, at: a.at, text: a.text, critical: a.critical }] };
      if (!a.critical || s.erAlert) return next;
      // A critical change from the ambulance alerts the trauma bay at once.
      return { ...next, erAlert: { sentAt: a.at, mode: 'auto', reasons: [`EMT: ${a.text}`, ...erAlertReasons(s)], etaAt: a.at + DEFAULT_ETA_MS } };
    }

    case 'DISCARD_PENDING_VITALS':
      return { ...s, pendingVitals: {}, readback: null };

    case 'SET_WALKING':
      return { ...s, walking: a.value };

    case 'SET_ARRIVED':
      // Arrival confirmed by the EMT also completes the bystander handoff (and the pickup).
      return s.arrivedAt ? s : withPickup(withHandoff({ ...s, arrivedAt: a.at }, a.at, 'emt'), a.at);

    case 'HANDOFF':
      return withPickup(withHandoff(s, a.at, a.by), a.at);

    case 'DISPATCH_AMBULANCE':
      return dispatched(s, a.at);

    case 'LOCK_LOCATION': {
      if (!s.started || s.locationLockedAt !== null) return s;
      let next: SharedState = { ...s, locationLockedAt: a.at, locationLockSource: a.source };
      if (a.source === 'spoken_landmark' && !next.spokenLocation) {
        next = { ...next, spokenLocation: { text: a.text, quote: a.quote ?? a.text, at: a.at } };
      }
      if (a.gps) {
        const msg: ChatMessage = { id: a.messageId ?? `gps-${s.caseId ?? 'case'}`, from: 'bystander', kind: 'gps', lat: a.gps.lat, lng: a.gps.lng, gpsSource: a.gps.source, ts: a.at };
        const t = transcriptFor(msg);
        next = { ...next, gps: { ...a.gps, ts: a.at }, messages: [...next.messages, msg], transcript: t ? addEntry(next.transcript, t) : next.transcript };
      }
      next = {
        ...next,
        transcript: addEntry(next.transcript, { speaker: 'system', text: `Location locked (${a.source === 'link_pin' ? 'live link pin' : 'spoken landmark'}): ${a.text}`, ts: a.at }),
      };
      // Only now is the 108 unit dispatched - its ETA counts from the lock.
      return dispatched(next, a.at);
    }

    case 'SET_CALLER_NAME': {
      if (!s.started) return s;
      const name = a.anonymous ? null : a.name?.trim() || null;
      if (!name && !a.anonymous) return s;
      if (s.callerName && s.callerName.name === name && s.callerName.anonymous === a.anonymous) return s;
      const label = name ?? 'Anonymous (Good Samaritan)';
      return {
        ...s,
        callerName: { name, anonymous: a.anonymous, at: a.at },
        transcript: addEntry(s.transcript, { speaker: 'system', text: `Caller: ${label}`, ts: a.at }),
      };
    }

    case 'SET_CALL_ENDED':
      if (!s.started) return s;
      return a.ended ? (s.callEndedAt ? s : { ...s, callEndedAt: a.at }) : s.callEndedAt ? { ...s, callEndedAt: null } : s;

    case 'SET_SMARTPHONE':
      if (!s.started || s.handoffAt !== null || s.smartphone === a.available) return s;
      return {
        ...s,
        smartphone: a.available,
        transcript: [
          ...s.transcript,
          { speaker: 'system', text: a.available ? 'Caller opened the SMS live link (smartphone)' : 'Caller on a basic phone (voice-only call)', ts: a.at },
        ],
      };

    case 'ADD_SCENE_PHOTO': {
      const p = a.photo;
      // Capped (the earliest evidence is kept), idempotent across tabs, images only.
      if (!s.started || s.scenePhotos.length >= SCENE_PHOTO_CAP || s.scenePhotos.some((x) => x.id === p.id)) return s;
      if ((p.tag !== 'scene' && p.tag !== 'injury') || !isScenePhotoDataUrl(p.dataUrl)) return s;
      return {
        ...s,
        scenePhotos: [...s.scenePhotos, { id: p.id, tag: p.tag, dataUrl: p.dataUrl, capturedAt: a.at }],
        transcript: addEntry(s.transcript, { speaker: 'emt', text: `[EMT ${p.tag} photo]`, ts: a.at }),
      };
    }

    case 'REMOVE_SCENE_PHOTO': {
      const gone = s.scenePhotos.find((x) => x.id === a.photoId);
      if (!gone) return s;
      return {
        ...s,
        scenePhotos: s.scenePhotos.filter((x) => x.id !== a.photoId),
        transcript: addEntry(s.transcript, { speaker: 'emt', text: `[EMT ${gone.tag} photo removed]`, ts: a.at }),
      };
    }

    case 'UPDATE_AMBULANCE_POS':
      // Idempotent: the position is derived from the anchor, so stale or repeated updates are no-ops.
      if (!s.ambulance || a.at <= s.ambulance.updatedAt) return s;
      return { ...s, ambulance: advanceAmbulance(s.ambulance, a.at) };

    case 'SET_AMBULANCE_RATE':
      if (!s.ambulance || s.ambulance.rate === a.rate) return s;
      return { ...s, ambulance: setAmbulanceRate(s.ambulance, a.rate, Math.max(a.at, s.ambulance.updatedAt)) };

    case 'ACCEPT_PATIENT': {
      // The receiving hospital's on-duty doctor accepts: ER bay locked, ambulance status -> accepted.
      const dest = destinationOf(s);
      if (!s.started || s.erDecision.acceptedHospitalId === dest.id) return s;
      return {
        ...s,
        ambulance: s.ambulance ? advanceAmbulance(s.ambulance, Math.max(a.at, s.ambulance.updatedAt)) : null,
        erDecision: { ...s.erDecision, acceptedAt: a.at, acceptedHospitalId: dest.id },
        transcript: addEntry(s.transcript, { speaker: 'system', text: `ER accepted at ${dest.name} · bay locked (${dest.onDutyDoctor})`, ts: a.at }),
      };
    }

    case 'DIVERT': {
      // 1-tap divert / refer: new destination gets the full brief; logged on the shared timeline.
      const from = destinationOf(s);
      const to = hospitalById(a.to);
      if (!s.started || !to || to.id === from.id) return s;
      return {
        ...s,
        destinationId: to.id,
        ambulance: s.ambulance ? retarget(s.ambulance, to.id, Math.max(a.at, s.ambulance.updatedAt)) : null,
        erDecision: {
          acceptedAt: null,
          acceptedHospitalId: null,
          diversions: [...s.erDecision.diversions, { from: from.id, to: to.id, at: a.at, reason: a.reason }],
        },
        erAlert: s.erAlert ? { ...s.erAlert, etaAt: a.at + to.etaMins * 60_000 } : s.erAlert,
        // A referral to somewhere else no longer stands once the destination changes again.
        referral: s.referral && s.referral.to === to.id ? s.referral : null,
        transcript: addEntry(s.transcript, { speaker: 'system', text: `Diverted ${from.name} -> ${to.name}: ${a.reason}`, ts: a.at }),
      };
    }

    case 'REFER_PATIENT': {
      // The pre-alerted ER refers the patient on: the referring side of a diversion.
      const to = hospitalById(a.to);
      const home = hospitalById(s.erDecision.diversions[0]?.from ?? s.destinationId) ?? destinationOf(s);
      if (!s.started || !to || to.id === home.id || s.referral?.to === to.id) return s;
      return {
        ...s,
        referral: { to: to.id, from: home.id, at: a.at, email: null },
        transcript: addEntry(s.transcript, { speaker: 'system', text: `Referred by ${home.name} to ${to.name}`, ts: a.at }),
      };
    }

    case 'REFERRAL_EMAIL': {
      if (!s.referral) return s;
      const to = hospitalById(s.referral.to);
      return {
        ...s,
        referral: { ...s.referral, email: { at: a.at, mode: a.mode, recipient: a.recipient } },
        transcript: addEntry(s.transcript, {
          speaker: 'system',
          text: `Referral email ${a.mode === 'sent' ? 'sent' : 'logged (receipt)'} to ${to?.name ?? s.referral.to} ER desk`,
          ts: a.at,
        }),
      };
    }

    case 'SEND_HUB_REPORT': {
      if (!s.started) return s;
      const report: HubReport = { ...a.report, sentAt: a.at };
      // The case card and the agent's spoken brief, posted in the group at once (every tab).
      const card: HubMessage = { id: `${a.id}-card`, at: a.at, from: 'er', by: 'ER Trauma Bay', kind: 'report', text: report.brief };
      const brief: HubMessage = { id: `${a.id}-brief`, at: a.at + 1, from: 'agent', kind: 'text', text: report.brief };
      return {
        ...s,
        hubReport: report,
        hubMessages: [...s.hubMessages, card, brief].slice(-60),
        transcript: addEntry(s.transcript, { speaker: 'system', text: "Report sent to the Doctor's Hub", ts: a.at }),
      };
    }

    case 'HUB_MESSAGE':
      if (!s.started) return s;
      return { ...s, hubMessages: [...s.hubMessages, { ...a.message, at: a.at }].slice(-60) };

    case 'ADD_SPECIALIST_NOTE': {
      if (!s.started) return s;
      const merged = mergeOrders(s.specialistOrders, s.doNotGive, { ...a.note, at: a.at });
      return {
        ...s,
        specialistOrders: merged.orders,
        doNotGive: merged.dont,
        transcript: addEntry(s.transcript, {
          speaker: 'system',
          text: `Specialist orders (${a.note.by}): ${[...a.note.orders.map((o) => o.text), ...a.note.dont.map((d) => d.text)].join('; ')}`,
          ts: a.at,
        }),
      };
    }

    case 'ORDER_STATUS': {
      const ids = a.ids;
      let changed = false;
      const orders = s.specialistOrders.map((o) => {
        if ((ids && !ids.includes(o.id)) || o.status === 'superseded' || o.status === 'conflict') return o;
        if (a.status === 'acknowledged' && o.status === 'new') return (changed = true), { ...o, status: 'acknowledged' as const, ackAt: a.at };
        if (a.status === 'started' && o.status !== 'started') return (changed = true), { ...o, status: 'started' as const, ackAt: o.ackAt ?? a.at, startedAt: a.at };
        return o;
      });
      // "Orders acknowledged" (all) also acknowledges the do-not-give warnings.
      let dont = s.doNotGive;
      if (ids === null && s.doNotGive.some((d) => !d.ackAt)) {
        dont = s.doNotGive.map((d) => (d.ackAt ? d : { ...d, ackAt: a.at }));
        changed = true;
      }
      return changed ? { ...s, specialistOrders: orders, doNotGive: dont } : s;
    }

    case 'SET_DOOR_TARGET': {
      const prev = s.doorTargets[a.target] ?? {};
      const next = a.status === 'clear' ? {} : a.status === 'ready' ? { ...prev, readyAt: prev.readyAt ?? a.at } : { ...prev, readyAt: prev.readyAt ?? a.at, doneAt: prev.doneAt ?? a.at };
      return { ...s, doorTargets: { ...s.doorTargets, [a.target]: next } };
    }

    case 'ALERT_CALL':
      // One automatic call per case; a manual "Start Live Call" or a Twilio failure fallback may repeat it.
      if (!s.started || (a.trigger === 'auto' && s.alertCall)) return s;
      return { ...s, alertCall: { at: a.at, mode: a.mode, trigger: a.trigger } };

    case 'SEND_ER_ALERT':
      if (!s.started || s.erAlert) return s;
      return {
        ...s,
        erAlert: { sentAt: a.at, mode: 'manual', reasons: ['Manual pre-alert by EMT', ...erAlertReasons(s)], etaAt: etaAtFor(s, a.at) },
      };

    case 'SET_ETA':
      // With live telemetry the ETA comes from the ambulance position, not a manual estimate.
      if (!s.erAlert || s.ambulance) return s;
      return { ...s, erAlert: { ...s.erAlert, etaAt: Math.max(a.at, s.erAlert.etaAt + a.deltaMs) } };

    default:
      return s;
  }
}

/**
 * Lock the case into the terminal handoff state. The closing bot line is appended here
 * (deterministic id), so every tab shows exactly one copy whichever tab triggered it.
 */
function withHandoff(s: SharedState, at: number, by: HandoffBy): SharedState {
  if (!s.started || s.handoffAt !== null) return s;
  const msg: ChatMessage = {
    id: `handoff-${s.caseId ?? 'case'}`,
    from: 'bot',
    kind: 'text',
    text: LINES.handoffClose.roman,
    subtitle: LINES.handoffClose.en,
    lineKey: 'LINES.handoffClose',
    ts: at,
  };
  const t = transcriptFor(msg);
  return {
    ...s,
    handoffAt: at,
    handoffBy: by,
    noiseFallback: false,
    pendingQuestion: null,
    messages: [...s.messages, msg],
    transcript: t ? addEntry(s.transcript, t) : s.transcript,
  };
}

/** The crew has the patient: the simulated unit leaves the accident site for the hospital. */
function withPickup(s: SharedState, at: number): SharedState {
  if (!s.ambulance || s.ambulance.leg === 'hospital' || s.handoffAt === null) return s;
  return { ...s, ambulance: pickUp(s.ambulance, Math.max(at, s.ambulance.updatedAt)) };
}

/**
 * When the crew last changed the clinical picture: saved / confirmed vitals, an urgent update,
 * or new findings after handoff. Bystander intake flags never count (the ER confirmation
 * prompt is about what the ambulance reports).
 */
function withEmtUpdate(prev: SharedState, next: SharedState, a: SharedAction): SharedState {
  const crew = a.type === 'SAVE_VITALS' || a.type === 'CONFIRM_VITALS' || a.type === 'ER_UPDATE' || (a.type === 'ADD_FLAGS' && prev.handoffAt !== null);
  return crew && next !== prev ? { ...next, lastEmtUpdateAt: a.at } : next;
}

/** "108 about 2 minutes away": posted once, only while still driving to the scene and before handoff. */
function withMilestone(s: SharedState, at: number): SharedState {
  const amb = s.ambulance;
  if (!amb || !needsMilestone(amb, s.handoffAt)) return s;
  const line = LINES.ambulanceNear;
  const msg: ChatMessage = { id: `amb-near-${s.caseId ?? 'case'}`, from: 'bot', kind: 'text', text: line.roman, subtitle: line.en, lineKey: 'LINES.ambulanceNear', ts: at };
  const t = transcriptFor(msg);
  return {
    ...s,
    ambulance: { ...amb, milestoneAt: at },
    messages: [...s.messages, msg],
    transcript: t ? addEntry(s.transcript, t) : s.transcript,
  };
}

/** Trauma-bay ETA: from the live ambulance when there is one, else the default estimate. */
function etaAtFor(s: SharedState, at: number): number {
  return s.ambulance ? at + advanceAmbulance(s.ambulance, Math.max(at, s.ambulance.updatedAt)).toHospital.etaSeconds * 1000 : at + DEFAULT_ETA_MS;
}

/** Keep the ER pre-alert's arrival time on the live telemetry whenever the unit moves or reroutes. */
function withTelemetryEta(prev: SharedState, next: SharedState, at: number): SharedState {
  if (!next.erAlert || !next.ambulance || next.ambulance === prev.ambulance) return next;
  const etaAt = at + next.ambulance.toHospital.etaSeconds * 1000;
  return next.erAlert.etaAt === etaAt ? next : { ...next, erAlert: { ...next.erAlert, etaAt } };
}

/** True once the ambulance crew has taken over this case. */
export const isHandoffComplete = (s: Pick<SharedState, 'handoffAt'>) => s.handoffAt !== null;

/**
 * Auto ER pre-alert. Runs inside the pure reducer, so every tab derives the
 * same alert from the same actions - no duplicate sends, no races.
 */
function withAutoAlert(s: SharedState, at: number): SharedState {
  if (!s.started || s.erAlert || !shouldAutoAlert(s)) return s;
  return { ...s, erAlert: { sentAt: at, mode: 'auto', reasons: erAlertReasons(s), etaAt: etaAtFor(s, at) } };
}

export function reducer(s: SharedState, a: SharedAction): SharedState {
  const applied = apply(s, a);
  if (applied === s) return s;
  const next = withTelemetryEta(s, withMilestone(withAutoAlert(withEmtUpdate(s, applied, a), a.at), a.at), a.at);
  return { ...next, locationSource: locationSourceOf(next), updatedAt: Math.max(s.updatedAt, a.at) };
}
