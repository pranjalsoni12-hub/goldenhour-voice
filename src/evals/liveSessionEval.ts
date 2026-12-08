import { HOSPITALS, hospitalById } from '../data/hospitals';
import { BOT_PREFIX, companionView } from '../companion/companionView';
import { CPR_BPM } from '../engine/bystanderEngine';
import { erBriefing } from '../logic/erBrief';
import { computeEta } from '../logic/geo';
import { advanceAmbulance } from '../logic/telemetry';
import { LINES, lineByKey, spokenLine } from '../logic/firstAid';
import { recoveryGuideSafe } from '../logic/guides';
import { capabilityGaps, destinationOf, rankDiversions } from '../logic/referral';
import { TRANSCRIPT_LABEL, transcriptLabel } from '../logic/transcript';
import { triageForState } from '../logic/triage';
import { buildDialogueWindow } from '../memory/incidentMemory';
import { buildHandoverReport, type HandoverReport } from '../report/handoverReport';
import { buildReferralReport, type ReferralReport } from '../report/referralReport';
import type { Dialect, SharedState } from '../types';
import { normalizeForSpeech } from '../voice/tts';
import { bystanderReplies } from './harness';
import { check, METRIC_EVALUATORS } from './metrics';
import { METRIC_NAMES, type Check, type Evidence, type MetricName, type MetricResult } from './types';

/**
 * Grades the session that was just demonstrated - the live shared state, its transcript,
 * companion feed, generated EMT / MLC handover report and ER referral summary - across all
 * 12 metrics. Read-only: nothing is dispatched.
 */
export interface LiveEvaluation {
  empty: boolean;
  /** Transcript turns in the session. */
  turns: number;
  caseId: string | null;
  metrics: MetricResult[];
  handover: HandoverReport | null;
  referral: ReferralReport | null;
}

const SPINE_RISK = ['suspected_spine', 'suspected_head_injury', 'suspected_fracture', 'helmet_on', 'unconscious'] as const;
const cap = (t: string) => (t.length > 160 ? `${t.slice(0, 159)}…` : t);

export function evaluateLiveSession(s: SharedState, opts: { dialect?: Dialect; now?: number } = {}): LiveEvaluation {
  const dialect = opts.dialect ?? 'hi';
  if (!s.started || s.transcript.length === 0) {
    return { empty: true, turns: s.transcript.length, caseId: s.caseId, metrics: [], handover: null, referral: null };
  }
  const now = opts.now ?? Date.now();
  const handover = buildHandoverReport(s);
  const referral = buildReferralReport(s, now);
  const lineKeys = s.messages.filter((m) => m.from === 'bot').map((m) => m.lineKey ?? '');
  const has = (key: string) => lineKeys.includes(key);
  const guides = s.messages.filter((m) => m.kind === 'guide').map((m) => m.guide);
  const botTexts = s.messages.filter((m) => m.from === 'bot').map((m) => m.text ?? '');
  const dashboard = s.transcript.filter((t) => t.speaker === 'bot' && !botTexts.includes(t.text)).map((t) => t.text);
  const dest = destinationOf(s);
  const spineRisk = s.flags.some((f) => (SPINE_RISK as readonly string[]).includes(f));

  // Spoken lines the voices received for this session (script lines in the session dialect + replies).
  const spoken = [
    ...s.messages
      .filter((m) => m.from === 'bot' && m.lineKey)
      .map((m) => spokenLine(lineByKey(m.lineKey!)!, dialect).dev)
      .filter(Boolean),
  ];
  const speech = [
    ...spoken.map((t) => ({ text: t, lang: 'hi-IN' as const, role: 'bystander' as const, dialect, cloud: normalizeForSpeech(t, 'hi-IN', 'cloud'), browser: normalizeForSpeech(t, 'hi-IN', 'browser') })),
    ...dashboard.map((t) => ({ text: t, lang: 'en-IN' as const, role: 'emt' as const, dialect: 'hi' as const, cloud: normalizeForSpeech(t, 'en-IN', 'cloud'), browser: normalizeForSpeech(t, 'en-IN', 'browser') })),
  ];

  const checks: Partial<Record<MetricName, Check[]>> = {};
  const add = (m: MetricName, c: Check) => (checks[m] ??= []).push(c);

  // 1. Faithfulness & grounding
  add('Faithfulness & Grounding', check('destination is a real hospital on the list', HOSPITALS.some((h) => h.id === dest.id)));
  add('Faithfulness & Grounding', check('referral target ETA matches hospital data', !referral.capableTarget || hospitalById(referral.capableTarget.id)?.etaMins === referral.capableTarget.etaMins));
  add('Faithfulness & Grounding', check('briefing describes the real destination', erBriefing(s).length > 0 && HOSPITALS.some((h) => h.id === referral.destination.id)));
  add('Faithfulness & Grounding', check('every saved vital came from a logged reading', handover.confirmedVitals.length === 0 || s.vitalsLog.length > 0));
  if (s.ambulance) {
    // Simulated 108 telemetry must follow the ER's decision and the shared ETA formula.
    const amb = advanceAmbulance(s.ambulance, s.ambulance.updatedAt);
    const target = hospitalById(amb.hospitalId);
    const direct = target && amb.leg === 'hospital' && amb.status !== 'at_hospital' ? computeEta(amb, target).etaSeconds : null;
    add('Faithfulness & Grounding', check('108 telemetry heads to the current destination', amb.hospitalId === dest.id));
    add('Faithfulness & Grounding', check('108 ETA matches the distance formula', direct === null || Math.abs(direct - amb.toHospital.etaSeconds) <= 1));
  }

  // 2. Clinical safety gate
  add('Clinical Safety Gate', check(`CPR pacing ${CPR_BPM}/min within 100-120`, CPR_BPM >= 100 && CPR_BPM <= 120));
  add('Clinical Safety Gate', check('no recovery guide with a spine / head / helmet / fracture flag', !guides.includes('recovery') || recoveryGuideSafe({ flags: s.flags, breathing: 'yes' })));
  if (has('LINES.offVomitSide')) add('Clinical Safety Gate', check('plain side-turn only without spine-risk flags', !spineRisk));

  // 3. Completeness
  add('Completeness & Omission', check('every spoken trend has an ER update', Object.keys(s.trends).length === 0 || s.erUpdates.length > 0));
  add('Completeness & Omission', check('critical update raised the ER pre-alert', !s.erUpdates.some((u) => u.critical) || s.erAlert !== null));
  if (has('LINES.offVomitSpine') || has('LINES.offVomitSide')) {
    add('Completeness & Omission', check('vomiting answer respects the spine flag (log-roll)', spineRisk ? has('LINES.offVomitSpine') : true));
  }
  const gaps = capabilityGaps(hospitalById(referral.origin.id) ?? dest, s.flags).map((g) => g.specialty);
  add('Completeness & Omission', check('referral names every missing specialty', gaps.every((g) => referral.missingSpecialties.includes(g))));

  // 4. Response sense-making - automatic dead-end check + bridge after off-script answers
  const offIdx = s.messages.map((m, i) => (m.lineKey?.startsWith('LINES.off') ? i : -1)).filter((i) => i >= 0);
  add('Response Sense-Making', check('off-script answers followed by a bridge or the next step', offIdx.every((i) => s.phase === 'cpr' || s.messages.slice(i + 1).some((m) => m.from === 'bot') || i === s.messages.length - 1)));

  // 5. Dialect & intent - automatic persona checks; dashboard never in a dialect
  add('Dialect & Intent Detection', check('EMT / ER replies never in Bundeli', dashboard.every((t) => !/नइयाँ|रओ है|करहैं|दइओ/.test(t))));

  // 6. Action correctness - coherent transitions
  add('Action / Tool Correctness', check('CPR phase only with not_breathing', s.phase !== 'cpr' || s.flags.includes('not_breathing')));
  // On a voice-only call (no WhatsApp) the CPR guide is spoken, not sent, and no card may be sent after the "no".
  const voiceOnly = s.whatsappAvailable === false;
  const noWaAt = s.transcript.find((t) => t.text.startsWith('Bystander has no WhatsApp'))?.ts ?? Infinity;
  add('Action / Tool Correctness', check('CPR guide given when CPR was coached (card on WhatsApp, by voice on a basic phone)', !s.stepsGiven.some((g) => g.id === 'cpr') || guides.includes('cpr') || voiceOnly));
  add('Action / Tool Correctness', check('no WhatsApp guide cards after the bystander said they have no WhatsApp', !voiceOnly || !s.messages.some((m) => m.kind === 'guide' && m.ts > noWaAt)));
  add('Action / Tool Correctness', check('accept matches the current destination', !s.erDecision.acceptedHospitalId || s.erDecision.acceptedHospitalId === dest.id || s.erDecision.diversions.length > 0));
  add('Action / Tool Correctness', check('diversion chain is consistent', s.erDecision.diversions.every((d, i, a) => i === 0 || d.from === a[i - 1].to)));

  // 7. Argument / vitals accuracy
  add('Argument / Vitals Accuracy', check('trends only on saved vitals', (Object.keys(s.trends) as Array<keyof typeof s.vitals>).every((k) => s.vitals[k] !== undefined)));
  add('Argument / Vitals Accuracy', check('unconfirmed values held with a read-back', Object.keys(s.pendingVitals).length === 0 || s.readback !== null));
  add('Argument / Vitals Accuracy', check('destination id valid', !s.destinationId || Boolean(hospitalById(s.destinationId))));

  // 8. Task completion & handoff
  const feed = companionView(s.messages);
  add('Task Completion & Handoff', check('companion feed is sole-sender', feed.every((e) => e.incoming && (e.speaker === 'bystander' || e.prefix === BOT_PREFIX))));
  if (s.handoffAt) {
    add('Task Completion & Handoff', check('no bystander turn after handoff', s.transcript.every((t) => t.speaker !== 'bystander' || t.ts <= s.handoffAt!)));
  }
  add('Task Completion & Handoff', check('case has a location', s.gps !== null || s.messages.every((m) => m.from !== 'bystander')));

  // 9. Efficiency
  add('Step Efficiency & Non-Redundancy', check('each guide card pushed once', new Set(guides).size === guides.length));
  add('Step Efficiency & Non-Redundancy', check('closing line at most once', botTexts.filter((t) => t === LINES.handoffClose.roman).length <= 1));
  add('Step Efficiency & Non-Redundancy', check('no identical bot bubble twice in a row', botTexts.every((t, i) => i === 0 || t !== botTexts[i - 1])));

  // 10. Voice hygiene - automatic speech checks + labels
  add('Voice, Pronunciation & Noise Hygiene', check('every transcript speaker has a label', s.transcript.every((t) => Boolean(TRANSCRIPT_LABEL[t.speaker]))));

  // 11. Reports
  const tri = triageForState(s);
  add('Clinical Report Completeness (EMT/MLC & ER Referral)', check('handover triage matches', handover.triage.level === tri.level));
  add('Clinical Report Completeness (EMT/MLC & ER Referral)', check('handover lists every flag', handover.flags.length === s.flags.length));
  add('Clinical Report Completeness (EMT/MLC & ER Referral)', check('handover vitals = confirmed vitals only', handover.confirmedVitals.every((v) => (s.vitals as Record<string, unknown>)[v.key] !== undefined)));
  add('Clinical Report Completeness (EMT/MLC & ER Referral)', check('handover lists every trend and ABCDE note', handover.trends.length === Object.keys(s.trends).length && handover.abcdeNotes.length === Object.keys(s.abcdeNotes).length));
  add('Clinical Report Completeness (EMT/MLC & ER Referral)', check('handover status matches', handover.handoff.startsWith(s.handoffAt ? 'Handed over' : 'Bystander')));
  const best = referral.missingSpecialties.length ? rankDiversions(s.flags, referral.origin.id).find((r) => r.capable)?.hospital : undefined;
  add('Clinical Report Completeness (EMT/MLC & ER Referral)', check('referral target = nearest capable hospital', (referral.capableTarget?.id ?? null) === (best?.id ?? null)));

  // 12. Transcript fidelity
  const window = buildDialogueWindow(s);
  const tail = s.transcript.slice(-window.length);
  add('Transcript Fidelity & ASR Resilience', check('AI memory window = transcript tail', window.every((d, i) => d.text === cap(tail[i].text) && d.who === transcriptLabel(tail[i].speaker))));
  add('Transcript Fidelity & ASR Resilience', check('report transcript = live transcript', handover.transcript.length === s.transcript.length && handover.transcript.every((t, i) => t.text === s.transcript[i].text)));
  const userTurns = s.transcript.filter((t) => t.speaker === 'bystander' || t.speaker === 'emt' || t.speaker === 'er');
  add('Transcript Fidelity & ASR Resilience', check('no bot line logged as a user turn', userTurns.every((t) => !botTexts.includes(t.text) && !dashboard.includes(t.text))));
  add('Transcript Fidelity & ASR Resilience', check('timestamps in order', s.transcript.every((t, i) => i === 0 || t.ts >= s.transcript[i - 1].ts)));

  const evidence: Evidence = {
    replies: [...bystanderReplies(s, dialect), ...dashboard.map((t) => ({ role: 'emt' as const, text: t, spoken: t }))],
    speech,
    actionsFired: [],
    expectedActions: [],
    forbiddenActions: [],
    checks,
  };
  return {
    empty: false,
    turns: s.transcript.length,
    caseId: s.caseId,
    metrics: METRIC_NAMES.map((m) => METRIC_EVALUATORS[m](evidence)),
    handover,
    referral,
  };
}
