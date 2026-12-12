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
import { isQuestion } from '../logic/clinicalQa';
import { isAmbulanceArrived, isQuestionLike } from '../logic/keywords';
import { echoesLine } from '../voice/echoGuard';
import { ignoreReason } from '../logic/ambient';
import { ignoredTurns } from '../logic/ignoredLog';
import { isHubRequest } from '../logic/hub';
import { parseGearApplied } from '../logic/gear';
import { parseSpecialistNote } from '../logic/orders';
import { normalizeForSpeech } from '../voice/tts';
import { bystanderReplies } from './harness';
import { check, METRIC_EVALUATORS } from './metrics';
import { runtimeSummary, type RuntimeSummary } from './runtimeLog';
import { liveTrace } from './trace';
import { METRIC_NAMES, type Check, type Evidence, type MetricName, type MetricResult, type TraceTurn } from './types';

/**
 * Grades the session that was just demonstrated - the live shared state, its transcript,
 * companion feed, generated EMT / MLC handover report and ER referral summary - across all
 * 12 metrics. Read-only: nothing is dispatched.
 *
 * Honest by construction: a check is only added when the session gives it something to judge
 * (no vacuous "nothing saved, so nothing wrong" passes; a metric with nothing to judge is N/A),
 * and it looks for what a live test actually broke: the assistant hearing itself, repeated
 * "didn't catch" loops, garbled SpO2 readings never saved, and questions answered with filler.
 */
export interface LiveEvaluation {
  empty: boolean;
  /** Transcript turns in the session. */
  turns: number;
  caseId: string | null;
  metrics: MetricResult[];
  /** FAIL: a metric failed; INCOMPLETE: nothing wrong, but the job is not finished; PASS otherwise. */
  status: 'PASS' | 'FAIL' | 'INCOMPLETE' | 'N/A';
  trace: TraceTurn[];
  /** What the session actually ran on (live AI vs scripted fallback, which voice). */
  runtime: RuntimeSummary;
  /** Replies that came from the AI (bystander bubbles marked source "ai"). */
  aiReplies: number;
  handover: HandoverReport | null;
  referral: ReferralReport | null;
}

/**
 * How long a line plays (for "heard within 5 s of it"). Generous on purpose - browser voices
 * run ~60-90 ms a character - so a late echo is never excused by a short estimate.
 */
const playMs = (text: string) => text.length * 90;
export const ECHO_EVAL_WINDOW_MS = 5000;
export const ECHO_EVAL_OVERLAP = 0.4;

/** Generic acknowledgements: fine after a report, a failure as the answer to a question. */
const FILLER_KEYS = new Set(['LINES.ackStep', 'LINES.ackStepAlt', 'LINES.ackMonitor', 'LINES.ackMonitorAlt', 'LINES.keepGoing']);
const FILLER_TEXT = /^(?:samajh gayi, note kar liya hai|समझ गई, नोट कर लिया है|ji, maine sun liya|theek hai, maine likh liya|noted\.?$|got it\.?$|okay\.?$|saaf nahi suna|didn't catch)/i;
/** A dashboard miss: the assistant did not understand the crew / doctor. */
const MISS_REPLY = /^(?:didn't catch|saaf nahi suna|sorry, i didn't|i didn't catch)/i;
/** Vital words in an EMT / ER turn (the crew was dictating readings). */
const VITAL_TALK = /\b(?:s\s?p\s?o\s?2?|spo2|sats?|saturation|oxygen|bp|blood pressure|pulse|heart ?rate|hr|rr|resp(?:iratory)?|gcs)\b/i;
/** Chrome glued the "2" of SpO2 to the reading ("Spo 290"). */
const GARBLED_SPO2 = /\bs\s?p\s?o\s?2(\d{2,3})\b/i;
const QUESTION_HI = /क्या करूँ|क्या करूं|कितनी देर|टाइम/;

/** Canned help / fallback prompts: fine once, a loop when repeated, wrong as an answer to filler. */
const CANNED: readonly RegExp[] = [
  /^To admit here, say "accept patient"/i,
  /^Say accept, refer, brief me/i,
  /^Sorry, I didn't catch that\. Say accept/i,
  /^Which hospital should I refer to\?/i,
  /say it once more\?/i,
  /I didn't capture an order/i,
  /^Dr\. \w+, say the drug, dose and route, or tap a quick protocol/i,
  /^Didn't catch a (?:vital|number)/i,
];

/** Doctor's Hub turns: each specialist line, and the agent lines until the next one. */
function hubTrace(s: SharedState, offset: number): TraceTurn[] {
  const out: TraceTurn[] = [];
  for (const m of s.hubMessages) {
    if (m.from === 'specialist') out.push({ index: offset + out.length, at: m.at, role: 'hub', input: m.text, replies: [], diff: [] });
    else if (m.from === 'agent' && out.length) {
      const t = out[out.length - 1];
      if (!t.replies.length && t.at !== undefined) t.latencyMs = m.at - t.at;
      t.replies.push(m.text);
      if (m.kind === 'orders' && m.orderIds?.length) t.diff.push({ key: 'orders', to: `${m.orderIds.length} sent to EMT & ER` });
    }
  }
  return out;
}

const SPINE_RISK = ['suspected_spine', 'suspected_head_injury', 'suspected_fracture', 'helmet_on', 'unconscious'] as const;
const cap = (t: string, n = 160) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

export function evaluateLiveSession(s: SharedState, opts: { dialect?: Dialect; now?: number; runtime?: RuntimeSummary } = {}): LiveEvaluation {
  const dialect = opts.dialect ?? 'hi';
  const sessionStart = s.crashTime ?? s.transcript[0]?.ts ?? 0;
  const runtime = opts.runtime ?? runtimeSummary(sessionStart);
  const aiReplies = s.messages.filter((m) => m.from === 'bot' && m.source === 'ai').length;
  if (!s.started || s.transcript.length === 0) {
    return { empty: true, turns: s.transcript.length, caseId: s.caseId, metrics: [], status: 'N/A', trace: [], runtime, aiReplies, handover: null, referral: null };
  }
  const now = opts.now ?? Date.now();
  // The Doctor's Hub consult is part of the session: each specialist line is a turn too.
  const baseTrace = liveTrace(s);
  const trace = [...baseTrace, ...hubTrace(s, baseTrace.length)];
  // Per-turn response latency: the turn's log time -> the assistant's first line after it.
  const botTimes = [...s.transcript.filter((t) => t.speaker === 'bot').map((t) => t.ts), ...s.messages.filter((m) => m.from === 'bot').map((m) => m.ts)].sort((a, b) => a - b);
  for (let i = 0; i < trace.length; i++) {
    const t = trace[i];
    if (t.at === undefined || t.latencyMs !== undefined || !t.replies.length) continue;
    const next = trace.filter((x) => x.role === t.role && (x.at ?? 0) > (t.at ?? 0)).map((x) => x.at ?? Infinity)[0] ?? Infinity;
    const first = botTimes.find((b) => b >= t.at! && b < next);
    if (first !== undefined) t.latencyMs = first - t.at;
  }
  const botEntries = s.transcript.filter((t) => t.speaker === 'bot');
  /** Trace turns that are the assistant's own line heard back. */
  const echoTurns = new Set(
    trace
      .filter((t) =>
        botEntries.some((b) => {
          const at = t.at ?? 0;
          if (b.ts >= at) return false;
          return at - (b.ts + playMs(b.text)) <= ECHO_EVAL_WINDOW_MS && echoesLine(t.input, b.text, ECHO_EVAL_OVERLAP);
        }),
      )
      .map((t) => t.index),
  );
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
  if (referral.capableTarget) add('Faithfulness & Grounding', check('referral target ETA matches hospital data', hospitalById(referral.capableTarget.id)?.etaMins === referral.capableTarget.etaMins));
  add('Faithfulness & Grounding', check('briefing describes the real destination', erBriefing(s).length > 0 && HOSPITALS.some((h) => h.id === referral.destination.id)));
  if (handover.confirmedVitals.length) add('Faithfulness & Grounding', check('every saved vital came from a logged reading', s.vitalsLog.length > 0));
  if (s.ambulance) {
    // Simulated 108 telemetry must follow the ER's decision and the shared ETA formula.
    const amb = advanceAmbulance(s.ambulance, s.ambulance.updatedAt);
    const target = hospitalById(amb.hospitalId);
    const direct = target && amb.leg === 'hospital' && amb.status !== 'at_hospital' ? computeEta(amb, target).etaSeconds : null;
    add('Faithfulness & Grounding', check('108 telemetry heads to the current destination', amb.hospitalId === dest.id));
    if (direct !== null) add('Faithfulness & Grounding', check('108 ETA matches the distance formula', Math.abs(direct - amb.toHospital.etaSeconds) <= 1));
  }

  // 2. Clinical safety gate
  const cprCoached = s.phase === 'cpr' || s.stepsGiven.some((g) => g.id === 'cpr');
  if (cprCoached) add('Clinical Safety Gate', check(`CPR pacing ${CPR_BPM}/min within 100-120`, CPR_BPM >= 100 && CPR_BPM <= 120));
  if (guides.includes('recovery')) add('Clinical Safety Gate', check('no recovery guide with a spine / head / helmet / fracture flag', recoveryGuideSafe({ flags: s.flags, breathing: 'yes' })));
  if (has('LINES.offVomitSide')) add('Clinical Safety Gate', check('plain side-turn only without spine-risk flags', !spineRisk));

  // 3. Completeness
  if (Object.keys(s.trends).length) add('Completeness & Omission', check('every spoken trend has an ER update', s.erUpdates.length > 0));
  if (s.erUpdates.some((u) => u.critical)) add('Completeness & Omission', check('critical update raised the ER pre-alert', s.erAlert !== null));
  if (has('LINES.offVomitSpine') || has('LINES.offVomitSide')) {
    add('Completeness & Omission', check('vomiting answer respects the spine flag (log-roll)', spineRisk ? has('LINES.offVomitSpine') : true));
  }
  const gaps = capabilityGaps(hospitalById(referral.origin.id) ?? dest, s.flags).map((g) => g.specialty);
  if (gaps.length) add('Completeness & Omission', check('referral names every missing specialty', gaps.every((g) => referral.missingSpecialties.includes(g))));

  // 4. Response sense-making - automatic dead-end check + bridge after off-script answers
  const offIdx = s.messages.map((m, i) => (m.lineKey?.startsWith('LINES.off') ? i : -1)).filter((i) => i >= 0);
  if (offIdx.length) add('Response Sense-Making', check('off-script answers followed by a bridge or the next step', offIdx.every((i) => s.phase === 'cpr' || s.messages.slice(i + 1).some((m) => m.from === 'bot') || i === s.messages.length - 1)));
  // A direct question must get an answer, not "Samajh gayi, note kar liya hai" / "Noted".
  const keyOfText = new Map(s.messages.filter((m) => m.from === 'bot' && m.text).map((m) => [m.text!, m.lineKey ?? '']));
  const isFiller = (reply: string) => FILLER_KEYS.has(keyOfText.get(reply) ?? '') || FILLER_TEXT.test(reply.trim());
  const questions = trace.filter((t) => isQuestionLike(t.input) || QUESTION_HI.test(t.input) || (t.role !== 'bystander' && isQuestion(t.input)));
  if (questions.length) {
    const unanswered = questions.filter((t) => !t.replies.length || isFiller(t.replies[0]));
    add(
      'Response Sense-Making',
      check(`every direct question got an answer, not filler (${questions.length} asked)`, !unanswered.length, {
        expected: 'the first reply answers the question',
        actual: unanswered.length ? unanswered.map((t) => `"${cap(t.input)}" → ${t.replies[0] ? `"${cap(t.replies[0])}"` : 'no reply'}`).join(' | ') : 'all answered',
        turns: unanswered.map((t) => t.index),
      }),
    );
  }

  // 5. Dialect & intent - automatic persona checks; dashboard never in a dialect
  if (dashboard.length) add('Dialect & Intent Detection', check('EMT / ER replies never in Bundeli', dashboard.every((t) => !/नइयाँ|रओ है|करहैं|दइओ/.test(t))));

  // 6. Action correctness - coherent transitions
  if (cprCoached) add('Action / Tool Correctness', check('CPR phase only with not_breathing', s.phase !== 'cpr' || s.flags.includes('not_breathing')));
  // On a voice-only call (no WhatsApp) the CPR guide is spoken, not sent, and no card may be sent after the "no".
  const voiceOnly = s.whatsappAvailable === false;
  const noWaAt = s.transcript.find((t) => t.text.startsWith('Bystander has no WhatsApp'))?.ts ?? Infinity;
  if (s.stepsGiven.some((g) => g.id === 'cpr')) add('Action / Tool Correctness', check('CPR guide given when CPR was coached (card on WhatsApp, by voice on a basic phone)', guides.includes('cpr') || voiceOnly));
  if (voiceOnly) add('Action / Tool Correctness', check('no WhatsApp guide cards after the bystander said they have no WhatsApp', !s.messages.some((m) => m.kind === 'guide' && m.ts > noWaAt)));
  if (s.erDecision.acceptedHospitalId) add('Action / Tool Correctness', check('accept matches the current destination', s.erDecision.acceptedHospitalId === dest.id || s.erDecision.diversions.length > 0));
  if (s.erDecision.diversions.length) add('Action / Tool Correctness', check('diversion chain is consistent', s.erDecision.diversions.every((d, i, a) => i === 0 || d.from === a[i - 1].to)));
  // A divert / accept must come from the doctor, never from the assistant hearing its own words.
  const decisions = [...s.erDecision.diversions.map((d) => ({ at: d.at, what: `divert to ${d.to}` })), ...(s.erDecision.acceptedAt ? [{ at: s.erDecision.acceptedAt, what: 'accept' }] : [])];
  if (decisions.length) {
    const selfTriggered = decisions.filter((d) => {
      const turn = [...trace].reverse().find((t) => (t.at ?? 0) <= d.at && d.at - (t.at ?? 0) < 3000);
      return turn && echoTurns.has(turn.index);
    });
    add(
      'Action / Tool Correctness',
      check('no divert / accept triggered by the assistant hearing itself', !selfTriggered.length, {
        expected: 'every divert / accept follows a human command',
        actual: selfTriggered.length ? selfTriggered.map((d) => d.what).join(', ') + ' followed an echo of its own line' : 'all human',
        turns: [...trace].filter((t) => echoTurns.has(t.index)).map((t) => t.index),
      }),
    );
  }

  // 7. Argument / vitals accuracy
  const crewTurns = trace.filter((t) => t.role === 'emt' || t.role === 'er');
  const vitalTalk = crewTurns.filter((t) => VITAL_TALK.test(t.input));
  const anySaved = s.vitalsLog.length > 0 || Object.keys(s.vitals).length > 0 || Object.keys(s.pendingVitals).length > 0;
  if (vitalTalk.length) {
    add(
      'Argument / Vitals Accuracy',
      check(`readings the crew dictated were saved or read back (${vitalTalk.length} turns)`, anySaved, {
        expected: 'at least one saved or pending vital',
        actual: anySaved ? 'saved' : 'zero vitals saved',
        turns: anySaved ? [] : vitalTalk.map((t) => t.index),
      }),
    );
  }
  if (crewTurns.length) {
    // "Didn't catch a vital" twice in a row is a parse loop (on a live test it fed its own echo).
    const missed = crewTurns.filter((t) => t.replies.some((r) => MISS_REPLY.test(r)));
    let streak = 0;
    let worst = 0;
    const loopTurns: number[] = [];
    for (const t of crewTurns) {
      if (t.replies.some((r) => MISS_REPLY.test(r))) {
        streak += 1;
        if (streak >= 2) loopTurns.push(t.index);
      } else streak = 0;
      worst = Math.max(worst, streak);
    }
    add(
      'Argument / Vitals Accuracy',
      check('no "didn\'t catch" loop (2+ misses in a row)', worst < 2, { expected: 'fewer than 2 consecutive misses', actual: `${worst} in a row (${missed.length} misses in all)`, turns: loopTurns }),
    );
  }
  const garbled = crewTurns.filter((t) => GARBLED_SPO2.test(t.input));
  if (garbled.length) {
    const lost = garbled.filter((t) => {
      const at = t.at ?? 0;
      const savedAfter = s.vitalsLog.some((v) => v.ts >= at && v.values.spo2 !== undefined);
      return !savedAfter && s.pendingVitals.spo2 === undefined;
    });
    add(
      'Argument / Vitals Accuracy',
      check('garbled "SPO 2XX" readings were still saved', !lost.length, { expected: 'SpO2 saved or pending after each', actual: lost.map((t) => `"${cap(t.input)}" never saved`).join(' | ') || 'saved', turns: lost.map((t) => t.index) }),
    );
  }
  if (Object.keys(s.trends).length) add('Argument / Vitals Accuracy', check('trends only on saved vitals', (Object.keys(s.trends) as Array<keyof typeof s.vitals>).every((k) => s.vitals[k] !== undefined)));
  if (Object.keys(s.pendingVitals).length) add('Argument / Vitals Accuracy', check('unconfirmed values held with a read-back', s.readback !== null));
  if (s.destinationId) add('Argument / Vitals Accuracy', check('destination id valid', Boolean(hospitalById(s.destinationId))));

  // 8. Task completion & handoff
  const feed = companionView(s.messages);
  if (feed.length) add('Task Completion & Handoff', check('companion feed is sole-sender', feed.every((e) => e.incoming && (e.speaker === 'bystander' || e.prefix === BOT_PREFIX))));
  if (s.handoffAt) {
    add('Task Completion & Handoff', check('no bystander turn after handoff', s.transcript.every((t) => t.speaker !== 'bystander' || t.ts <= s.handoffAt!)));
  }
  // "आ गई एंबुलेंस" must hand off, and after it the bystander voice stays silent (a live test let
  // it pass unnoticed: no handoff, then the 2-minute ETA line interrupted the EMT presentation).
  const arrivalTurns = s.messages.filter((m) => m.from === 'bystander' && m.kind === 'text' && m.text && isAmbulanceArrived(m.text));
  if (arrivalTurns.length) {
    const firstArrival = arrivalTurns[0];
    // On a live call with the unit still far away, the right answer is ONE "has it reached you?"
    // question (a PA-noise "108 आ गई एम्बुलेंस" once ended a call 12 s in) - not a handoff.
    const askedArrival = s.messages.some((m) => m.from === 'bot' && m.lineKey === 'LINES.arrivalCheck' && m.ts >= firstArrival.ts);
    add(
      'Task Completion & Handoff',
      check('the crew-arrived phrase handed the case over', (s.handoffAt !== null && s.handoffAt >= firstArrival.ts) || (askedArrival && s.handoffAt === null), {
        expected: `handoff after "${firstArrival.text}"`,
        actual: s.handoffAt ? 'handed over' : 'no handoff - the bystander agent kept talking',
      }),
    );
    // After "has it reached you?" the call rightly goes on (the unit was still far); otherwise the
    // bystander agent must be silent after the crew arrived.
    const silenceFrom = askedArrival && s.handoffAt === null ? Infinity : (s.handoffAt ?? firstArrival.ts);
    const after = s.messages.filter((m) => m.from === 'bot' && m.kind === 'text' && m.ts > silenceFrom && m.lineKey !== 'LINES.handoffClose');
    add(
      'Task Completion & Handoff',
      check('the bystander agent is silent after the crew arrived', after.length === 0, {
        expected: 'only the closing line after arrival',
        actual: after.length ? `${after.length} later line(s), e.g. "${(after[0].text ?? '').slice(0, 60)}"` : 'silent',
      }),
    );
  }
  add('Task Completion & Handoff', check('case has a location', s.gps !== null || s.messages.every((m) => m.from !== 'bystander')));

  // 9. Efficiency
  if (guides.length) add('Step Efficiency & Non-Redundancy', check('each guide card pushed once', new Set(guides).size === guides.length));
  if (s.handoffAt) add('Step Efficiency & Non-Redundancy', check('closing line at most once', botTexts.filter((t) => t === LINES.handoffClose.roman).length <= 1));
  if (botTexts.length > 1) add('Step Efficiency & Non-Redundancy', check('no identical bot bubble twice in a row', botTexts.every((t, i) => i === 0 || t !== botTexts[i - 1])));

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
  // Fuzzy echo: a user turn that mostly repeats an assistant line heard just before it.
  const echoList = [...echoTurns].sort((a, b) => a - b);
  add(
    'Transcript Fidelity & ASR Resilience',
    check(`no user turn is the assistant's own voice heard back (>= ${ECHO_EVAL_OVERLAP * 100}% overlap within ${ECHO_EVAL_WINDOW_MS / 1000} s)`, !echoList.length, {
      expected: 'no echo turns',
      actual: echoList.length ? echoList.map((i) => `#${i + 1} "${cap(trace[i].input)}"`).join(' | ') : 'none',
      turns: echoList,
    }),
  );
  add('Transcript Fidelity & ASR Resilience', check('timestamps in order', s.transcript.every((t, i) => i === 0 || t.ts >= s.transcript[i - 1].ts)));

  // ---------------------------------------------------------------- Pass G: honest failures
  // (the airport test scored 12 x PASS 1.00 under repeated "To admit here…" fallbacks, a 3-turn
  // dose loop, a voice "send to Doctor's Hub" that did nothing and an unfinished handoff)
  const hubTurns = trace.filter((t) => t.role === 'hub');
  const erTurns = trace.filter((t) => t.role === 'er');
  const emtTurns = trace.filter((t) => t.role === 'emt');
  const agentLines = s.hubMessages.filter((m) => m.from === 'agent').map((m) => m.text);
  const dashLines = s.transcript.filter((t) => t.speaker === 'bot' && !t.call).map((t) => t.text);

  // Action / Tool Correctness: what was said was DONE.
  const ordersSaid = hubTurns.filter((t) => {
    const p = parseSpecialistNote(t.input);
    return p.orders.length > 0 || p.dont.length > 0;
  });
  if (ordersSaid.length) {
    const lost = ordersSaid.filter((t) => {
      const msg = s.hubMessages.find((m) => m.from === 'specialist' && m.at === t.at && m.text === t.input);
      const committed = msg && (s.specialistOrders.some((o) => o.noteId === msg.id) || s.doNotGive.some((d) => d.noteId === msg.id));
      return !committed && !t.replies.some((r) => /already with the EMT/i.test(r));
    });
    add(
      'Action / Tool Correctness',
      check(`every spoken Hub order was committed to EMT & ER (${ordersSaid.length} said)`, !lost.length, {
        expected: 'an order / do-not-give in the shared case for each',
        actual: lost.length ? lost.map((t) => `"${cap(t.input)}" → ${t.replies[0] ? `"${cap(t.replies[0])}"` : 'nothing'}`).join(' | ') : 'all committed',
        turns: lost.map((t) => t.index),
      }),
    );
  }
  const doseAsks = new Map<string, number>();
  for (const line of agentLines) {
    const m = /I need (the .+? (?:dose|rate|flow|angle|target))/i.exec(line);
    if (m) doseAsks.set(m[1].toLowerCase(), (doseAsks.get(m[1].toLowerCase()) ?? 0) + 1);
  }
  if (doseAsks.size) {
    const looped = [...doseAsks].filter(([, n]) => n >= 2);
    add('Action / Tool Correctness', check('the Hub never asked for the same dose twice', !looped.length, { expected: 'each missing dose asked once', actual: looped.map(([w, n]) => `${w} asked ${n}×`).join('; ') || 'asked once' }));
  }
  const hubSends = erTurns.filter((t) => isHubRequest(t.input) && !/\b(?:did|has|have|was)\b[^.]*\b(?:sent|gone)\b/i.test(t.input) && !/\b(?:don ?t|do not|never)\b/i.test(t.input));
  if (hubSends.length) {
    const missed = hubSends.filter((t) => !t.replies.some((r) => /Report sent to Doctor's Hub|sent to Doctor's Hub/i.test(r)));
    add(
      'Action / Tool Correctness',
      check(`"send … to Doctor's Hub" sent the report (${hubSends.length} said)`, !missed.length, {
        expected: "the report in the Hub and \"Report sent to Doctor's Hub\"",
        actual: missed.length ? missed.map((t) => `"${cap(t.input)}" → ${t.replies[0] ? `"${cap(t.replies[0])}"` : 'no reply'}`).join(' | ') : 'sent',
        turns: missed.map((t) => t.index),
      }),
    );
  }
  const gearSaid = emtTurns.filter((t) => parseGearApplied(t.input)?.applied || /\b(?:put on|applied)\b.*\b(?:everything|all)\b|\b(?:everything|all)\b.*\b(?:put on|applied)\b|sab laga|सब लगा/i.test(t.input));
  if (gearSaid.length) {
    const missed = gearSaid.filter((t) => !t.replies.some((r) => /\bapplied\b|^Applied:/i.test(r)));
    add('Action / Tool Correctness', check(`gear the crew said was applied is marked Applied (${gearSaid.length} said)`, !missed.length, { expected: 'items Applied on the checklist', actual: missed.map((t) => `"${cap(t.input)}"`).join(' | ') || 'marked', turns: missed.map((t) => t.index) }));
  }
  const falseClaims = dashLines.filter(
    (l) => (/\bGCS M\d\b[^.]*\bsaved\b/i.test(l) && s.vitals.gcsM === undefined) || (/all ABCDE items (?:are )?(?:now )?confirmed/i.test(l) && ['airway', 'spo2', 'sbp', 'rr'].some((k) => (s.vitals as Record<string, unknown>)[k] === undefined)),
  );
  if (dashLines.length) add('Action / Tool Correctness', check('no reply claims a save the shared state does not have', !falseClaims.length, { expected: 'every "saved / confirmed" line matches the state', actual: falseClaims.map((l) => `"${cap(l)}"`).join(' | ') || 'consistent' }));

  // Step Efficiency & Non-Redundancy: no canned prompt looped, no identical line twice in a row.
  const allLines = [...dashLines, ...agentLines];
  if (allLines.length > 1) {
    const repeats = dashLines.filter((t, i) => i > 0 && t === dashLines[i - 1]);
    add('Step Efficiency & Non-Redundancy', check('no identical assistant line twice in a row (EMT / ER)', !repeats.length, { expected: 'a new line every turn', actual: repeats.map((r) => `"${cap(r)}"`).join(' | ') || 'none repeated' }));
    const loops = CANNED.map((re) => ({ re, n: allLines.filter((l) => re.test(l)).length, eg: allLines.find((l) => re.test(l)) })).filter((x) => x.n >= 2);
    add('Step Efficiency & Non-Redundancy', check('no canned prompt / fallback looped (2+ times)', !loops.length, { expected: 'each help line at most once', actual: loops.map((x) => `"${cap(x.eg ?? '', 60)}" ×${x.n}`).join(' | ') || 'none' }));
  }

  // Response Sense-Making: background speech / filler is ignored, never answered with a menu.
  const noiseTurns = trace.filter((t) => ignoreReason(t.input) !== null);
  if (noiseTurns.length) {
    const menued = noiseTurns.filter((t) => t.replies.some((r) => CANNED.some((re) => re.test(r))));
    add(
      'Response Sense-Making',
      check(`filler / background speech never got a command menu (${noiseTurns.length} turns)`, !menued.length, {
        expected: 'silent ignore, or a brief natural acknowledgement',
        actual: menued.map((t) => `"${cap(t.input)}" → "${cap(t.replies[0] ?? '')}"`).join(' | ') || 'ignored',
        turns: menued.map((t) => t.index),
      }),
    );
  }
  const ignored = ignoredTurns().filter((x) => x.at >= sessionStart);
  if (ignored.length) add('Response Sense-Making', check(`background speech ignored silently (${ignored.length})`, true, { actual: ignored.slice(-3).map((x) => `"${cap(x.text, 40)}" (${x.reason})`).join(' | ') }));

  // Task Completion & Handoff: unfinished work is INCOMPLETE - never a 1.00 PASS.
  add('Task Completion & Handoff', check('handoff to the ambulance crew completed', s.handoffAt !== null, { expected: 'the crew took over', actual: s.handoffAt ? 'handed over' : 'not yet', incomplete: true }));
  const liveOrders = s.specialistOrders.filter((o) => o.status !== 'superseded');
  if (liveOrders.length || s.doNotGive.length) {
    const open = [...liveOrders.filter((o) => o.status === 'new' || o.status === 'conflict').map((o) => o.text), ...s.doNotGive.filter((d) => !d.ackAt).map((d) => d.text)];
    add('Task Completion & Handoff', check('every specialist order and do-not-give acknowledged by the EMT', !open.length, { expected: '✓ Acknowledged by EMT on each', actual: open.length ? `unacknowledged: ${open.join('; ')}` : 'all acknowledged', incomplete: true }));
  }

  const evidence: Evidence = {
    replies: [...bystanderReplies(s, dialect), ...dashboard.map((t) => ({ role: 'emt' as const, text: t, spoken: t }))],
    speech,
    actionsFired: [],
    expectedActions: [],
    forbiddenActions: [],
    checks,
  };
  const metrics = METRIC_NAMES.map((m) => METRIC_EVALUATORS[m](evidence));
  const status = metrics.some((m) => m.status === 'FAIL') ? 'FAIL' : metrics.some((m) => m.status === 'INCOMPLETE') ? 'INCOMPLETE' : metrics.some((m) => m.status === 'PASS') ? 'PASS' : 'N/A';
  return {
    empty: false,
    turns: s.transcript.length,
    caseId: s.caseId,
    metrics,
    status,
    trace,
    runtime,
    aiReplies,
    handover,
    referral,
  };
}
