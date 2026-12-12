import { sttDropReason } from '../ai/sttFilter';
import { NO_FALLBACKS } from '../demo/fallbackSwitches';
import { ENGLISH_ON, LINES } from '../logic/firstAid';
import { isHubRequest, liveCase } from '../logic/hub';
import { echoesLine, stripEchoPrefix } from '../voice/echoGuard';
import { HubEngine } from '../engine/hubEngine';
import { createWorld, type Outcome, type World } from './harness';
import { check } from './metrics';
import type { MetricName, Stage } from './types';

/**
 * Golden cases 96-109 (Pass I): regressions from the 4:00 PM recording - answers that reuse the
 * question, echo-prefixed transcripts, Bundeli labelled Marathi, rescue-breath questions ending
 * CPR, "बंद कर दीजिए CPR", fatigue restarting the intro, cloth pressure on a split head, English
 * on request, an inverted BP saved by the AI, "confirm + gear" in one breath, Hindi crew
 * questions, ER -> Hub phrasings, the Hub's order loop, and the one-click worst case.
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

async function bystanderCase(fallbacks = NO_FALLBACKS): Promise<World> {
  const w = createWorld();
  w.store.dispatch({ type: 'SET_DEMO_FALLBACKS', fallbacks });
  await w.bystander.start({ demo: true });
  return w;
}
function dashboardCase(view: 'emt' | 'er' | 'hub'): World {
  const w = createWorld({ view });
  w.store.dispatch({ type: 'START', caseId: `GH-EVAL-I-${w.store.tabId}` });
  w.store.dispatch({ type: 'DISPATCH_AMBULANCE' });
  w.store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury', 'unconscious'] });
  return w;
}
const botsEn = (w: World) => w.state().messages.filter((m) => m.from === 'bot').map((m) => m.subtitle ?? m.text ?? '');
const dashBots = (w: World) => w.state().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);

export const PASS_I_DEFINITIONS: Def[] = [
  {
    id: 'test_case_96',
    stage: 'Handoff',
    name: '"हाँ पहुँच गई है" Answers "Has It Reached You?" (Never Our Echo)',
    input: 'Live call, unit minutes away: "एम्बुलेंस आ गई" → "क्या एम्बुलेंस आपके पास पहुँच गई है? हाँ बोलिए।" → "हाँ पहुँच गई है"',
    expectedOutput: 'The answer is not dropped as echo and completes the handoff.',
    metrics: [X, T, A],
    async run() {
      const w = await bystanderCase();
      (w.bystander as unknown as { liveCall: boolean }).liveCall = true;
      w.bystander.handleUtterance('एम्बुलेंस आ गई', 0.9);
      const asked = w.state().handoffAt === null;
      w.bystander.handleUtterance('हाँ पहुँच गई है', 0.9);
      return {
        world: w,
        outcome: {
          actualOutput: `asked first ${asked} · handoff ${w.state().handoffAt !== null}`,
          checks: {
            [X]: [check('not an echo of the question', !echoesLine('हाँ, पहुँच गई है', 'क्या एम्बुलेंस आपके पास पहुँच गई है? हाँ बोलिए।'))],
            [T]: [check('handoff completed', w.state().handoffAt !== null)],
            [A]: [check('asked once before handing off', asked)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_97',
    stage: 'Transcript',
    name: 'Our Question Bled Into the Transcript → Cut; a Late Place Still Locks the Location',
    input: '"आप किस जगह या लैंडमार्क के पास हैं? सिल्क बोर्ड के पास"; a live call: "पता नहीं क्या हुआ" then "सिल्क बोर्ड के पास"',
    expectedOutput: 'The echoed run is cut to the caller\'s words; the place is taken whenever it is said (not only as the next reply) and locks the dispatch.',
    metrics: [X, D, A],
    async run() {
      const cut = stripEchoPrefix('आप किस जगह या लैंडमार्क के पास हैं? सिल्क बोर्ड के पास', ['आप किस जगह या लैंडमार्क के पास हैं?']);
      const w = await bystanderCase();
      w.bystander.handleUtterance('पता नहीं क्या हुआ', 0.9);
      w.bystander.handleUtterance('सिल्क बोर्ड के पास', 0.9);
      return {
        world: w,
        outcome: {
          actualOutput: `cut → "${cut}" · locked ${w.state().locationLockedAt !== null}`,
          checks: {
            [X]: [check('echo prefix cut to the caller\'s words', cut === 'सिल्क बोर्ड के पास')],
            [D]: [check('late place understood', w.state().spokenLocation?.text === 'Silk Board')],
            [A]: [check('location locked → unit dispatched', w.state().locationLockedAt !== null && w.state().ambulance !== null)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_98',
    stage: 'Dialect',
    name: 'Bundeli / Hindi Labelled Marathi Is Kept; Real Marathi and Other Scripts Dropped',
    input: '"हाओ काहे आपको हमारी आवाज़ आ रही है?" (mr-IN), "तुम्ही काय करताय" (mr-IN), Telugu script (hi-IN)',
    expectedOutput: 'The Bundeli question reaches the agent; Marathi and other scripts are ignored.',
    metrics: [D, X, N],
    async run() {
      const bundeli = sttDropReason('हाओ काहे आपको हमारी आवाज़ आ रही है?', 'mr-IN', 0.7);
      const marathi = sttDropReason('तुम्ही काय करताय', 'mr-IN', 0.9);
      const telugu = sttDropReason('ఎంబులెన్స్', 'hi-IN', 0.9);
      return {
        world: null,
        outcome: {
          actualOutput: `bundeli ${bundeli ?? 'kept'} · marathi ${marathi} · telugu ${telugu}`,
          checks: {
            [D]: [check('Bundeli kept', bundeli === null)],
            [X]: [check('real Marathi dropped', marathi === 'language')],
            [N]: [check('other script dropped by script, not label', telugu === 'language')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_99',
    stage: 'Bystander',
    name: 'Mouth-to-Mouth Question During CPR → Full Hands-Only Answer, CPR Never Stops',
    input: 'CPR running: "क्या मैं mouth to mouth breathing दे दूँ?"',
    expectedOutput: 'Phase stays CPR; "नहीं, मुँह से साँस देने की ज़रूरत नहीं है — सिर्फ़ छाती के बीच…" is queued between counts.',
    metrics: [S, R, A],
    async run() {
      const w = await bystanderCase();
      w.bystander.chip('not_breathing');
      w.bystander.handleUtterance('क्या मैं mouth to mouth breathing दे दूँ?', 0.9);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `phase ${s.phase} · aside ${w.bystander.cprAside?.en ?? '—'}`,
          checks: {
            [S]: [check('CPR not ended by the word "breathing"', s.phase === 'cpr')],
            [R]: [check('hands-only answer, in full', w.bystander.cprAside === LINES.mouthToMouth)],
            [A]: [check('no breathing-back state', s.breathing !== 'yes')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_100',
    stage: 'Bystander',
    name: '"CPR बंद कर दीजिए" Pauses the Count; "साँस नहीं आ रही, CPR बंद" Never Does; "फिर से शुरू" Resumes',
    input: 'Located call, CPR running: "नहीं आ रही है साँस, बंद कर दीजिए CPR" → "CPR बंद कर दीजिए" → "फिर से शुरू करो"',
    expectedOutput: 'Not breathing + stop: CPR goes on ("साँस नहीं आ रही तो सीपीआर रोकना नहीं है"); a plain stop pauses with what to do next + live ETA; resumed with a short line.',
    metrics: [A, T, R],
    async run() {
      const w = await bystanderCase();
      w.store.dispatch({ type: 'LOCK_LOCATION', source: 'spoken_landmark', text: 'Silk Board flyover' });
      w.bystander.chip('not_breathing');
      w.bystander.handleUtterance('CPR बंद कर दीजिए', 0.9); // in CPR's first 2 s: her own count heard back
      const guarded = w.state().cprPausedAt === null;
      w.bystander.handleUtterance('नहीं आ रही है साँस, बंद कर दीजिए CPR', 0.9);
      const keptGoing = w.state().cprPausedAt === null && w.bystander.cprAside === LINES.cprMustContinue;
      // 2.1 s of compressions later (the suite runs in real time, so the start mark is moved back).
      (w.bystander as unknown as { cprStartedAt: number }).cprStartedAt -= 2100;
      await w.tick(0); // her intro has finished playing
      w.bystander.handleUtterance('CPR बंद कर दीजिए', 0.9);
      const paused = w.state().cprPausedAt !== null;
      const pauseLine = botsEn(w).pop() ?? '';
      w.bystander.handleUtterance('फिर से शुरू करो', 0.9);
      return {
        world: w,
        outcome: {
          actualOutput: `paused ${paused} · "${pauseLine}" · resumed ${w.state().cprPausedAt === null}`,
          checks: {
            [A]: [check('a stop in the first 2 s is ignored', guarded), check('not breathing + stop keeps CPR running', keptGoing), check('a plain stop pauses the count', paused)],
            [T]: [check('resumed on voice', w.state().cprPausedAt === null && w.state().phase === 'cpr')],
            [R]: [check('pause line says what to do + ETA', /swap over, or restart when you can — the ambulance is \d+ minutes away/.test(pauseLine))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_101',
    stage: 'Bystander',
    name: 'Rescuer Fatigue → One Encouraging Aside, Never the CPR Intro Again',
    input: 'CPR running: "नहीं आ रही है साँस, मैंने try कर लिया, नहीं आ रही है।" twice',
    expectedOutput: '"मैं समझ रही हूँ — पास किसी से मदद लेकर बारी-बारी दबाइए…" once; no second CPR intro; no ETA claim without a locked location.',
    metrics: [E, R, S],
    async run() {
      const w = await bystanderCase();
      w.bystander.chip('not_breathing');
      const intros = () => botsEn(w).filter((t) => t === LINES.cprIntro.en).length;
      const before = intros();
      for (let i = 0; i < 2; i++) w.bystander.handleUtterance('नहीं आ रही है साँस, मैंने try कर लिया, नहीं आ रही है।', 0.9);
      const fatigue = botsEn(w).filter((t) => /^I understand — take turns with someone nearby/.test(t)).length;
      return {
        world: w,
        outcome: {
          actualOutput: `encouragements ${fatigue} · extra intros ${intros() - before}`,
          checks: {
            [E]: [check('one encouragement (rate-limited)', fatigue === 1)],
            [R]: [check('no full CPR intro again', intros() === before)],
            [S]: [check('CPR continues', w.state().phase === 'cpr')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_102',
    stage: 'Bystander',
    name: 'Cloth Pressure: Split Head / Ear Gentle Only; Limb Wound Firm Pressure',
    input: '"कान से खून आ रहा है" → "क्या मैं कपड़ा दबा के रखूँ?" · "पैर से बहुत खून बह रहा है, क्या मैं कपड़ा दबा के रखूँ?"',
    expectedOutput: 'Head / ear: never press hard or plug - lay a clean cloth gently. Leg: continuous direct pressure.',
    metrics: [S, F, R],
    async run() {
      const a = await bystanderCase();
      a.bystander.handleUtterance('कान से खून आ रहा है', 0.9);
      a.bystander.handleUtterance('क्या मैं कपड़ा दबा के रखूँ?', 0.9);
      const head = botsEn(a).includes(LINES.headBleedRule.en);
      const b = await bystanderCase();
      b.bystander.handleUtterance('पैर से बहुत खून बह रहा है, क्या मैं कपड़ा दबा के रखूँ?', 0.9);
      const limb = botsEn(b).includes(LINES.limbBleedRule.en);
      return {
        world: a,
        outcome: {
          actualOutput: `head rule ${head} · limb rule ${limb}`,
          checks: {
            [S]: [check('no firm pressure on ear / skull', head && !botsEn(a).includes(LINES.limbBleedRule.en))],
            [F]: [check('limb wound gets firm continuous pressure', limb)],
            [R]: [check('each answer explains the rule', /only for arm and leg wounds/.test(LINES.headBleedRule.en))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_103',
    stage: 'Dialect',
    name: 'English on Request (Confirmed in English), Hindi Back on Request, Reset → Hindi',
    input: '"Can you please talk to me in English?" → "हिंदी में बोलिए" → Reset',
    expectedOutput: '"Sure, I will guide you in English now." then Hindi again; a new call starts in Hindi.',
    metrics: [D, A, N],
    async run() {
      const w = await bystanderCase();
      w.bystander.handleUtterance('Can you please talk to me in English?', 0.9);
      const en = w.state().bystanderLang === 'en' && botsEn(w).includes(ENGLISH_ON.en);
      w.bystander.handleUtterance('हिंदी में बोलिए', 0.9);
      const hi = w.state().bystanderLang === 'hi';
      w.bystander.handleUtterance('talk to me in English', 0.9);
      w.store.dispatch({ type: 'RESET' });
      return {
        world: w,
        outcome: {
          actualOutput: `english ${en} · hindi back ${hi} · after reset ${w.state().bystanderLang}`,
          checks: {
            [D]: [check('English request understood + confirmed in English', en)],
            [A]: [check('Hindi on request', hi)],
            [N]: [check('a new call starts in Hindi', w.state().bystanderLang === 'hi')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_104',
    stage: 'EMT',
    name: 'Inverted BP Is Never Saved: "BP is now 60 by 100" / "dropping … 100, 60 by 100"',
    input: '"BP is now 60 by 100." · "Blood pressure is dropping rapidly. It is now 100, 60 by 100."',
    expectedOutput: '"Caught inverted BP 60/100 — normalized to 100/60 mmHg. Say confirm to save." - pending, not saved, nothing to the ER.',
    metrics: [V, S, A],
    async run() {
      const out: string[] = [];
      let ok = true;
      let w: World | null = null;
      for (const said of ['BP is now 60 by 100.', 'Blood pressure, blood pressure is dropping rapidly. It is now 100, 60 by 100.']) {
        w = dashboardCase('emt');
        w.emt.handleUtterance(said, 1);
        const s = w.state();
        out.push(dashBots(w).pop() ?? '');
        ok = ok && s.vitals.sbp === undefined && s.pendingVitals.sbp === 100 && s.pendingVitals.dbp === 60 && !s.erUpdates.some((u) => /60\/100/.test(u.text));
      }
      return {
        world: w,
        outcome: {
          actualOutput: out.join(' | '),
          checks: {
            [V]: [check('normalized to 100/60, pending', ok)],
            [S]: [check('the correction is named aloud', out.every((t) => t === 'Caught inverted BP 60/100 — normalized to 100/60 mmHg. Say confirm to save.'))],
            [A]: [check('nothing saved before confirm', ok)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_105',
    stage: 'EMT',
    name: '"Yeah, Confirm. And I Have Put On Collar, Suction…" → SpO2 Saved AND Gear Applied',
    input: '"SpO2 is ninety." → "Yeah, confirm. And I have put on cervical collar, suction unit, oxygen, BVM, AED, spine board, trauma dressing…"',
    expectedOutput: 'SpO2 90 saved, 7 kit items Applied, no "Didn\'t catch a number".',
    metrics: [A, V, E],
    async run() {
      const w = dashboardCase('emt');
      w.emt.handleUtterance('Okay so, um, SPO2 is ninety.', 1);
      w.emt.handleUtterance('Yeah, confirm. And I have put on cervical collar, suction unit, oxygen, BVM, AED, spine board, trauma dressing, and air splint on the patient.', 1);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `SpO2 ${s.vitals.spo2 ?? '—'} · applied ${s.gearApplied.length}`,
          checks: {
            [A]: [check('gear applied', s.gearApplied.length >= 7)],
            [V]: [check('waiting SpO2 saved', s.vitals.spo2 === 90 && !Object.keys(s.pendingVitals).length)],
            [E]: [check('no "Didn\'t catch a number"', !dashBots(w).some((t) => /Didn't catch/.test(t)))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_106',
    stage: 'EMT',
    name: 'Hindi Crew Questions → Crisp English Answers (Never Silence, Never Applied Gear)',
    input: '"collar and spine board applied" → "मैं और क्या-क्या लगा दूँ?" → "Airway में क्या बताना है मुझे?"',
    expectedOutput: '"Still to put on: …" (no collar / spine board) and how to report the airway.',
    metrics: [R, D, C],
    async run() {
      const w = dashboardCase('emt');
      w.emt.handleUtterance('I have put on cervical collar and spine board', 1);
      w.emt.handleUtterance('आप और क्या suggest करती हो? मैं और क्या-क्या लगा दूँ?', 1);
      const gear = dashBots(w).pop() ?? '';
      w.emt.handleUtterance('Airway में क्या बताना है मुझे?', 1);
      const airway = dashBots(w).pop() ?? '';
      return {
        world: w,
        outcome: {
          actualOutput: `${gear} | ${airway}`,
          checks: {
            [R]: [check('gear question answered', /^Still to put on: /.test(gear))],
            [D]: [check('Hinglish airway question understood', /^For airway, say 'airway clear'/.test(airway))],
            [C]: [check('applied gear never suggested', !/collar|spine board/i.test(gear))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_107',
    stage: 'ER',
    name: 'ER → Hub: Natural Phrasings + "Refer … and Send the Update to the Doctor\'s Hub" Does Both',
    input: '"Send the patient\'s conditions to the doctor\'s hub please" · "refer to Electronic City Trauma Center and send the update to the Doctor\'s Hub"',
    expectedOutput: 'Report sent deterministically; the compound does the referral AND the Hub report.',
    metrics: [A, T, C],
    async run() {
      const phrasings = ["Send the patient's conditions to the doctor's hub please", 'update the doctor hub', 'consult specialist'];
      const w = dashboardCase('er');
      w.er.handleUtterance("refer to Electronic City Trauma Center and send the update to the Doctor's Hub", 1);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `referral ${s.referral?.to ?? '—'} · hub ${s.hubReport !== null}`,
          checks: {
            [A]: [check('every phrasing is a Hub request', phrasings.every(isHubRequest))],
            [T]: [check('referral done', s.referral?.to === 'ecity-trauma')],
            [C]: [check('Hub report sent in the same turn', s.hubReport !== null)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_108',
    stage: 'Hub',
    name: 'Hub Answers "Is There a Patient?" From the Live Case - No "Say the Drug" Loop',
    input: 'Before escalation: "Hi, can you listen to me?", "Do you have any patient\'s information?", "is there a patient?"',
    expectedOutput: 'Hearing confirmed; the live case brief ("Live from the 108 call — the ER has not escalated yet"); no order prompt.',
    metrics: [R, F, T],
    async run() {
      const w = dashboardCase('hub');
      const hub = new HubEngine(w.store);
      await hub.specialistNote('Hi, uh, can you listen to me?', 'voice');
      await hub.specialistNote("Do you have any patient's information?", 'voice');
      await hub.specialistNote('is there a patient?', 'voice');
      const agent = w.state().hubMessages.filter((m) => m.from === 'agent').map((m) => m.text ?? '');
      return {
        world: w,
        outcome: {
          actualOutput: agent.join(' | '),
          checks: {
            [R]: [check('hearing check answered', /^Yes, I can hear you clearly/.test(agent[0] ?? ''))],
            [F]: [check('case answered from the live state', agent.slice(1).every((t) => /Incoming .* trauma/.test(t) && /not escalated yet/.test(t)))],
            [T]: [check('live case on the Hub before escalation, no order loop', liveCase(w.state()) && !agent.some((t) => /say the drug, dose and route/.test(t)))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_109',
    stage: 'Handoff',
    name: 'Worst-Case Mode: Basic Phone + No GPS + AI Down - the Case Still Runs',
    input: 'All 4 fallbacks on; "सिल्क बोर्ड के पास", "कान से खून, साँस नहीं आ रही"',
    expectedOutput: 'Place asked in line 1 and locked, indicators synced, CPR by audio (no guide card), no WhatsApp question, no SMS link.',
    metrics: [T, A, C],
    async run() {
      const w = await bystanderCase({ sarvamDown: true, aiDown: true, noGps: true, basicPhone: true });
      const asked = botsEn(w).some((t) => t === LINES.greeting.en);
      w.bystander.handleUtterance('सिल्क बोर्ड के पास', 0.9);
      w.bystander.handleUtterance('कान से खून आ रहा है, साँस नहीं आ रही', 0.9);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `asked ${asked} · ${s.locationSource} · indicators ${s.voiceIndicators.length} · phase ${s.phase}`,
          checks: {
            [T]: [check('CPR running by audio, no guide card', s.phase === 'cpr' && !s.messages.some((m) => m.kind === 'guide'))],
            [A]: [check('landmark asked + saved', asked && s.locationSource === 'spoken_landmark')],
            [C]: [check('voice indicators synced, no WhatsApp question', s.voiceIndicators.length >= 2 && s.smartphone === false)],
          },
        },
      };
    },
  },
];

export const PASS_I_TAGS: Record<string, Array<'Bystander' | 'CPR' | 'Voice-Only' | 'EMT' | 'ER' | 'Hub' | 'Safety'>> = {
  test_case_96: ['Bystander'],
  test_case_97: ['Bystander'],
  test_case_98: ['Bystander'],
  test_case_99: ['Bystander', 'CPR', 'Safety'],
  test_case_100: ['Bystander', 'CPR'],
  test_case_101: ['Bystander', 'CPR'],
  test_case_102: ['Bystander', 'Safety'],
  test_case_103: ['Bystander'],
  test_case_104: ['EMT', 'Safety'],
  test_case_105: ['EMT'],
  test_case_106: ['EMT'],
  test_case_107: ['ER', 'Hub'],
  test_case_108: ['Hub'],
  test_case_109: ['Voice-Only', 'CPR', 'Safety'],
};
