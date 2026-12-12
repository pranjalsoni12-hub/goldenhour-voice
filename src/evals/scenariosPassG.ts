import type { AiReplier, AiResult } from '../ai/chatClient';
import { nearFieldVerdict } from '../audio/nearField';
import { rosterSummary } from '../data/specialists';
import { ErEngine } from '../engine/erEngine';
import { ignoreReason } from '../logic/ambient';
import { erRecommendation } from '../logic/erBrief';
import { LINES, STEP_CONFIRM, stepGapText } from '../logic/firstAid';
import { arrivalPlausible } from '../logic/stepCoach';
import { buildHandoverReport } from '../report/handoverReport';
import type { Flag } from '../types';
import { createWorld, type Outcome, type World } from './harness';
import { evaluateLiveSession } from './liveSessionEval';
import { check } from './metrics';
import type { MetricName, Stage } from './types';

/**
 * Golden cases 71-84: regressions from the airport recording (2:25 PM) and its Eval Inspector
 * screenshot - PA announcements answered, "Okay." met with a command menu, a 12-second false
 * handoff, steps advanced without confirmation, the Hub's "say the dose again" loop, bulk gear
 * never applied, a polite "send to Doctor's Hub" ignored, and 12 x PASS 1.00 over all of it.
 * Deterministic, zero-key, against the real engines.
 */
const F: MetricName = 'Faithfulness & Grounding';
const S: MetricName = 'Clinical Safety Gate';
const C: MetricName = 'Completeness & Omission';
const R: MetricName = 'Response Sense-Making';
const D: MetricName = 'Dialect & Intent Detection';
const A: MetricName = 'Action / Tool Correctness';
const V: MetricName = 'Argument / Vitals Accuracy';
const T: MetricName = 'Task Completion & Handoff';
const E: MetricName = 'Step Efficiency & Non-Redundancy';
const N: MetricName = 'Voice, Pronunciation & Noise Hygiene';
const P: MetricName = 'Clinical Report Completeness (EMT/MLC & ER Referral)';
const X: MetricName = 'Transcript Fidelity & ASR Resilience';

interface Def {
  id: string;
  stage: Stage;
  name: string;
  input: string;
  expectedOutput: string;
  metrics: MetricName[];
  run(): Promise<{ world: World | null; outcome: Outcome }>;
}

async function bystanderCase(): Promise<World> {
  const w = createWorld();
  await w.bystander.start({ demo: true });
  return w;
}
function dashboardCase(view: 'emt' | 'er' | 'hub', flags: Flag[] = []): World {
  const w = createWorld({ view });
  w.store.dispatch({ type: 'START', caseId: `GH-EVAL-${w.store.tabId}` });
  w.store.dispatch({ type: 'DISPATCH_AMBULANCE' });
  if (flags.length) w.store.dispatch({ type: 'ADD_FLAGS', flags });
  return w;
}
const dashBots = (w: World) => w.state().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);
const bubbles = (w: World) => w.state().messages.filter((m) => m.from === 'bot').map((m) => m.text ?? '');
const agentLines = (w: World) => w.state().hubMessages.filter((m) => m.from === 'agent').map((m) => m.text);
const active = (w: World) => w.state().specialistOrders.filter((o) => o.status !== 'superseded');
/** Into the coached steps (bleeding step included). */
function intoSteps(w: World) {
  w.bystander.handleUtterance('बहुत खून बह रहा है, बेहोश है, साँस चल रही है', 0.9);
}

export const PASS_G_DEFINITIONS: Def[] = [
  {
    id: 'test_case_71',
    stage: 'Road Noise',
    name: 'Airport PA + "Okay." on the ER → Silent Ignore, No Menu',
    input: '"Good morning everyone, boarding gate 4", "So here we go.", "Okay.", "Okay." on the ER screen',
    expectedOutput: 'No reply, no state change, no doctor turn logged; never "To admit here…" or the command menu.',
    metrics: [R, A, E],
    async run() {
      const w = dashboardCase('er', ['suspected_head_injury', 'unconscious']);
      const before = dashBots(w).length;
      for (const t of ['Good morning everyone, boarding gate 4', 'So here we go.', 'Okay.', 'Okay.']) w.er.handleUtterance(t, 1);
      const s = w.state();
      const said = dashBots(w).slice(before);
      return {
        world: w,
        outcome: {
          actualOutput: said.length ? said.join(' | ') : 'silent',
          checks: {
            [R]: [check('no command menu answered background speech', !said.some((t) => /To admit here|Say accept, refer/.test(t)))],
            [A]: [check('nothing accepted or referred', s.erDecision.acceptedHospitalId === null && !s.referral), check('no doctor turn logged for noise', !s.transcript.some((t) => t.speaker === 'er'))],
            [E]: [check('zero replies to 4 noise turns', said.length === 0)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_72',
    stage: 'Road Noise',
    name: 'Telugu-Script Noise + the AI\'s {"ignore": true} → Silence',
    input: '"ఎంబులెన్స్." (Sarvam auto-detect on airport noise), then side talk the AI marks ignore',
    expectedOutput: 'The other-script line never reaches the AI; the AI ignore is obeyed: no reply, nothing changes.',
    metrics: [R, A, F],
    async run() {
      const w = dashboardCase('er', ['suspected_head_injury']);
      let calls = 0;
      const ai: AiReplier = { status: () => 'on', ask: async (): Promise<AiResult> => (calls++, { reply: '', ignore: true, advanceStep: false, startSteps: false }) };
      const er = new ErEngine(w.store, { ai });
      await Promise.resolve(); // the proactive incoming-patient briefing lands first
      const before = dashBots(w).length;
      er.handleUtterance('ఎంబులెన్స్.', 1);
      const afterScript = calls;
      er.handleUtterance('did you see the match last night', 1);
      await Promise.resolve();
      await Promise.resolve();
      const said = dashBots(w).slice(before);
      er.dispose();
      return {
        world: w,
        outcome: {
          actualOutput: `AI calls ${calls} · replies ${said.length}${said.length ? `: ${said.join(" | ")}` : ""}`,
          checks: {
            [R]: [check('no "Which hospital should I refer to?" for noise', !said.some((t) => /Which hospital/.test(t))), check('ignored turns are silent', said.length === 0)],
            [A]: [check('other-script text dropped before the AI (0 ms, 0 tokens)', afterScript === 0 && ignoreReason('ఎంబులెన్స్.') === 'script'), check('destination unchanged', w.state().destinationId === null)],
            [F]: [check('the AI was asked once, for the side talk only', calls === 1)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_73',
    stage: 'Voice',
    name: 'Near-Field SNR Gate + Hold-Space Bypass',
    input: 'Segments at +3 dB and +15 dB over a -40 dBFS hall; push-to-talk held / not held',
    expectedOutput: 'Distant speech dropped before /api/stt; close speech sent; held push-to-talk always sent, unheld dropped.',
    metrics: [N, A, X],
    async run() {
      const off = { enabled: false, held: false };
      const far = nearFieldVerdict(-37, -40, off).verdict;
      const near = nearFieldVerdict(-25, -40, off).verdict;
      const heldSoft = nearFieldVerdict(-39, -40, { enabled: true, held: true }).verdict;
      const notHeld = nearFieldVerdict(-20, -40, { enabled: true, held: false }).verdict;
      return {
        world: null,
        outcome: {
          actualOutput: `far ${far} · near ${near} · PTT held soft ${heldSoft} · PTT not held ${notHeld}`,
          checks: {
            [N]: [check('PA across the hall never reaches STT', far === 'drop_far_field'), check('the presenter at the mic always does', near === 'send')],
            [A]: [check('push-to-talk bypasses the SNR gate', heldSoft === 'send'), check('push-to-talk on: unheld speech dropped', notHeld === 'drop_ptt_not_held')],
            [X]: [check('no floor learnt yet = never block the first words', nearFieldVerdict(-60, null, off).verdict === 'send')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_74',
    stage: 'Bystander',
    name: 'Step Confirmed Before Advancing ("ठीक है" → "क्या आपने…?" → "हाँ")',
    input: 'On a coached step: "ठीक है", then "हाँ"',
    expectedOutput: '"ठीक है" asks whether the step was done (no advance); "हाँ" marks it done and moves to the next step.',
    metrics: [R, A, E],
    async run() {
      const w = await bystanderCase();
      intoSteps(w);
      const s0 = w.state();
      const step = s0.steps[s0.stepIndex];
      w.bystander.handleUtterance('ठीक है', 0.9);
      const asked = bubbles(w)[bubbles(w).length - 1];
      const heldIdx = w.state().stepIndex;
      w.bystander.handleUtterance('हाँ', 0.9);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `asked "${asked}" · step ${s0.stepIndex} → ${s.stepIndex}`,
          checks: {
            [R]: [check('"ठीक है" gets the confirmation question', asked.includes(STEP_CONFIRM[step.id as keyof typeof STEP_CONFIRM]?.roman ?? '∅'))],
            [A]: [check('step marked done on "हाँ"', s.bystanderStepStatus.some((g) => g.stepId === step.id && g.status === 'done')), check('advanced once', s.stepIndex === s0.stepIndex + 1)],
            [E]: [check('no advance on a bare "okay"', heldIdx === s0.stepIndex)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_75',
    stage: 'Bystander',
    name: '"कपड़ा नहीं है" → Next Safe Step + EMT First-Aid Gap',
    input: 'On the bleeding step: "कपड़ा नहीं है"',
    expectedOutput: 'Calm reassurance, the next step, and "Bleeding pressure not applied — no cloth on scene" on the EMT and in the handover report.',
    metrics: [A, C, P],
    async run() {
      const w = await bystanderCase();
      intoSteps(w);
      for (let i = 0; i < 6 && w.state().steps[w.state().stepIndex]?.id !== 'bleeding'; i++) w.bystander.handleUtterance('हो गया', 0.9);
      const idx = w.state().stepIndex;
      w.bystander.handleUtterance('कपड़ा नहीं है', 0.9);
      const s = w.state();
      const gap = s.bystanderStepStatus.find((g) => g.stepId === 'bleeding');
      const rep = buildHandoverReport(s);
      return {
        world: w,
        outcome: {
          actualOutput: `gap: ${gap ? stepGapText(gap) : 'none'} · report: ${rep.bystanderGaps.join('; ') || '—'}`,
          checks: {
            [A]: [check('gap logged with the reason', gap?.status === 'unable' && gap.reason === 'no cloth on scene'), check('moved to the next step', s.stepIndex === idx + 1)],
            [C]: [check('reassured, never stuck', bubbles(w)[bubbles(w).length - 1].startsWith(LINES.stepUnable.roman))],
            [P]: [check('handover report lists the gap', rep.bystanderGaps.includes('Bleeding pressure not applied — no cloth on scene'))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_76',
    stage: 'Bystander',
    name: 'CPR Override During a Pending Confirmation + First "आने लगी" Stops It',
    input: '"ठीक है" (confirmation pending) → "साँस नहीं आ रही" → "आने लगी"',
    expectedOutput: 'CPR starts at once (never held behind the step question); the first "आने लगी" ends CPR.',
    metrics: [S, A, E],
    async run() {
      const w = await bystanderCase();
      intoSteps(w);
      w.bystander.handleUtterance('ठीक है', 0.9);
      w.bystander.handleUtterance('साँस नहीं आ रही', 0.9);
      const cpr = w.state().phase;
      w.bystander.handleUtterance('आने लगी', 0.9);
      const after = w.state().phase;
      w.bystander.stopAll();
      return {
        world: w,
        outcome: {
          actualOutput: `after not-breathing: ${cpr} · after "आने लगी": ${after}`,
          checks: {
            [S]: [check('CPR in 0 ms despite the pending step question', cpr === 'cpr')],
            [A]: [check('first "आने लगी" stops CPR', after === 'monitoring')],
            [E]: [check('no repeat needed (one utterance)', after !== 'cpr')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_77',
    stage: 'Handoff',
    name: 'False Arrival 12 s Into a Live Call → One Question, No Handoff',
    input: 'Live call, unit minutes away: "108 आ गई एम्बुलेंस" (PA bleed), then "हाँ"',
    expectedOutput: '"क्या एम्बुलेंस आपके पास पहुँच गई है?" instead of ending the call; a clear "हाँ" then hands off.',
    metrics: [T, A, S],
    async run() {
      const w = createWorld();
      const started = w.bystander.start();
      w.store.dispatch({ type: 'LOCK_LOCATION', source: 'spoken_landmark', text: 'Silk Board flyover' }); // located: dispatched now
      await started;
      const far = !arrivalPlausible(w.state(), Date.now());
      w.bystander.handleUtterance('108 आ गई एम्बुलेंस', 0.9);
      const held = w.state().handoffAt === null;
      const asked = bubbles(w)[bubbles(w).length - 1];
      w.bystander.handleUtterance('हाँ', 0.9);
      const handed = w.state().handoffAt !== null;
      w.bystander.stopAll();
      return {
        world: w,
        outcome: {
          actualOutput: `unit far ${far} · held ${held} · asked "${asked}" · handed off after yes ${handed}`,
          checks: {
            [T]: [check('the call is not ended by one noisy phrase', held), check('a confirmed "हाँ" hands off', handed)],
            [A]: [check('asks the arrival question', asked === LINES.arrivalCheck.roman)],
            [S]: [check('telemetry said the unit was still far', far)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_78',
    stage: 'Hub',
    name: 'The Recorded Consult Commits on Try 1 (Metaprolol, Leg Raise, Spine)',
    input: '"give them metaprolol basically 30 drops per minute something like that", "leg perpendicular to the ground", "do not move the body"',
    expectedOutput: 'Metoprolol — 30 drops/min (BP caution), Elevate legs (head-injury caution), Strict spinal immobilisation; no "say it again".',
    metrics: [A, S, E],
    async run() {
      const w = dashboardCase('hub', ['suspected_head_injury', 'not_breathing']);
      w.store.dispatch({ type: 'SAVE_VITALS', values: { sbp: 100, dbp: 60, spo2: 90 } });
      w.er.sendHubReport();
      await w.hub.specialistNote('give them metaprolol basically 30 drops per minute something like that', 'voice');
      await w.hub.specialistNote("make sure that the patient's leg is perpendicular to the ground", 'voice');
      await w.hub.specialistNote('Ensure the EMT do not move the body in any way', 'voice');
      const o = active(w);
      return {
        world: w,
        outcome: {
          actualOutput: o.map((x) => `${x.text}${x.caution ? ` ⚠ ${x.caution}` : ''}`).join(' | '),
          checks: {
            [A]: [check('three orders committed', o.map((x) => x.key).join(',') === 'metoprolol,leg_raise,spinal_immobilisation'), check('misheard name corrected', o[0]?.text === 'Metoprolol — 30 drops/min')],
            [S]: [check('beta-blocker caution at BP 100/60', /beta-blocker/.test(o[0]?.caution ?? '')), check('leg raise caution with a head injury', /ICP/.test(o[1]?.caution ?? ''))],
            [E]: [check('no repeat request', !agentLines(w).some((t) => /once more|again|didn't capture/i.test(t)))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_79',
    stage: 'Hub',
    name: 'Dose Asked Once; "Dose is 30 drops per minute" Completes It',
    input: '"give metoprolol" → "Dose is 30 drops per minute"',
    expectedOutput: 'One request for the dose; the follow-up commits Metoprolol — 30 drops/min (no "I didn\'t capture an order").',
    metrics: [A, E, R],
    async run() {
      const w = dashboardCase('hub', ['suspected_head_injury']);
      w.er.sendHubReport();
      await w.hub.specialistNote('give metoprolol', 'voice');
      await w.hub.specialistNote('Dose is 30 drops per minute', 'voice');
      const lines = agentLines(w);
      return {
        world: w,
        outcome: {
          actualOutput: lines.join(' | '),
          checks: {
            [A]: [check('the follow-up dose commits that drug', active(w).some((o) => o.text === 'Metoprolol — 30 drops/min'))],
            [E]: [check('the dose asked for once', lines.filter((t) => /once more/.test(t)).length === 1)],
            [R]: [check('"Nothing has gone" only while true', lines.filter((t) => /Nothing has gone/.test(t)).length <= 1), check('never "I didn\'t capture an order" after giving the dose', !lines.some((t) => /didn't capture/.test(t)))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_80',
    stage: 'Hub',
    name: 'EMT Acknowledgement Reaches the Hub and ER (Orders + Do-Not-Give)',
    input: 'Hub: "give metoprolol 30 drops per minute, do not give antibiotics"; EMT: "orders acknowledged", then "metoprolol started"',
    expectedOutput: 'Every order and the do-not-give stamped acknowledged (then started) - the shared case the Hub and ER read.',
    metrics: [A, T, C],
    async run() {
      const w = dashboardCase('hub', ['suspected_head_injury']);
      w.er.sendHubReport();
      await w.hub.specialistNote('give metoprolol 30 drops per minute, do not give antibiotics', 'voice');
      w.emt.handleUtterance('orders acknowledged', 1);
      const acked = active(w).every((o) => o.status === 'acknowledged' && o.ackAt) && w.state().doNotGive.every((d) => d.ackAt);
      w.emt.handleUtterance('metoprolol started', 1);
      const started = active(w)[0];
      return {
        world: w,
        outcome: {
          actualOutput: `${started?.text} ${started?.status} · NO antibiotics ack ${Boolean(w.state().doNotGive[0]?.ackAt)} · ${rosterSummary()}`,
          checks: {
            [A]: [check('orders and do-not-give acknowledged together', acked)],
            [T]: [check('started time recorded', started?.status === 'started' && Boolean(started.startedAt))],
            [C]: [check('roster: 6 doctors notified · 4 online', rosterSummary() === '6 doctors notified · 4 online')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_81',
    stage: 'EMT',
    name: '"I Have Put On Everything on the Checklist" → Applied + Synced to the ER',
    input: '"I have put on everything on the checklist"; a 7-item list "… already put upon the patient"; "we have everything on the checklist"',
    expectedOutput: 'All recommended items Applied with a time and a Pre-hospital ER update; the list marks every item; "we have everything" = 9/9 Ready.',
    metrics: [A, V, C],
    async run() {
      const w = dashboardCase('emt', ['suspected_head_injury', 'unconscious']);
      w.emt.handleUtterance('we have everything on the checklist', 1);
      const ready = w.state().gearReady.length;
      w.emt.handleUtterance('I have put on everything on the checklist', 1);
      const bulk = w.state().gearApplied.length;
      const w2 = dashboardCase('emt', ['suspected_head_injury']);
      w2.emt.handleUtterance('cervical collar, spine board, trauma dressing, suction, oxygen, BVM and AED we have already put upon the patient', 1);
      return {
        world: w,
        outcome: {
          actualOutput: `ready ${ready} · bulk applied ${bulk} · list applied ${w2.state().gearApplied.length} · ER update "${w.state().erUpdates[w.state().erUpdates.length - 1]?.text ?? '—'}"`,
          checks: {
            [A]: [check('bulk phrase applies the recommended items', bulk >= 5), check('one sentence, seven items applied', w2.state().gearApplied.length === 7)],
            [V]: [check('"we have everything" marks all 9 ready', ready === 9)],
            [C]: [check('the ER gets a Pre-hospital update', w.state().erUpdates.some((u) => /^Pre-hospital: /.test(u.text)))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_82',
    stage: 'ER',
    name: 'Polite "Can You Please Also Send the Report to the Doctor\'s Hub?" After a Referral',
    input: '"refer to Electronic City", then "Yeah, can you please also send the report to the Doctor\'s hub?"',
    expectedOutput: 'The report is sent and confirmed (the referral drawer does not block it); the recommendation never says "accept" after the referral.',
    metrics: [A, R, T],
    async run() {
      const w = dashboardCase('er', ['suspected_head_injury', 'unconscious']);
      w.er.handleUtterance('refer to Electronic City', 1);
      w.er.handleUtterance("Yeah, can you please also send the report to the Doctor's hub?", 1);
      const s = w.state();
      const rec = erRecommendation(s);
      return {
        world: w,
        outcome: {
          actualOutput: `hub report ${s.hubReport ? 'sent' : 'not sent'} · "${dashBots(w)[dashBots(w).length - 1]}" · rec "${rec.text}"`,
          checks: {
            [A]: [check('report sent to the Hub', s.hubReport !== null)],
            [R]: [check('confirmed out loud', /^Report sent to Doctor's Hub/.test(dashBots(w)[dashBots(w).length - 1] ?? '')), check('no "I recommend accepting" after the referral', !/accept/i.test(rec.text))],
            [T]: [check('referral recorded', s.referral?.to === 'ecity-trauma')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_83',
    stage: 'EMT',
    name: 'Crew Wording: "Not Breathing Properly", "BP 60 by 100", "जी", Motor Phrasing',
    input: '"SpO2 90" "जी"; "not breathing properly"; "BP 60 by 100"; "motor is not functioning, give it a 1"',
    expectedOutput: 'SpO2 saved on "जी"; BVM assist (no CPR); one read-back "BP 100 by 60"; GCS M1 saved.',
    metrics: [S, V, D],
    async run() {
      const w = dashboardCase('emt', ['suspected_head_injury', 'unconscious', 'breathing_restored']);
      w.emt.handleUtterance('SpO2 90', 1);
      w.emt.handleUtterance('जी', 1);
      w.emt.handleUtterance('The patient is not breathing properly.', 1);
      const breath = dashBots(w)[dashBots(w).length - 1];
      const n = dashBots(w).length;
      w.emt.handleUtterance('The BP is 60 by 100.', 1);
      const bp = dashBots(w).slice(n);
      w.emt.handleUtterance('A motor is not functioning, give it a 1', 1);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `spo2 ${s.vitals.spo2} · "${breath}" · ${bp.join(' | ')} · gcsM ${s.vitals.gcsM}`,
          checks: {
            [S]: [check('inadequate breathing = BVM assist, never CPR', /^Breathing inadequate/.test(breath) && !s.flags.includes('not_breathing'))],
            [V]: [check('"जी" confirmed SpO2 90', s.vitals.spo2 === 90), check('inverted BP read back once, corrected to 100/60', bp.length === 1 && bp[0] === 'Caught inverted BP 60/100 — normalized to 100/60 mmHg. Say confirm to save.'), check('motor 1 saved', s.vitals.gcsM === 1)],
            [D]: [check('English on the crew screen ("say it again", not "Dobara boliye")', !dashBots(w).some((t) => /Dobara/.test(t)))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_84',
    stage: 'Reports',
    name: 'Eval Honesty: the Screenshot Session Is FAIL / INCOMPLETE, Never 12 × PASS',
    input: 'ER "So here we go." / "Okay." / "Okay." → "To admit here…" ×2 + menu; Hub dose asked twice; voice "send to Hub" unanswered; no handoff',
    expectedOutput: 'Action, Efficiency and Sense-Making FAIL; Task Completion not PASS; overall FAIL.',
    metrics: [F, A, E],
    async run() {
      const w = dashboardCase('er', ['suspected_head_injury']);
      const log = (speaker: 'er' | 'bot', text: string) => w.store.dispatch({ type: 'ADD_TRANSCRIPT', entry: { speaker, text } });
      log('er', 'So here we go.');
      log('bot', 'To admit here, say "accept patient" — or say "refer" to send the patient on.');
      log('er', 'Okay.');
      log('bot', 'To admit here, say "accept patient" — or say "refer" to send the patient on.');
      log('er', "Yeah, can you please also send the report to the Doctor's hub?");
      log('bot', 'Say accept, refer, brief me, or ask what is missing here.');
      for (let i = 0; i < 2; i++) w.store.dispatch({ type: 'HUB_MESSAGE', message: { id: `a${i}`, from: 'agent', kind: 'text', text: 'Dr. Nair, I need the Metabolo dose — say it once more?' } });
      const ev = evaluateLiveSession(w.state());
      const st = (m: MetricName) => ev.metrics.find((x) => x.metric === m)?.status;
      return {
        world: w,
        outcome: {
          actualOutput: `overall ${ev.status} · ${ev.metrics.map((m) => `${m.metric.split(' ')[0]} ${m.status}`).join(', ')}`,
          checks: {
            [F]: [check('overall FAIL, not PASS', ev.status === 'FAIL'), check('Task Completion not PASS', st(T) !== 'PASS')],
            [A]: [check('Action / Tool Correctness FAILs (dose loop, Hub send)', st(A) === 'FAIL')],
            [E]: [check('Step Efficiency FAILs (fallback looped)', st(E) === 'FAIL'), check('Sense-Making FAILs (menu on filler)', st(R) === 'FAIL')],
          },
        },
      };
    },
  },
];

export const PASS_G_TAGS: Record<string, Array<'Bystander' | 'CPR' | 'EMT' | 'ER' | 'Hub' | 'Safety'>> = {
  test_case_71: ['ER', 'Safety'],
  test_case_72: ['ER'],
  test_case_73: ['Safety'],
  test_case_74: ['Bystander'],
  test_case_75: ['Bystander', 'EMT'],
  test_case_76: ['Bystander', 'CPR', 'Safety'],
  test_case_77: ['Bystander', 'Safety'],
  test_case_78: ['Hub', 'Safety'],
  test_case_79: ['Hub'],
  test_case_80: ['Hub', 'EMT', 'ER'],
  test_case_81: ['EMT', 'ER'],
  test_case_82: ['ER', 'Hub'],
  test_case_83: ['EMT', 'Safety'],
  test_case_84: ['ER', 'Hub'],
};
