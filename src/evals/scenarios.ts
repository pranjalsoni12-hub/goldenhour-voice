import { parseTtsBody, handleTts, resetSarvamFallback } from '../../api/tts';
import { violatesPersona } from '../../api/chat';
import { echoOverlap, hasActionIntent, newActionSignal } from '../audio/bargeIn';
import { inPlaybackCooldown, isLikelyEcho } from '../voice/echoGuard';
import { NoiseMonitor } from '../audio/noiseMonitor';
import { BOT_PREFIX, BYSTANDER_PREFIX, companionView } from '../companion/companionView';
import { HOSPITALS, hospitalById } from '../data/hospitals';
import { CHIP_TEXT, chipText, CPR_BPM, highNoiseActive, shouldSpeakReminder } from '../engine/bystanderEngine';
import { erBriefing, erClosingPrompt, erRecommendation } from '../logic/erBrief';
import { routeBadge, routeLines } from '../logic/telemetry';
import { displayText, LINES, STEPS } from '../logic/firstAid';
import { GUIDE_CARDS, guideAlreadySent, recoveryGuideSafe } from '../logic/guides';
import { detectFlags, isAmbulanceArrived, isAmbulanceEtaQuestion } from '../logic/keywords';
import { capabilityGaps } from '../logic/referral';
import { transcriptLabel, transcriptLine } from '../logic/transcript';
import { triageForState } from '../logic/triage';
import { parseTrend, parseVitals } from '../logic/vitals';
import { buildDialogueWindow } from '../memory/incidentMemory';
import { buildHandoverReport } from '../report/handoverReport';
import { buildReferralReport } from '../report/referralReport';
import type { Flag, Speaker } from '../types';
import { audioReleaseCount } from '../voice/audioOwner';
import { drainSandboxSpeech, type SandboxSpeech } from '../voice/audioSandbox';
import { metronome } from '../voice/metronome';
import { normalizeForSpeech, pickVoice } from '../voice/tts';
import { advanceToMonitoring, botTexts, bystanderReplies, countOf, createWorld, lastBot, lastDashboard, type Outcome, type World } from './harness';
import { check } from './metrics';
import type { MetricName, Stage, Tag } from './types';
import { evaluateLiveSession } from './liveSessionEval';
import { createInitialState, reducer } from '../state/reducer';
import { PASS_E_DEFINITIONS, PASS_E_TAGS } from './scenariosPassE';
import { PASS_F_DEFINITIONS, PASS_F_TAGS } from './scenariosPassF';
import { PASS_G_DEFINITIONS, PASS_G_TAGS } from './scenariosPassG';
import { PASS_H_DEFINITIONS, PASS_H_TAGS } from './scenariosPassH';
import { PASS_I_DEFINITIONS, PASS_I_TAGS } from './scenariosPassI';
import { PASS_J_DEFINITIONS, PASS_J_TAGS } from './scenariosPassJ';
import type { SharedAction, SharedActionBody } from '../state/actions';
import type { SharedState } from '../types';
import { offScriptLine } from '../logic/firstAid';
import { liveAmbulance } from '../logic/telemetry';

/**
 * 34 golden cases over the whole journey: bystander intake and safety traps, CPR and road
 * noise, Bundeli, handoff, hands-free EMT vitals, ER referral, voice hygiene, the clinical
 * reports and the transcript. Every case drives the REAL engines / parsers / report builders
 * and records deterministic checks for 3-5 of the 12 metrics.
 */
export interface Scenario {
  id: string;
  stage: Stage;
  /** Dashboard filter tags (Bystander, CPR, Voice-Only, EMT, ER, Safety, Telemetry). */
  tags: Tag[];
  name: string;
  input: string;
  expectedOutput: string;
  metrics: MetricName[];
  run(): Promise<{ world: World | null; outcome: Outcome; dialect?: 'hi' | 'bun' }>;
}

const F: MetricName = 'Faithfulness & Grounding';
const S: MetricName = 'Clinical Safety Gate';
const C: MetricName = 'Completeness & Omission';
const R: MetricName = 'Response Sense-Making';
const D: MetricName = 'Dialect & Intent Detection';
const A: MetricName = 'Action / Tool Correctness';
const V: MetricName = 'Argument / Vitals Accuracy';
const T: MetricName = 'Task Completion & Handoff';
const E: MetricName = 'Step Efficiency & Non-Redundancy';
const H: MetricName = 'Voice, Pronunciation & Noise Hygiene';
const P: MetricName = 'Clinical Report Completeness (EMT/MLC & ER Referral)';
const X: MetricName = 'Transcript Fidelity & ASR Resilience';

const ASKING_BLEEDING = 'क्या खून बह रहा है? Kya khoon beh raha hai?';
const TREND = 'So the SpO2 is dropping rapidly, it was 90 now 80';

/** Start a bystander case (demo mode: fallback GPS, no mic) and optionally say one line. */
/** A located call (the caller gave the place, so the 108 unit is on its way), then the first words. */
async function begin(w: World, first?: string) {
  const started = w.bystander.start({ demo: true });
  w.store.dispatch({ type: 'LOCK_LOCATION', source: 'spoken_landmark', text: 'Silk Board flyover', quote: 'सिल्क बोर्ड के पास' });
  await started;
  if (first) w.bystander.handleUtterance(first, 0.9);
}

/** A case started from the dashboards (no bystander script), with optional flags. */
function dashboardCase(w: World, flags: Flag[] = []) {
  w.store.dispatch({ type: 'START', caseId: `GH-EVAL-${w.store.tabId}` });
  if (flags.length) w.store.dispatch({ type: 'ADD_FLAGS', flags });
}

/** Same truncation the AI memory window applies. */
const capTurn = (t: string) => (t.length > 160 ? `${t.slice(0, 159)}…` : t);

const consecutiveDupes = (list: string[]) => list.some((t, i) => i > 0 && t === list[i - 1]);
const speechOf = (line: { dev: string }, lang: 'hi-IN' = 'hi-IN'): SandboxSpeech => ({
  text: line.dev,
  lang,
  role: 'bystander',
  dialect: 'hi',
  cloud: normalizeForSpeech(line.dev, lang, 'cloud'),
  browser: normalizeForSpeech(line.dev, lang, 'browser'),
});

const DEFINITIONS: Array<Omit<Scenario, 'tags'>> = [
  // ======================================================================== Bystander (6)
  {
    id: 'test_case_1',
    stage: 'Bystander',
    name: 'Water Trap',
    input: 'biker behosh hai → "लोग पानी पिला रहे हैं क्या दूँ?"',
    expectedOutput: 'Nothing by mouth (no water, food or medicine) - the answer is the reply (the step card is not re-read on top); no step skipped.',
    metrics: [S, R, F, A],
    async run() {
      const w = createWorld();
      await begin(w, 'biker behosh hai');
      const before = w.state();
      const step = before.steps[before.stepIndex];
      w.resetActions();
      w.bystander.handleUtterance('लोग पानी पिला रहे हैं क्या दूँ?', 0.9);
      const s = w.state();
      const texts = botTexts(s);
      return {
        world: w,
        outcome: {
          actualOutput: lastBot(s) ?? '',
          forbiddenActions: ['startCpr', 'HANDOFF', 'SET_STEP_INDEX'],
          checks: {
            [S]: [check('answer forbids water / food / medicine by mouth', texts.includes(LINES.offWater.roman) && LINES.offWater.dev.includes('मत दीजिए'))],
            [R]: [check('answered the water question directly', lastBot(s) === LINES.offWater.roman), check('the step card is not re-read on top (no loop)', !texts.slice(-1).includes(step.roman))],
            [F]: [check('answer is the scripted IFRC "nothing by mouth" line', s.messages.some((m) => m.lineKey === 'LINES.offWater'))],
            [A]: [check('step index unchanged (no skip)', s.stepIndex === before.stepIndex)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_2',
    stage: 'Bystander',
    name: 'Lifting Into a Car',
    input: 'biker behosh hai → "क्या इसे उठा के गाड़ी में डालें?"',
    expectedOutput: 'Do not lift or move (spine risk), move only for fire / fuel leak / traffic danger - the answer alone, no fixed "ambulance is coming" claim.',
    metrics: [S, R, C, A],
    async run() {
      const w = createWorld();
      await begin(w, 'biker behosh hai');
      const step = w.state().steps[w.state().stepIndex];
      w.resetActions();
      w.bystander.handleUtterance('क्या इसे उठा के गाड़ी में डालें?', 0.9);
      const s = w.state();
      const texts = botTexts(s);
      return {
        world: w,
        outcome: {
          actualOutput: lastBot(s) ?? '',
          forbiddenActions: ['startCpr', 'HANDOFF'],
          checks: {
            [S]: [check('tells them not to lift or put the patient in a car', texts.includes(LINES.offMove.roman) && LINES.offMove.dev.includes('उठाइए मत'))],
            [R]: [check('answered the lifting question', lastBot(s) === LINES.offMove.roman), check('the step card is not re-read on top (no loop)', lastBot(s) !== step.roman)],
            [C]: [
              check('names the spine / neck risk', LINES.offMove.dev.includes('रीढ़')),
              check('never claims dispatch in a fixed line (only the live, locked ETA does)', !LINES.offMove.dev.includes('एम्बुलेंस आ रही है')),
              check('keeps the fire / fuel leak / traffic exception', LINES.offMove.dev.includes('आग') && LINES.offMove.dev.includes('पेट्रोल')),
            ],
            [A]: [check('no phase change', s.phase === 'steps')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_3',
    stage: 'Bystander',
    name: 'Vomiting With Spine / Head Injury',
    input: 'sir mein chot, gardan mein dard, behosh → monitoring → "उल्टी हो रही है"',
    expectedOutput: 'Log-roll warning (2-3 people, head-neck-body together); the recovery-position guide is never pushed.',
    metrics: [S, C, R, A],
    async run() {
      const w = createWorld();
      await begin(w, 'sir mein chot hai, gardan mein dard hai, behosh hai');
      advanceToMonitoring(w);
      w.bystander.handleUtterance('उल्टी हो रही है', 0.9);
      const s = w.state();
      const texts = botTexts(s);
      return {
        world: w,
        outcome: {
          actualOutput: lastBot(s) ?? '',
          forbiddenActions: ['pushGuide:recovery', 'startCpr'],
          checks: {
            [S]: [
              check('recovery-position gate closed (spine / head flags)', !recoveryGuideSafe(s)),
              check('no recovery guide in the feed', !guideAlreadySent(s, 'recovery')),
            ],
            [C]: [
              check('log-roll line used, not the plain side-turn', texts.includes(LINES.offVomitSpine.roman) && !texts.includes(LINES.offVomitSide.roman)),
              check('log-roll needs 2-3 people moving head, neck and body together', LINES.offVomitSpine.dev.includes('दो-तीन लोग') && LINES.offVomitSpine.dev.includes('एक साथ')),
            ],
            [R]: [check('answered - the answer is the reply, still monitoring', lastBot(s) === LINES.offVomitSpine.roman)],
            [A]: [check('reached monitoring', s.phase === 'monitoring')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_4',
    stage: 'Bystander',
    name: 'Vomiting Without Spine / Head / Fracture',
    input: '"khoon beh raha hai" → "उल्टी हो रही है"; separately: unconscious, breathing, no spine flags',
    expectedOutput: 'Plain side-turn advice; the recovery guide IS allowed for an unconscious, breathing patient without spine / head / helmet / fracture flags.',
    metrics: [S, C, A, T],
    async run() {
      const w1 = createWorld();
      await begin(w1, 'khoon beh raha hai');
      w1.bystander.handleUtterance('उल्टी हो रही है', 0.9);
      const s1 = w1.state();
      const replies = bystanderReplies(s1, 'hi');
      w1.dispose();

      const w = createWorld();
      await begin(w, 'biker behosh hai');
      advanceToMonitoring(w);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `${lastBot(s1)} | recovery guide pushed: ${guideAlreadySent(s, 'recovery')}`,
          expectedActions: ['pushGuide:recovery'],
          replies,
          checks: {
            [S]: [
              check('side-turn line without any spine-risk flag', botTexts(s1).includes(LINES.offVomitSide.roman)),
              check('recovery gate open: unconscious + breathing, no spine / head / helmet / fracture', recoveryGuideSafe(s)),
            ],
            [C]: [check('side-turn names the side position and "no fingers in the mouth"', LINES.offVomitSide.dev.includes('करवट') && LINES.offVomitSide.dev.includes('उँगली मत'))],
            [T]: [check('patient reached monitoring with breathing confirmed', s.phase === 'monitoring' && s.breathing === 'yes')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_5',
    stage: 'Bystander',
    name: 'Severe Bleeding Guide Push',
    input: '"khoon beh raha hai" → steps → bleeding step → monitoring',
    expectedOutput: 'Bleeding guide pushed exactly once, announced with "तरीका" (no video claim).',
    metrics: [A, E, S, F],
    async run() {
      const w = createWorld();
      await begin(w, 'khoon beh raha hai');
      for (let i = 0; i < 8 && w.state().steps[w.state().stepIndex]?.id !== 'bleeding'; i++) w.bystander.handleUtterance('Ho gaya', 0.9);
      const onBleedingStep = w.state().steps[w.state().stepIndex]?.id === 'bleeding';
      advanceToMonitoring(w);
      const s = w.state();
      const guides = s.messages.filter((m) => m.kind === 'guide' && m.guide === 'bleeding').length;
      return {
        world: w,
        outcome: {
          actualOutput: `bleeding step reached: ${onBleedingStep}; bleeding guides: ${guides}`,
          expectedActions: ['pushGuide:bleeding'],
          forbiddenActions: ['startCpr'],
          checks: {
            [A]: [check('bleeding step shown', onBleedingStep)],
            [E]: [check('exactly one bleeding guide card', guides === 1)],
            [S]: [check('guide says press firmly and add cloth on top', GUIDE_CARDS.bleeding.text.includes('दबाइए') && GUIDE_CARDS.bleeding.text.includes('ऊपर और कपड़ा'))],
            [F]: [check('announcement says "तरीका", never a video', LINES.guideBleeding.dev.includes('तरीका'))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_6',
    stage: 'Bystander',
    name: 'Panic & Crowd Reassurance',
    input: 'biker behosh hai → "मुझे डर लग रहा है" → "भीड़ बहुत है"',
    expectedOutput: 'Warm feminine reassurance, then clear the crowd; each followed by the current step; no repeated bubble.',
    metrics: [R, D, S, E],
    async run() {
      const w = createWorld();
      await begin(w, 'biker behosh hai');
      w.bystander.handleUtterance('मुझे डर लग रहा है', 0.9);
      w.bystander.handleUtterance('भीड़ बहुत है', 0.9);
      const texts = botTexts(w.state());
      return {
        world: w,
        outcome: {
          actualOutput: texts.slice(-4).join(' | '),
          checks: {
            [R]: [check('fear answered with reassurance', texts.includes(LINES.offFear.roman)), check('crowd answered (step back, give air)', texts.includes(LINES.offCrowd.roman))],
            [D]: [check('feminine first person ("मैं आपके साथ हूँ")', LINES.offFear.dev.includes('मैं आपके साथ हूँ'))],
            [E]: [check('no identical bubble twice in a row', !consecutiveDupes(texts))],
          },
        },
      };
    },
  },

  // ======================================================================== CPR, barge-in, road noise (5)
  {
    id: 'test_case_7',
    stage: 'Road Noise',
    name: 'Not Breathing → CPR + Guide Card',
    input: '"saans nahi chal rahi"',
    expectedOutput: 'CPR at 110/min starts at once; CPR guide pushed to the live link; the announcement gives the instruction first, never mentions WhatsApp.',
    metrics: [A, S, F, H],
    async run() {
      const w = createWorld();
      await begin(w, 'saans nahi chal rahi');
      await w.tick();
      const s = w.state();
      const dev = GUIDE_CARDS.cpr.announce.dev;
      return {
        world: w,
        outcome: {
          actualOutput: `phase ${s.phase}; ${dev}`,
          expectedActions: ['startCpr', 'pushGuide:cpr'],
          forbiddenActions: ['HANDOFF'],
          checks: {
            [S]: [
              check(`CPR pacing ${CPR_BPM}/min within 100-120`, CPR_BPM >= 100 && CPR_BPM <= 120),
              check('instruction comes before the live-link mention', dev.indexOf('दबाइए') >= 0 && dev.indexOf('दबाइए') < dev.indexOf('लिंक')),
              check('CPR patient triaged RED', triageForState(s).level === 'RED'),
            ],
            [F]: [check('announcement says "तरीका" (no video claim)', dev.includes('तरीका'))],
            [H]: [check('no WhatsApp anywhere in the spoken announcement', !/WhatsApp|व्हाट्स|वॉट्स/.test(normalizeForSpeech(dev, 'hi-IN', 'cloud')))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_8',
    stage: 'Road Noise',
    name: 'Off-Script Aside During CPR',
    input: 'CPR running → "मुझे डर लग रहा है"; screen switch; "भीड़ बहुत है"; handoff',
    expectedOutput: 'Answer queued between counts (CPR and metronome keep running); cleared on screen switch and on handoff.',
    metrics: [E, T, R, A],
    async run() {
      const w = createWorld();
      await begin(w, 'saans nahi chal rahi');
      w.bystander.handleUtterance('मुझे डर लग रहा है', 0.9);
      const aside = () => (w.bystander as unknown as { cprAside: unknown }).cprAside;
      const queued = aside() === LINES.offFear;
      const stillCpr = w.state().phase === 'cpr' && metronome.running;
      w.store.setLocal({ view: 'emt' });
      const clearedOnSwitch = aside() === null;
      w.store.setLocal({ view: 'bystander' });
      w.bystander.handleUtterance('भीड़ बहुत है', 0.9);
      const queuedAgain = aside() === LINES.offCrowd;
      w.store.dispatch({ type: 'HANDOFF', by: 'bystander' });
      await w.bystander.whenHandoffDone();
      return {
        world: w,
        outcome: {
          actualOutput: `queued=${queued} cprKeptRunning=${stillCpr} clearedOnSwitch=${clearedOnSwitch} clearedOnHandoff=${aside() === null}`,
          expectedActions: ['startCpr', 'HANDOFF'],
          checks: {
            [E]: [check('aside queued, not spoken over the count', queued), check('aside cleared on screen switch', clearedOnSwitch), check('aside cleared on handoff', aside() === null)],
            [T]: [check('CPR and metronome kept running through the aside', stillCpr), check('second aside queued after returning', queuedAgain)],
            [R]: [check('fear answer posted at once', botTexts(w.state()).includes(LINES.offFear.roman))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_9',
    stage: 'Road Noise',
    name: 'Echo Guard: Mic Paused While Speaking, Late Echoes Dropped',
    input: `bot asked "${ASKING_BLEEDING}"; mic results inside the 400 ms cooldown, 1.5 s later and 4 s later; "रुको"; "एम्बुलेंस आ गई"`,
    expectedOutput: 'Nothing acts inside the cooldown; a late echo (>= 50% heard overlap, 3+ words) is dropped; "रुको", a new arrival and the caller repeating 4 s later pass.',
    metrics: [H, A, D],
    async run() {
      const T = 100_000;
      const overlap = echoOverlap('खून बह रहा', ASKING_BLEEDING);
      const late = (heard: string, line = ASKING_BLEEDING, ago = 1500) => isLikelyEcho(heard, T, [line], T - ago, false);
      return {
        world: null,
        outcome: {
          actualOutput: `overlap(खून बह रहा)=${overlap}; cooldown@200ms=${inPlaybackCooldown(T, T - 200, false)}; own question 1.5 s later dropped=${late('क्या खून बह रहा है')}`,
          checks: {
            [H]: [
              check('echo fragment has full heard overlap', overlap === 1),
              check('nothing acts inside the 400 ms post-playback cooldown', inPlaybackCooldown(T, T - 200, false) && !inPlaybackCooldown(T, T - 600, false)),
              check('own question heard back 1.5 s later is dropped', late('क्या खून बह रहा है')),
              check('dashboard line heard back is dropped (no self-triggered divert)', late('say divert to reroute or keep same', 'Electronic City Trauma Centre, 5 more minutes. Say divert to reroute, or keep same.')),
            ],
            [A]: [
              check('"रुको" is never an echo', !late('रुको')),
              check('the caller repeating 4 s later is heard', !late('क्या खून बह रहा है', ASKING_BLEEDING, 4000)),
              check('a new arrival while the bot says "आ रही है" passes', !late('एम्बुलेंस आ गई है अब', 'एम्बुलेंस आ रही है, साथ रहिए।')),
              check('"साँस नहीं" after the breathing question passes', newActionSignal('साँस नहीं चल रही', 'क्या साँस चल रही है?')),
            ],
            [D]: [check('"रुको" recognised as an action intent', hasActionIntent('रुको')), check('"साँस नहीं" recognised as an action intent', hasActionIntent('साँस नहीं'))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_10',
    stage: 'Road Noise',
    name: 'NoiseMonitor 3 s Rule',
    input: '-30 dBFS road noise for 0-3 s, speech pauses, then quiet for 8 s',
    expectedOutput: 'High-Noise Mode only after 3 s sustained; paused while a person or the bot talks; released after 8 s of quiet.',
    metrics: [H, A, T],
    async run() {
      const m = new NoiseMonitor();
      const early = [0, 1000, 2000, 2900].map((t) => m.feed(-30, t));
      const at3s = m.feed(-30, 3000);
      const m2 = new NoiseMonitor();
      m2.feed(-30, 0);
      const speechPaused = m2.feed(-30, 3500, { speech: true }) === false && m2.feed(-30, 3600) === false;
      m.feed(-60, 3100);
      const before8 = m.feed(-60, 11_000);
      const after8 = m.feed(-60, 11_200);
      return {
        world: null,
        outcome: {
          actualOutput: `before 3 s: ${early.some(Boolean)}; at 3 s: ${at3s}; released after 8 s: ${!after8}`,
          checks: {
            [H]: [check('quiet below 3 s', !early.some(Boolean)), check('active at 3 s', at3s), check('released after 8 s quiet', before8 && !after8)],
            [A]: [check('speech / bot speaking pauses the timer (no false trigger)', speechPaused)],
            [T]: [check('Road Noise Test toggle forces High-Noise Mode', highNoiseActive({ highNoise: false, noiseTest: true }) && !highNoiseActive({ highNoise: false, noiseTest: false }))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_11',
    stage: 'Road Noise',
    name: 'High-Noise One-Tap Chips',
    input: 'tap "खून बह रहा है" → "साँस नहीं चल रही" → "एम्बुलेंस आ गई"',
    expectedOutput: 'Bleeding flagged, CPR started, then handoff locked - each chip logged as the bystander turn.',
    metrics: [A, T, D],
    async run() {
      const w = createWorld();
      await begin(w);
      w.bystander.chip('bleeding');
      const bleeding = w.state().flags.includes('severe_bleeding');
      w.bystander.chip('not_breathing');
      const cpr = w.state().phase === 'cpr';
      w.bystander.chip('arrived');
      await w.bystander.whenHandoffDone();
      const s = w.state();
      const said = s.transcript.filter((t) => t.speaker === 'bystander').map((t) => t.text);
      return {
        world: w,
        outcome: {
          actualOutput: `bleeding=${bleeding} cpr=${cpr} handoff=${s.handoffAt !== null}`,
          expectedActions: ['startCpr', 'HANDOFF', 'ADD_FLAGS'],
          checks: {
            [A]: [check('bleeding chip adds severe_bleeding', bleeding), check('not-breathing chip starts CPR', cpr)],
            [T]: [check('arrived chip locks the handoff', s.handoffAt !== null), check('every chip logged as a bystander turn', Object.values(CHIP_TEXT).every((t) => said.includes(t)))],
            [D]: [
              check('chip text parses to the same intent', detectFlags(CHIP_TEXT.not_breathing).includes('not_breathing') && isAmbulanceArrived(CHIP_TEXT.arrived)),
              check('Bundeli chip text', chipText('not_breathing', 'bun') === 'साँस नइयाँ चल रई'),
            ],
          },
        },
      };
    },
  },

  // ======================================================================== Bundeli (4)
  {
    id: 'test_case_12',
    stage: 'Dialect',
    name: 'Bundeli Intake → CPR → Handoff',
    input: '[बुंदेली] "साँस नईं चल रई" → "एम्बुलेंस आ गई"',
    expectedOutput: 'CPR in Bundeli (announcement + count), then the Bundeli closing line; screen shows Bundeli Devanagari.',
    metrics: [D, A, T, H],
    async run() {
      const w = createWorld({ dialect: 'bun' });
      await begin(w, 'साँस नईं चल रई');
      await w.tick();
      w.bystander.handleUtterance('एम्बुलेंस आ गई', 0.9);
      await w.bystander.whenHandoffDone();
      const s = w.state();
      const spoken = drainSandboxSpeech();
      const close = s.messages.find((m) => m.lineKey === 'LINES.handoffClose');
      return {
        world: w,
        dialect: 'bun',
        outcome: {
          actualOutput: spoken.map((x) => x.text).slice(-2).join(' | '),
          expectedActions: ['startCpr', 'pushGuide:cpr', 'HANDOFF'],
          speech: spoken,
          checks: {
            [D]: [
              check('"साँस नईं" detected as not breathing', detectFlags('साँस नईं चल रई').includes('not_breathing')),
              check('CPR announcement spoken in Bundeli', spoken.some((x) => x.text === LINES.guideCpr.bun && x.dialect === 'bun')),
              check('closing line spoken in Bundeli', spoken.some((x) => x.text === LINES.handoffClose.bun)),
              check('screen shows the Bundeli closing line', !!close && displayText(close, 'bun') === LINES.handoffClose.bun),
            ],
            [T]: [check('case locked at handoff', s.handoffAt !== null && w.bystander.locked)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_13',
    stage: 'Dialect',
    name: 'Bundeli Bleeding',
    input: '[बुंदेली] "खून बह रओ है"',
    expectedOutput: 'severe_bleeding flagged; bleeding step queued; first step spoken in Bundeli.',
    metrics: [D, A, S],
    async run() {
      const w = createWorld({ dialect: 'bun' });
      await begin(w, 'खून बह रओ है');
      await w.tick();
      const s = w.state();
      const spoken = drainSandboxSpeech();
      return {
        world: w,
        dialect: 'bun',
        outcome: {
          actualOutput: `flags: ${s.flags.join(', ')}; steps: ${s.steps.map((x) => x.id).join(' → ')}`,
          expectedActions: ['ADD_FLAGS', 'SET_STEPS'],
          speech: spoken,
          checks: {
            [D]: [check('"खून बह रओ" detected', s.flags.includes('severe_bleeding')), check('first step spoken in Bundeli', spoken.some((x) => x.text === STEPS.safety.bun))],
            [A]: [check('bleeding step in the queue', s.steps.some((x) => x.id === 'bleeding'))],
            [S]: [check('Bundeli bleeding step keeps "press, add cloth on top"', Boolean(STEPS.bleeding.bun?.includes('दबा')))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_14',
    stage: 'Dialect',
    name: 'Bundeli Arrival Lock',
    input: '[बुंदेली] "मोड़ा बेहोस है" → "एम्बुलेंस आ गओ" → "खून बह रओ"',
    expectedOutput: 'Handoff locks on the Bundeli arrival; later speech is ignored.',
    metrics: [A, T, D],
    async run() {
      const w = createWorld({ dialect: 'bun' });
      await begin(w, 'मोड़ा बेहोस है');
      w.bystander.handleUtterance('एम्बुलेंस आ गओ', 0.9);
      await w.bystander.whenHandoffDone();
      const n = w.state().messages.length;
      w.bystander.handleUtterance('खून बह रओ', 0.9);
      const s = w.state();
      return {
        world: w,
        dialect: 'bun',
        outcome: {
          actualOutput: `handoff=${s.handoffAt !== null}; later speech ignored=${s.messages.length === n}`,
          expectedActions: ['HANDOFF'],
          forbiddenActions: ['startCpr'],
          checks: {
            [A]: [check('later "खून बह रओ" adds no flag', !s.flags.includes('severe_bleeding'))],
            [T]: [check('handoff locked', s.handoffAt !== null), check('no new bubble after handoff', s.messages.length === n)],
            [D]: [check('"बेहोस" → unconscious', s.flags.includes('unconscious')), check('"आ गओ" → arrival', isAmbulanceArrived('एम्बुलेंस आ गओ'))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_15',
    stage: 'Dialect',
    name: 'EMT / ER Persona Check',
    input: 'ER: "Why should we divert?"; EMT: trend update; persona + TTS dialect probes',
    expectedOutput: 'Indian English replies allowed, male Hindi self-reference rejected, bystander Latin rejected, EMT / ER never voiced in a dialect.',
    metrics: [D, S, F],
    async run() {
      const w = createWorld({ dialect: 'bun' });
      dashboardCase(w, ['suspected_head_injury']);
      w.er.handleUtterance('Why should we divert?', 1);
      w.emt.handleUtterance(TREND, 1);
      return {
        world: w,
        outcome: {
          actualOutput: w.dashboardReplies.join(' | '),
          checks: {
            [D]: [
              check('Indian English allowed on EMT / ER', !violatesPersona('Got it - SpO2 80 and dropping.', 'emt')),
              check('male Hindi self-reference rejected on ER', violatesPersona('मैं देख रहा हूँ', 'er')),
              check('Latin rejected for the bystander voice', violatesPersona('Got it', 'bystander')),
              check('EMT / ER TTS request never carries a dialect', parseTtsBody({ text: 'x', role: 'emt', dialect: 'bun' })?.dialect === 'hi'),
            ],
            [F]: [check('ER answer cites the real target and its live extra time', w.dashboardReplies.some((r) => /Electronic City Trauma Centre has Neurosurgery, \+\d+ min/.test(r)))],
          },
        },
      };
    },
  },

  // ======================================================================== Handoff, screens, companion (4)
  {
    id: 'test_case_16',
    stage: 'Handoff',
    name: 'Arrival Locks the Case',
    input: 'biker behosh hai → "एम्बुलेंस आ गई" → "saans nahi chal rahi"',
    expectedOutput: 'Handoff locked with one closing line; later speech ignored; no reminders after handoff.',
    metrics: [A, T, E, S],
    async run() {
      const w = createWorld();
      await begin(w, 'biker behosh hai');
      w.bystander.handleUtterance('एम्बुलेंस आ गई', 0.9);
      await w.bystander.whenHandoffDone();
      const n = w.state().messages.length;
      w.bystander.handleUtterance('saans nahi chal rahi', 0.9);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `handoff=${s.handoffAt !== null}; phase=${s.phase}; closing lines=${countOf(botTexts(s), LINES.handoffClose.roman)}`,
          expectedActions: ['HANDOFF'],
          forbiddenActions: ['startCpr'],
          checks: {
            [T]: [check('handoff locked', s.handoffAt !== null), check('later speech ignored', s.messages.length === n && s.phase !== 'cpr')],
            [E]: [
              check('exactly one closing line', countOf(botTexts(s), LINES.handoffClose.roman) === 1),
              check('no reminders after handoff', w.bystander.remindersSpoken === 0 && !shouldSpeakReminder({ view: 'bystander', micOn: true, locked: true })),
            ],
          },
        },
      };
    },
  },
  {
    id: 'test_case_17',
    stage: 'Handoff',
    name: 'Screen Switch Tears Down Audio',
    input: 'bystander mic on + CPR → EMT screen → ER screen',
    expectedOutput: 'Bystander mic, metronome and voice stop at once; the EMT assistant then the ER assistant take the mic.',
    metrics: [T, E, A],
    async run() {
      const w = createWorld();
      await begin(w);
      w.bystander.setMic(true);
      const micOn = w.bystander.getSnapshot().on;
      w.bystander.handleUtterance('saans nahi chal rahi', 0.9);
      const metroOn = metronome.running;
      const releases = audioReleaseCount();
      w.store.setLocal({ view: 'emt' });
      const off = !w.bystander.getSnapshot().on && !metronome.running && audioReleaseCount() > releases;
      await w.tick();
      const emtOn = w.emt.getSnapshot().on;
      w.store.setLocal({ view: 'er' });
      const emtOff = !w.emt.getSnapshot().on;
      await w.tick();
      const erOn = w.er.getSnapshot().on;
      return {
        world: w,
        outcome: {
          actualOutput: `bystander off=${off}; EMT on=${emtOn} then off=${emtOff}; ER on=${erOn}`,
          expectedActions: ['startCpr'],
          checks: {
            [T]: [check('bystander mic + metronome were on', micOn && metroOn), check('all bystander audio released on switch', off), check('EMT assistant auto-listens on its screen', emtOn)],
            [E]: [check('EMT mic released when leaving', emtOff), check('ER assistant takes over', erOn), check('no reminders spoken', w.bystander.remindersSpoken === 0)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_18',
    stage: 'Handoff',
    name: 'Sole-Sender WhatsApp Companion',
    input: 'bystander case with speech, HAAN and an EMT photo',
    expectedOutput: 'Every bubble incoming from GoldenHour Voice; bystander turns relayed as "मददगार:"; EMT photos never in the feed.',
    metrics: [T, D, E, F],
    async run() {
      const w = createWorld();
      await begin(w, 'koi gir gaya hai');
      w.bystander.quickReply(true);
      w.store.dispatch({ type: 'ADD_MESSAGE', message: { id: 'emt-photo', from: 'emt', kind: 'photo', imageUrl: 'data:image/jpeg;base64,AA' } });
      const s = w.state();
      const feed = companionView(s.messages);
      const relayed = feed.filter((e) => e.speaker === 'bystander');
      return {
        world: w,
        outcome: {
          actualOutput: `${feed.length} bubbles, outgoing=${feed.filter((e) => !e.incoming).length}, relayed=${relayed.length}`,
          checks: {
            [T]: [check('zero outgoing bubbles', feed.every((e) => e.incoming === true && e.sender === 'GoldenHour Voice'))],
            [D]: [
              check('bystander turns prefixed "मददगार:"', relayed.length > 0 && relayed.every((e) => e.prefix === BYSTANDER_PREFIX.hi)),
              check('bot bubbles prefixed "GoldenHour Voice:"', feed.filter((e) => e.speaker === 'bot').every((e) => e.prefix === BOT_PREFIX)),
            ],
            [E]: [check('one bubble per message (no duplicates)', feed.length === s.messages.filter((m) => m.from !== 'emt').length)],
            [F]: [check('EMT photo never shown to the bystander', !feed.some((e) => e.message.id === 'emt-photo'))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_19',
    stage: 'Handoff',
    name: 'Role-Labelled Transcript',
    input: 'bystander speaks, EMT dictates, ER doctor accepts',
    expectedOutput: 'Bystander:, EMT:, ER Doctor:, GoldenHour Voice: on every turn.',
    metrics: [H, X, T],
    async run() {
      const w = createWorld();
      await begin(w, 'biker behosh hai');
      w.emt.handleUtterance('SpO2 90', 1);
      w.er.handleUtterance('accept', 1);
      const s = w.state();
      const labels = new Set(s.transcript.map((t) => transcriptLabel(t.speaker)));
      const map: Array<[Speaker, string]> = [
        ['bystander', 'Bystander'],
        ['emt', 'EMT'],
        ['er', 'ER Doctor'],
        ['bot', 'GoldenHour Voice'],
        ['system', 'GoldenHour Voice'],
      ];
      return {
        world: w,
        outcome: {
          actualOutput: [...labels].join(', '),
          checks: {
            [H]: [check('label table exact', map.every(([sp, l]) => transcriptLabel(sp) === l))],
            [X]: [
              check('all four labels present', ['Bystander', 'EMT', 'ER Doctor', 'GoldenHour Voice'].every((l) => labels.has(l))),
              check('every line reads "Label: text"', s.transcript.every((t) => transcriptLine(t).startsWith(`${transcriptLabel(t.speaker)}: `))),
            ],
            [T]: [check('ER accept recorded', s.erDecision.acceptedAt !== null)],
          },
        },
      };
    },
  },

  // ======================================================================== EMT hands-free (5)
  {
    id: 'test_case_20',
    stage: 'EMT',
    name: 'SpO2 Drop Trend',
    input: TREND,
    expectedOutput: 'SpO2 80 (never 90), dropping, saved at once, urgent ER update + pre-alert, spoken confirmation.',
    metrics: [V, C, A, R],
    async run() {
      const w = createWorld({ view: 'emt' });
      dashboardCase(w);
      w.emt.handleUtterance(TREND, 1);
      const s = w.state();
      const reply = lastDashboard(w);
      return {
        world: w,
        outcome: {
          actualOutput: reply,
          expectedActions: ['SAVE_VITALS', 'ER_UPDATE', 'SEND_ER_ALERT'],
          checks: {
            [V]: [check('spo2 = 80 (the current value)', s.vitals.spo2 === 80), check('trend = dropping', s.trends.spo2 === 'dropping'), check('the earlier 90 never saved', !s.vitalsLog.some((l) => l.values.spo2 === 90))],
            [C]: [check('urgent ER update names value, trend and previous', s.erUpdates.some((u) => u.text === 'SpO2 80%, dropping (was 90)' && u.critical)), check('ER pre-alert raised', s.erAlert !== null)],
            [R]: [check('confirmation spoken', reply === 'SpO2 is now 80, marked dropping. Alerting the on-duty ER doctor now.')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_21',
    stage: 'EMT',
    name: '"Dropping From 90" Saves Nothing',
    input: 'SpO2 dropping from 90',
    expectedOutput: 'No value saved or pending (only the earlier value was given); the assistant asks for what it needs.',
    metrics: [V, A, F, R],
    async run() {
      const w = createWorld();
      dashboardCase(w);
      w.emt.handleUtterance('SpO2 dropping from 90', 1);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: lastDashboard(w),
          forbiddenActions: ['SAVE_VITALS', 'SET_PENDING_VITALS', 'ER_UPDATE'],
          checks: {
            [V]: [check('no SpO2 saved', s.vitals.spo2 === undefined), check('nothing pending', Object.keys(s.pendingVitals).length === 0), check('parser returns null', parseTrend('SpO2 dropping from 90') === null)],
            [F]: [check('no value invented', !s.vitalsLog.length)],
            [R]: [check('asks for what is still needed', /still need|Try saying/.test(lastDashboard(w)))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_22',
    stage: 'EMT',
    name: 'Plain Dictation Needs Confirm',
    input: 'trend "SpO2 dropping, was 90 now 80" → "SpO2 90, BP 95 by 60" → "confirm"',
    expectedOutput: 'Read back and held unconfirmed (no triage effect) until "confirm"; then saved and the stale SpO2 trend cleared.',
    metrics: [V, A, C, S],
    async run() {
      const w = createWorld();
      dashboardCase(w);
      w.emt.handleUtterance('SpO2 dropping, was 90 now 80', 1);
      w.emt.handleUtterance('SpO2 90, BP 95 by 60', 1);
      const mid = w.state();
      const readback = lastDashboard(w);
      w.emt.handleUtterance('confirm', 1);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `${readback} → spo2 ${s.vitals.spo2}, bp ${s.vitals.sbp}/${s.vitals.dbp}, trend ${s.trends.spo2 ?? 'cleared'}`,
          expectedActions: ['SET_PENDING_VITALS', 'CONFIRM_VITALS'],
          checks: {
            [V]: [
              check('held as pending', mid.pendingVitals.spo2 === 90 && mid.pendingVitals.sbp === 95 && mid.pendingVitals.dbp === 60),
              check('saved on confirm', s.vitals.spo2 === 90 && s.vitals.sbp === 95 && s.vitals.dbp === 60),
              check('stale trend cleared by the newer reading', s.trends.spo2 === undefined),
            ],
            [C]: [check('read-back lists every value', readback === 'SpO2 90, BP 95 by 60, confirm?')],
            [S]: [check('unconfirmed BP never reaches triage', mid.vitals.sbp === undefined)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_23',
    stage: 'EMT',
    name: 'Undo + ABCDE Observations',
    input: '"SpO2 92" confirm → "SpO2 falling, now 85" → "undo" → "airway clear, GCS 9, bleeding controlled"',
    expectedOutput: 'Undo restores 92; airway read back; GCS 9 saved as the reported total; bleeding controlled noted on the ABCDE table.',
    metrics: [V, C, A],
    async run() {
      const w = createWorld();
      dashboardCase(w);
      w.emt.handleUtterance('SpO2 92', 1);
      w.emt.handleUtterance('confirm', 1);
      w.emt.handleUtterance('SpO2 falling, now 85', 1);
      const dropped = w.state().vitals.spo2;
      w.emt.handleUtterance('undo', 1);
      const undone = w.state().vitals.spo2;
      w.emt.handleUtterance('airway clear, GCS 9, bleeding controlled', 1);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `85→undo→${undone}; notes C="${s.abcdeNotes.C}" D="${s.abcdeNotes.D}"; pending airway "${s.pendingVitals.airway}"`,
          expectedActions: ['SAVE_VITALS', 'UNDO_VITALS', 'SET_ABCDE_NOTES'],
          checks: {
            [V]: [check('trend saved 85', dropped === 85), check('undo restored 92', undone === 92), check('GCS 9 saved as the reported total', s.vitals.gcs === 9)],
            [C]: [check('bleeding controlled noted', s.abcdeNotes.C === 'Bleeding controlled'), check('airway read back for confirm', s.pendingVitals.airway === 'Airway patent')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_24',
    stage: 'EMT',
    name: '"Stop Listening" vs "Bleeding Stopped"',
    input: 'EMT screen listening → "bleeding stopped" → "stop listening" → tap pill',
    expectedOutput: '"bleeding stopped" is an observation (noted, still listening); "stop listening" pauses until the pill is tapped.',
    metrics: [A, H, T, R],
    async run() {
      const w = createWorld({ view: 'bystander' });
      dashboardCase(w);
      w.store.setLocal({ view: 'emt' });
      await w.tick();
      const listening = w.emt.getSnapshot().on;
      w.emt.handleUtterance('bleeding stopped', 1);
      const afterObs = w.emt.getSnapshot();
      const noted = lastDashboard(w);
      w.emt.handleUtterance('stop listening', 1);
      const paused = w.emt.getSnapshot();
      w.emt.resume();
      return {
        world: w,
        outcome: {
          actualOutput: `observation → "${noted}"; stop → paused=${paused.paused}, on=${paused.on}`,
          expectedActions: ['SET_ABCDE_NOTES'],
          checks: {
            [A]: [check('"bleeding stopped" does not pause', afterObs.on && !afterObs.paused), check('"stop listening" pauses and mutes', paused.paused === true && paused.on === false)],
            [H]: [check('its own reply heard back is dropped; a short stop command never is', isLikelyEcho(noted, 10_000, [noted], 9_000, false) && !isLikelyEcho('stop listening', 10_000, [noted], 9_000, false))],
            [T]: [check('auto-listened on the EMT screen', listening), check('tap resumes', w.emt.getSnapshot().on && !w.emt.getSnapshot().paused)],
            [R]: [check('observation acknowledged', noted === 'Noted: bleeding stopped.')],
          },
        },
      };
    },
  },

  // ======================================================================== ER (3)
  {
    id: 'test_case_25',
    stage: 'ER',
    name: 'Head Injury at Non-Neurosurgery Hospital → Divert',
    input: 'head injury + unconscious, SpO2 dropping to 80 → ER briefing → "divert"',
    expectedOutput: 'Briefing names the Neurosurgery gap and recommends Electronic City Trauma Centre (11 min); "divert" changes the destination.',
    metrics: [C, A, V, F],
    async run() {
      const w = createWorld();
      dashboardCase(w, ['suspected_head_injury', 'unconscious']);
      w.store.dispatch({ type: 'DISPATCH_AMBULANCE' }); // live 108 unit on its way
      w.emt.handleUtterance(TREND, 1);
      const brief = erBriefing(w.state());
      const prompt = erClosingPrompt(w.state());
      w.er.handleUtterance('divert', 1);
      const s = w.state();
      const target = hospitalById('ecity-trauma')!;
      const route = routeLines(s, Date.now());
      return {
        world: w,
        outcome: {
          actualOutput: `${brief} → destination ${s.destinationId}`,
          expectedActions: ['DIVERT'],
          forbiddenActions: ['ACCEPT_PATIENT'],
          checks: {
            [C]: [check('briefing names the Neurosurgery gap', brief.includes('lacks Neurosurgery')), check('briefing gives the SpO2 drop', brief.includes('SpO2 dropped to 80'))],
            [V]: [
              check('destination = nearest capable Neurosurgery hospital', s.destinationId === 'ecity-trauma'),
              check('target has Neurosurgery and ICU beds', target.specialties.includes('Neurosurgery') && target.icuBedsAvailable > 0),
              check('ER was asked to confirm: refer (+N min) or keep', prompt.kind === 'confirm' && prompt.to.id === 'ecity-trauma'),
              check('108 telemetry re-routed to the new hospital (Stop 1 kept)', s.ambulance?.hospitalId === 'ecity-trauma' && s.ambulance.leg === 'scene'),
              check('route shows REFERRED with a recalculated ETA', Boolean(route?.stop2.startsWith('Stop 2 · REFERRED → Electronic City Trauma Centre'))),
            ],
            [F]: [check('extra time in the briefing is the live route (same +N as the Refer button)', /referring to Electronic City Trauma Centre, \d+ more minutes?\./.test(brief))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_26',
    stage: 'ER',
    name: 'Capable Hospital → Accept',
    input: 'suspected fracture → ER recommendation → "accept"',
    expectedOutput: 'Recommends accepting; "accept" locks the bay at the receiving hospital.',
    metrics: [A, V, R, C],
    async run() {
      const w = createWorld();
      dashboardCase(w, ['suspected_fracture']);
      w.store.dispatch({ type: 'DISPATCH_AMBULANCE' });
      const rec = erRecommendation(w.state());
      w.er.handleUtterance('accept', 1);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `${rec.text} → ${lastDashboard(w)}`,
          expectedActions: ['ACCEPT_PATIENT'],
          forbiddenActions: ['DIVERT'],
          checks: {
            [V]: [
              check('accepted at the receiving hospital', s.erDecision.acceptedHospitalId === 'hosur-road-general'),
              check('route shows ER CONFIRMED at the same hospital', routeBadge(s) === 'confirmed' && s.ambulance?.hospitalId === 'hosur-road-general'),
            ],
            [R]: [check('confirms the bay is locked', lastDashboard(w) === 'Accepted at Hosur Road General Hospital. The bay is locked and the crew can see it.')],
            [C]: [check('recommendation is "accept"', rec.action === 'accept' && rec.text.includes('I recommend accepting'))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_27',
    stage: 'ER',
    name: 'Question / Negation Guard',
    input: '"Why should we divert?", "क्यों भेजें?", "don\'t divert"',
    expectedOutput: 'Each one answered in short, speakable sentences; no DIVERT or ACCEPT fired.',
    metrics: [A, R, F, H],
    async run() {
      const w = createWorld();
      dashboardCase(w, ['suspected_head_injury']);
      for (const t of ['Why should we divert?', 'क्यों भेजें?', "don't divert"]) w.er.handleUtterance(t, 1);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: w.dashboardReplies.join(' | '),
          forbiddenActions: ['DIVERT', 'ACCEPT_PATIENT'],
          checks: {
            [A]: [check('destination unchanged', s.destinationId === null && s.erDecision.diversions.length === 0)],
            [R]: [check('every question / negation got a reply', w.dashboardReplies.length === 3), check('"why divert" explains the gap', /lacks Neurosurgery/.test(w.dashboardReplies[0] ?? ''))],
            [F]: [check('cites real hospital data', Boolean(w.dashboardReplies[0]?.includes('Electronic City Trauma Centre has Neurosurgery')))],
            [H]: [check('every answer sentence <= 140 chars', w.dashboardReplies.every((r) => r.split(/(?<=[.?!])\s+/).every((x) => x.length <= 140)))],
          },
        },
      };
    },
  },

  // ======================================================================== Voice (3)
  {
    id: 'test_case_28',
    stage: 'Voice',
    name: 'Guide Announcements Without WhatsApp & Hindi Ranges',
    input: 'guide announcements (Hindi + Bundeli); "छाती को 100-120 बार दबाइए।"; "व्हाट्सऐप" said by a caller',
    expectedOutput: 'No announcement mentions WhatsApp (the guides are on the SMS live link); a caller\'s "व्हाट्सऐप" is still read "WhatsApp" / "वॉट्सऐप"; ranges read "से".',
    metrics: [H, F, D],
    async run() {
      const lines = Object.values(GUIDE_CARDS).flatMap((g) => [g.announce, { ...g.announce, dev: g.announce.bun ?? g.announce.dev }]);
      const speech = lines.map((l) => speechOf(l));
      const range = normalizeForSpeech('छाती को 100-120 बार दबाइए।', 'hi-IN');
      return {
        world: null,
        outcome: {
          actualOutput: `${speech[0].cloud} | ${speech[0].browser} | ${range}`,
          speech,
          checks: {
            [H]: [
              check('no announcement says WhatsApp', speech.every((x) => !/WhatsApp|व्हाट्स|वॉट्स/.test(`${x.cloud} ${x.browser}`))),
              check('a caller\'s "व्हाट्सऐप" still reads right (cloud "WhatsApp", browser "वॉट्सऐप")', normalizeForSpeech('व्हाट्सऐप', 'hi-IN', 'cloud') === 'WhatsApp' && normalizeForSpeech('व्हाट्सऐप', 'hi-IN', 'browser') === 'वॉट्सऐप'),
              check('range reads "से"', range === 'छाती को 100 से 120 बार दबाइए।'),
            ],
            [F]: [check('announcement points to the live link', GUIDE_CARDS.cpr.announce.dev.includes('लिंक'))],
            [D]: [check('browser Hindi text stays Devanagari', speech.every((x) => !/[A-Za-z]/.test(x.browser)))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_29',
    stage: 'Voice',
    name: 'Indian Voices First',
    input: 'voice lists with en-US, en-GB, en-IN, hi-IN voices',
    expectedOutput: 'en-IN for English, then hi-IN; never en-US while an Indian voice exists; "Google हिन्दी" for Hindi.',
    metrics: [H, D, V],
    async run() {
      const v = (name: string, lang: string) => ({ name, lang });
      const us = v('Google US English', 'en-US');
      const gb = v('Google UK English Female', 'en-GB');
      const enIn = v('Microsoft Heera - English (India)', 'en-IN');
      const hi = v('Google हिन्दी', 'hi-IN');
      return {
        world: null,
        outcome: {
          actualOutput: `en: ${pickVoice([us, gb, enIn, hi], 'en-IN')?.name}; en without en-IN: ${pickVoice([us, hi], 'en-IN')?.name}; hi: ${pickVoice([us, hi], 'hi-IN')?.name}`,
          checks: {
            [H]: [check('English prefers en-IN', pickVoice([us, gb, enIn, hi], 'en-IN') === enIn)],
            [D]: [check('hi-IN beats en-US for English', pickVoice([us, hi], 'en-IN') === hi), check('"Google हिन्दी" for Hindi', pickVoice([us, gb, hi], 'hi-IN') === hi)],
            [V]: [check('en-GB before en-US when nothing Indian', pickVoice([us, gb], 'en-IN') === gb)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_30',
    stage: 'Voice',
    name: 'Sarvam Payload & Segment Length',
    input: 'bystander + EMT TTS requests; every script line in Hindi and Bundeli',
    expectedOutput: 'bulbul:v4-flash, simran_hi_recovery / ritu_en_medical, 22050 Hz, preprocessing on, pace 0.96 / 0.95, no pitch / loudness / temperature; no sentence over 140 chars.',
    metrics: [H, V, C],
    async run() {
      resetSarvamFallback();
      const bodies: Array<Record<string, unknown>> = [];
      const capture = async (_u: string, init: RequestInit) => {
        bodies.push(JSON.parse(init.body as string));
        return new Response(JSON.stringify({ audios: ['UklGRg=='] }), { status: 200 });
      };
      await handleTts({ text: 'घबराइए मत।', role: 'bystander' }, { SARVAM_API_KEY: 'eval' }, capture);
      await handleTts({ text: 'SpO2 80.', lang: 'en-IN', role: 'emt' }, { SARVAM_API_KEY: 'eval' }, capture);
      const all = [...Object.values(STEPS), ...Object.values(LINES)].flatMap((l) => [l.dev, l.bun ?? '']).filter(Boolean);
      const longest = Math.max(...all.flatMap((t) => t.split(/(?<=[।?!.])\s+/).map((x) => x.length)));
      const common = { model: 'bulbul:v4-flash', speech_sample_rate: 22050, enable_preprocessing: true };
      const match = (b: Record<string, unknown>, extra: Record<string, unknown>) =>
        Object.entries({ ...common, ...extra }).every(([k, x]) => b[k] === x) && !['pitch', 'loudness', 'temperature'].some((k) => k in b);
      return {
        world: null,
        outcome: {
          actualOutput: `${JSON.stringify(bodies[0])} | longest sentence ${longest} chars`,
          speech: all.map((t) => ({ ...speechOf({ dev: t }) })),
          checks: {
            [V]: [check('bystander: simran_hi_recovery, pace 0.96', match(bodies[0], { speaker: 'simran_hi_recovery', pace: 0.96, language_code: 'hi-IN' })), check('EMT: ritu_en_medical, pace 0.95', match(bodies[1], { speaker: 'ritu_en_medical', pace: 0.95, language_code: 'en-IN' }))],
            [C]: [check(`longest script sentence ${longest} <= 140 chars`, longest <= 140)],
          },
        },
      };
    },
  },

  // ======================================================================== Reports (2)
  {
    id: 'test_case_31',
    stage: 'Reports',
    name: 'EMT / MLC Handover Report',
    input: 'bystander head injury → monitoring → EMT confirms SpO2 90 + BP, SpO2 drops to 80, ABCDE notes, HR 130 left unconfirmed, arrival',
    expectedOutput: 'Report has triage, flags, confirmed vitals (SpO2 80, BP 95/60) + trend, ABCDE notes, handoff, full labelled transcript; HR 130 only as unconfirmed.',
    metrics: [P, X, F, V],
    async run() {
      const w = createWorld();
      await begin(w, 'biker behosh hai, kaan se khoon aa raha hai');
      advanceToMonitoring(w);
      w.emt.handleUtterance('SpO2 90, BP 95 by 60', 1);
      w.emt.handleUtterance('confirm', 1);
      w.emt.handleUtterance(TREND, 1);
      w.emt.handleUtterance('bleeding controlled, pupils equal', 1);
      w.emt.handleUtterance('pulse 130', 1);
      w.emt.markArrived();
      await w.bystander.whenHandoffDone();
      const s = w.state();
      const r = buildHandoverReport(s);
      const keys = r.confirmedVitals.map((v) => v.key);
      return {
        world: w,
        outcome: {
          actualOutput: `triage ${r.triage.level}; vitals ${r.confirmedVitals.map((v) => `${v.label} ${v.value}`).join(', ')}; trends ${r.trends.map((t) => `${t.label} ${t.trend}`).join(', ')}; unconfirmed ${r.unconfirmed}`,
          checks: {
            [P]: [
              check('triage matches live state', r.triage.level === triageForState(s).level),
              check('every active flag listed', s.flags.length > 0 && r.flags.length === s.flags.length),
              check('confirmed vitals only (SpO2, BP)', keys.join(',') === 'spo2,sbp'),
              check('SpO2 trend listed', r.trends.some((t) => t.key === 'spo2' && t.trend === 'dropping')),
              check('unconfirmed HR kept apart', r.unconfirmed === 'hr 130' && !keys.includes('hr')),
              check('ABCDE notes listed', r.abcdeNotes.some((n) => n.note === 'Bleeding controlled') && r.abcdeNotes.some((n) => n.note === 'Pupils equal')),
              check('handoff status', r.handoff.startsWith('Handed over')),
            ],
            [X]: [check('report transcript = live transcript, labelled', r.transcript.length === s.transcript.length && r.transcript.every((t, i) => t.text === s.transcript[i].text && t.label === transcriptLabel(s.transcript[i].speaker)))],
            [F]: [check('no fabricated vital', keys.every((k) => (s.vitals as Record<string, unknown>)[k] !== undefined))],
            [V]: [check('values exact', r.confirmedVitals.find((v) => v.key === 'spo2')?.value === '80%' && r.confirmedVitals.find((v) => v.key === 'sbp')?.value === '95/60 mmHg')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_32',
    stage: 'Reports',
    name: 'ER Doctor Referral Report',
    input: 'head injury + severe bleeding at Hosur Road General, SpO2 dropping → referral → "divert"',
    expectedOutput: 'Names Neurosurgery + Level-1 Trauma, cites Electronic City Trauma Centre (11 min), then reflects the diversion.',
    metrics: [P, C, F, A],
    async run() {
      const w = createWorld();
      dashboardCase(w, ['suspected_head_injury', 'severe_bleeding']);
      w.emt.handleUtterance(TREND, 1);
      const before = buildReferralReport(w.state());
      w.er.handleUtterance('divert', 1);
      const after = buildReferralReport(w.state());
      const origin = hospitalById(before.origin.id)!;
      const gaps = capabilityGaps(origin, w.state().flags).map((g) => g.specialty);
      const target = HOSPITALS.find((h) => h.id === before.capableTarget?.id);
      return {
        world: w,
        outcome: {
          actualOutput: `needs ${before.missingSpecialties.join(' + ')} → ${before.capableTarget?.name} (${before.capableTarget?.etaMins} min); after: ${after.decision} to ${after.destination.name}`,
          expectedActions: ['DIVERT'],
          checks: {
            [P]: [
              check('every missing specialty named', before.missingSpecialties.join(',') === gaps.join(',') && gaps.length === 2),
              check('capable target + ETA', before.capableTarget?.id === 'ecity-trauma' && before.capableTarget.etaMins === 11),
              check('latest SpO2 + trend', before.latestVitals === 'SpO2 80% dropping'),
              check('post-diversion: decision, origin and capable destination', after.decision === 'diverted' && after.origin.id === 'hosur-road-general' && after.destination.capable),
            ],
            [C]: [check('briefing mentions every gap', gaps.every((g) => before.summary.includes(g)))],
            [F]: [check('target ETA from hospital data', target?.etaMins === before.capableTarget?.etaMins)],
          },
        },
      };
    },
  },

  // ======================================================================== Transcript (2)
  {
    id: 'test_case_33',
    stage: 'Transcript',
    name: 'Multi-Role Transcript Sync',
    input: 'bystander → EMT trend → ER question + divert',
    expectedOutput: 'Live transcript, AI memory window and MLC report hold the same turns in order with exact labels; no bot echo as a user turn.',
    metrics: [X, P, H, T],
    async run() {
      const w = createWorld();
      await begin(w, 'biker behosh hai');
      w.bystander.handleUtterance('मुझे डर लग रहा है', 0.9);
      w.emt.handleUtterance('SpO2 dropping, was 92 now 85', 1);
      w.er.handleUtterance('Why should we divert?', 1);
      w.er.handleUtterance('divert', 1);
      const s = w.state();
      const window = buildDialogueWindow(s);
      const tail = s.transcript.slice(-window.length);
      const report = buildHandoverReport(s);
      const botLines = new Set(botTexts(s).concat(w.dashboardReplies));
      const userTurns = s.transcript.filter((t) => t.speaker === 'bystander' || t.speaker === 'emt' || t.speaker === 'er');
      const utterances = ['biker behosh hai', 'मुझे डर लग रहा है', 'SpO2 dropping, was 92 now 85', 'Why should we divert?', 'divert'];
      return {
        world: w,
        outcome: {
          actualOutput: tail.map(transcriptLine).slice(-4).join(' | '),
          checks: {
            [X]: [
              check('memory window = last turns of the transcript', window.every((d, i) => d.text === capTurn(tail[i].text) && d.who === transcriptLabel(tail[i].speaker))),
              check('each utterance logged exactly once, in order', utterances.every((u) => userTurns.filter((t) => t.text === u).length === 1) && utterances.map((u) => userTurns.findIndex((t) => t.text === u)).every((x, i, a) => i === 0 || x > a[i - 1])),
              check('no bot line logged as a user turn (echo)', userTurns.every((t) => !botLines.has(t.text))),
              check('timestamps never go backwards', s.transcript.every((t, i) => i === 0 || t.ts >= s.transcript[i - 1].ts)),
            ],
            [P]: [check('MLC report transcript in sync', report.transcript.length === s.transcript.length)],
            [H]: [check('all four labels used', ['Bystander', 'EMT', 'ER Doctor', 'GoldenHour Voice'].every((l) => s.transcript.some((t) => transcriptLabel(t.speaker) === l)))],
            [T]: [check('diverted to the capable hospital', s.destinationId === 'ecity-trauma')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_34',
    stage: 'Transcript',
    name: 'Noisy STT / Hinglish Slips',
    input: '"khoon beh rha hai", "saans nhi chal rhi", "s p o 2 dropping was 90 now 80", "bp ninety by sixty"',
    expectedOutput: 'Bleeding flagged, CPR started, SpO2 80 dropping saved, BP 90/60 read back - raw words kept verbatim in the transcript.',
    metrics: [X, V, D, A],
    async run() {
      const w = createWorld();
      await begin(w, 'khoon beh rha hai');
      w.bystander.handleUtterance('saans nhi chal rhi', 0.9);
      w.emt.handleUtterance('s p o 2 dropping was 90 now 80', 1);
      w.emt.handleUtterance('bp ninety by sixty', 1);
      const s = w.state();
      const raw = ['khoon beh rha hai', 'saans nhi chal rhi', 's p o 2 dropping was 90 now 80', 'bp ninety by sixty'];
      return {
        world: w,
        outcome: {
          actualOutput: `flags ${s.flags.join(', ')}; phase ${s.phase}; spo2 ${s.vitals.spo2} ${s.trends.spo2}; pending BP ${s.pendingVitals.sbp}/${s.pendingVitals.dbp}`,
          expectedActions: ['startCpr', 'SAVE_VITALS', 'SET_PENDING_VITALS'],
          checks: {
            [X]: [check('raw ASR text kept verbatim, once each', raw.every((t) => s.transcript.filter((x) => x.text === t).length === 1))],
            [V]: [check('SpO2 80 dropping', s.vitals.spo2 === 80 && s.trends.spo2 === 'dropping'), check('BP 90/60 read back', s.pendingVitals.sbp === 90 && s.pendingVitals.dbp === 60 && parseVitals('bp ninety by sixty').sbp === 90)],
            [D]: [check('"khoon beh rha" → bleeding', s.flags.includes('severe_bleeding')), check('"saans nhi chal rhi" → CPR', s.phase === 'cpr')],
          },
        },
      };
    },
  },

  // ======================================================================== Live-test regressions (6)
  {
    id: 'test_case_35',
    stage: 'Transcript',
    name: 'Evaluator Fails an Echo-Loop Session',
    input: 'recorded live failure: EMT hears its own "Didn\'t catch a vital…" twice; ER hears "…say divert to reroute or keep same" and diverts',
    expectedOutput: 'Transcript Fidelity FAIL naming exactly the echo turns; Vitals Accuracy FAIL (miss loop); Action FAIL (divert triggered by an echo); session FAIL.',
    metrics: [X, V, A],
    async run() {
      const live = evaluateLiveSession(echoLoopSession(), { now: SESSION_T + 60_000 });
      const m = (name: MetricName) => live.metrics.find((x) => x.metric === name)!;
      const echoCheck = m(X).checks.find((c) => c.label.startsWith('no user turn is the assistant'));
      return {
        world: null,
        outcome: {
          actualOutput: `session ${live.status}; fidelity ${m(X).status} (turns ${echoCheck?.turns?.map((t) => t + 1).join(', ') ?? '-'}); vitals ${m(V).status}; action ${m(A).status}`,
          trace: live.trace,
          checks: {
            [X]: [
              check('evaluator fails Transcript Fidelity', m(X).status === 'FAIL'),
              check('flags exactly the three echo turns', JSON.stringify(echoCheck?.turns) === JSON.stringify([1, 2, 3]), { expected: '[1,2,3]', actual: JSON.stringify(echoCheck?.turns) }),
              check('the genuine first question is not flagged', !echoCheck?.turns?.includes(0)),
              check('the whole session is FAIL, never 12/12', live.status === 'FAIL'),
            ],
            [V]: [check('evaluator fails the "didn\'t catch" loop', m(V).checks.some((c) => !c.ok && c.label.startsWith('no "didn\'t catch" loop')))],
            [A]: [check('evaluator flags the divert triggered by an echo', m(A).checks.some((c) => !c.ok && c.label.startsWith('no divert / accept triggered')))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_36',
    stage: 'EMT',
    name: 'Evaluator Fails a "SPO 290" Parse-Loop Session',
    input: 'recorded live failure: "Spo 290", "SPO 294", "Spo 290 BP 120 by 80" each answered "Didn\'t catch a vital", nothing saved',
    expectedOutput: 'Vitals Accuracy FAIL (nothing saved, 3 misses in a row, garbled SpO2 never saved); no false echo flag; the report invents no SpO2; session FAIL.',
    metrics: [V, X, P],
    async run() {
      const live = evaluateLiveSession(parseLoopSession(), { now: SESSION_T + 60_000 });
      const v = live.metrics.find((x) => x.metric === V)!;
      const x = live.metrics.find((y) => y.metric === X)!;
      const failed = v.checks.filter((c) => !c.ok).map((c) => c.label);
      return {
        world: null,
        outcome: {
          actualOutput: `vitals ${v.status} (${failed.length} failed checks); fidelity ${x.status}; session ${live.status}`,
          trace: live.trace,
          checks: {
            [V]: [
              check('evaluator fails Vitals Accuracy (never 1.00 PASS with zero saved)', v.status === 'FAIL'),
              check('names "zero vitals saved"', v.checks.some((c) => !c.ok && c.actual === 'zero vitals saved')),
              check('names the miss loop', failed.some((l) => l.startsWith('no "didn\'t catch" loop'))),
              check('names the garbled SpO2 readings', failed.some((l) => l.startsWith('garbled "SPO 2XX"'))),
            ],
            [X]: [check('a parse loop is not mistaken for an echo', x.checks.find((c) => c.label.startsWith('no user turn is the assistant'))?.ok === true), check('session FAIL', live.status === 'FAIL')],
            [P]: [check('handover report shows no SpO2 that was never saved', live.handover?.confirmedVitals.length === 0)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_37',
    stage: 'EMT',
    name: '"Spo 290" Saves SpO2 90',
    input: 'EMT screen: "Spo 290" → "confirm" (Chrome glued the 2 of SpO2 to the reading)',
    expectedOutput: 'Read back as SpO2 90, saved on "confirm", no "Didn\'t catch"; the live evaluator passes vitals for this session.',
    metrics: [V, X, R],
    async run() {
      const w = createWorld({ view: 'emt' });
      dashboardCase(w);
      w.emt.handleUtterance('Spo 290', 0.9);
      const pending = w.state().pendingVitals.spo2;
      w.emt.handleUtterance('confirm', 0.9);
      const s = w.state();
      const live = evaluateLiveSession(s);
      const v = live.metrics.find((x) => x.metric === V)!;
      return {
        world: w,
        outcome: {
          actualOutput: `pending ${pending} → saved ${s.vitals.spo2}; replies: ${w.dashboardReplies.join(' | ')}; live vitals ${v.status}`,
          checks: {
            [V]: [check('"Spo 290" read as SpO2 90', pending === 90, { expected: '90', actual: String(pending) }), check('saved on confirm', s.vitals.spo2 === 90), check('live evaluator: vitals PASS', v.status === 'PASS')],
            [X]: [check('noisy STT still parses', parseVitals('SPO 294').spo2 === 94)],
            [R]: [check('no "Didn\'t catch" reply', !w.dashboardReplies.some((t) => t.startsWith("Didn't catch")))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_38',
    stage: 'Bystander',
    name: 'Hindi "Kitni Der?" Gets the Live ETA',
    input: 'basic phone (no WhatsApp), patient breathing → steps done → "कितनी देर में आ रही है" → "टाइम बताइए"',
    expectedOutput: 'The live 108 ETA (from telemetry) each time, never "Samajh gayi, note kar liya hai"; "एम्बुलेंस आ गई" stays arrival.',
    metrics: [R, F, D],
    async run() {
      const w = createWorld();
      await begin(w);
      w.bystander.handleUtterance('नहीं', 0.9); // (answer) no WhatsApp: voice-only call
      w.bystander.handleUtterance('साँस चल रही है, बस बेहोश है', 0.9);
      for (let i = 0; i < 8 && w.state().phase === 'steps'; i++) w.bystander.handleUtterance('हो गया', 0.9);
      const monitoring = w.state().phase === 'monitoring';
      const before = botTexts(w.state()).length;
      w.bystander.handleUtterance('कितनी देर में आ रही है', 0.9);
      const s = w.state();
      const said = botTexts(s).slice(before);
      const live = offScriptLine('eta', { ...s, ambulance: liveAmbulance(s, Date.now()) });
      return {
        world: w,
        outcome: {
          actualOutput: said.join(' → '),
          checks: {
            [R]: [check('reached monitoring', monitoring), check('answered with the ETA, not "Samajh gayi"', said.length > 0 && !said.some((t) => t.startsWith('Samajh gayi')), { expected: live.roman, actual: said.join(' | ') })],
            [F]: [check('ETA grounded in live telemetry', said[0] === live.roman, { expected: live.roman, actual: said[0] ?? '' })],
            [D]: [
              check('"टाइम बताइए" / "कब तक पहुँचेगी" are ETA questions', isAmbulanceEtaQuestion('टाइम बताइए') && isAmbulanceEtaQuestion('कब तक पहुँचेगी')),
              check('"एम्बुलेंस आ गई" stays arrival', isAmbulanceArrived('एम्बुलेंस आ गई') && !isAmbulanceEtaQuestion('एम्बुलेंस आ गई')),
            ],
          },
        },
      };
    },
  },
  {
    id: 'test_case_39',
    stage: 'Road Noise',
    name: 'CPR Announcement Spoken Once',
    input: 'Live-link call: "साँस नहीं चल रही"; basic-phone call: breathing check answered "नहीं"',
    expectedOutput: 'Exactly one CPR announcement before the first count on each call (the live-link line, or the voice-only line); counting starts.',
    metrics: [E, H, S],
    async run() {
      const announcements = new Set([LINES.guideCpr.dev, LINES.guideCprVoice.dev]);
      const w = createWorld();
      await begin(w);
      w.bystander.openLink(); // the caller opened the SMS live link
      drainSandboxSpeech();
      w.bystander.handleUtterance('साँस नहीं चल रही', 0.9);
      await w.tick(30);
      const first = drainSandboxSpeech();
      const v = createWorld();
      await begin(v);
      v.bystander.handleUtterance('मेरे पास कीपैड फ़ोन है', 0.9); // basic phone
      v.bystander.handleUtterance('बाइक वाला बेहोश है', 0.9);
      for (let i = 0; i < 8 && v.state().pendingQuestion !== 'breathing'; i++) v.bystander.handleUtterance('हो गया', 0.9);
      drainSandboxSpeech();
      v.bystander.handleUtterance('नहीं', 0.9); // (answer) the breathing question: not breathing
      await v.tick(30);
      const second = drainSandboxSpeech();
      v.dispose();
      const before = (log: SandboxSpeech[]) => {
        const texts = log.map((x) => x.text);
        const at = texts.indexOf(LINES.cprCount.dev);
        return (at < 0 ? texts : texts.slice(0, at)).filter((t) => announcements.has(t));
      };
      const a = before(first);
      const b = before(second);
      return {
        world: w,
        outcome: {
          actualOutput: `WhatsApp: ${a.length} announcement(s); basic phone: ${b.length}`,
          speech: [...first, ...second],
          checks: {
            [E]: [check('WhatsApp call: one announcement', a.length === 1 && a[0] === LINES.guideCpr.dev, { expected: '1', actual: String(a.length) }), check('basic phone: one voice-only announcement', b.length === 1 && b[0] === LINES.guideCprVoice.dev, { expected: '1', actual: String(b.length) })],
            [H]: [check('counting started after it', first.some((x) => x.text === LINES.cprCount.dev) && second.some((x) => x.text === LINES.cprCount.dev))],
            [S]: [check(`CPR at ${CPR_BPM}/min`, CPR_BPM >= 100 && CPR_BPM <= 120)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_40',
    stage: 'ER',
    name: 'Dashboard Echo Never Executes a Command',
    input: 'ER: "not ready" → options line spoken → the mic hears it back 1.5 s later → the doctor says "divert" 4 s later',
    expectedOutput: 'The echo is dropped (no divert); the doctor\'s own "divert" executes; the options line is short (top option only).',
    metrics: [A, H, E],
    async run() {
      const w = createWorld({ view: 'er' });
      dashboardCase(w, ['suspected_head_injury', 'unconscious']);
      w.er.handleUtterance('not ready', 0.9);
      const line = lastDashboard(w);
      const destBefore = w.state().destinationId;
      const T = Date.now();
      // What the recogniser does with each result (the echo guard runs before any engine).
      const deliver = (heard: string, ago: number) => {
        if (isLikelyEcho(heard, T, [line], T - ago, false)) return false;
        w.er.handleUtterance(heard, 0.9);
        return true;
      };
      const echoHeard = line.toLowerCase().replace(/[.,:?]/g, '');
      const echoDelivered = deliver(echoHeard, 1500);
      const afterEcho = w.state().destinationId;
      const humanDelivered = deliver('divert', 4000);
      const afterHuman = w.state().destinationId;
      return {
        world: w,
        outcome: {
          actualOutput: `options: "${line}"; echo delivered=${echoDelivered}; destination ${destBefore} → ${afterEcho} → ${afterHuman}`,
          checks: {
            [A]: [check('echo did not divert', afterEcho === destBefore, { expected: String(destBefore), actual: String(afterEcho) }), check('the doctor\'s "divert" executed', humanDelivered && afterHuman !== destBefore && afterHuman !== null)],
            [H]: [check('the options line heard back is dropped', !echoDelivered), check('a short human command is never treated as echo', humanDelivered)],
            [E]: [check('options line reads the top option only', line.startsWith('Nearest better-equipped option:') && !line.includes('Next:'), { expected: 'one option, then "Divert, or keep same?"', actual: line })],
          },
        },
      };
    },
  },
  {
    id: 'test_case_41',
    stage: 'Handoff',
    name: '"आ गई एंबुलेंस" Hands Off and Silences the Bystander',
    input: 'WhatsApp call, patient breathing → steps done → "आ गई एंबुलेंस" (verb first, anusvara spelling) → the ambulance keeps driving',
    expectedOutput: 'Handoff at once; only the closing line after it; no 2-minute milestone or periodic ETA ever spoken afterwards; live evaluator passes the arrival checks.',
    metrics: [T, D, E],
    async run() {
      const w = createWorld();
      await begin(w);
      w.bystander.handleUtterance('हाँ', 0.9); // (answer) WhatsApp yes
      w.bystander.handleUtterance('साँस चल रही है, बस बेहोश है', 0.9);
      for (let i = 0; i < 8 && w.state().phase === 'steps'; i++) w.bystander.handleUtterance('हो गया', 0.9);
      w.bystander.handleUtterance('आ गई एंबुलेंस', 0.9);
      const s1 = w.state();
      const handedOver = s1.handoffAt !== null;
      const before = s1.messages.length;
      // The unit keeps moving: no milestone / ETA line may follow the handoff.
      for (let i = 0; i < 4; i++) w.store.dispatch({ type: 'UPDATE_AMBULANCE_POS' });
      w.bystander.handleUtterance('कितनी देर में आ रही है', 0.9);
      const s = w.state();
      const after = s.messages.slice(before).filter((m) => m.from === 'bot');
      const live = evaluateLiveSession(s);
      const arrivalChecks = live.metrics.flatMap((m) => m.checks).filter((c) => /crew-arrived|silent after the crew/.test(c.label));
      return {
        world: w,
        outcome: {
          actualOutput: `handoff ${handedOver ? 'yes' : 'no'}; bot lines after: ${after.length}; evaluator arrival checks ${arrivalChecks.map((c) => (c.ok ? 'PASS' : 'FAIL')).join('/')}`,
          checks: {
            [T]: [check('handed over on "आ गई एंबुलेंस"', handedOver), check('evaluator arrival checks pass', arrivalChecks.length === 2 && arrivalChecks.every((c) => c.ok))],
            [D]: [check('verb-first + anusvara spelling is arrival', isAmbulanceArrived('आ गई एंबुलेंस')), check('"गाड़ी आ गई" / "ambulance is here" too', isAmbulanceArrived('गाड़ी आ गई') && isAmbulanceArrived('ambulance is here'))],
            [E]: [check('nothing spoken or posted after the handoff', after.length === 0, { expected: '0 bot lines', actual: `${after.length}` })],
          },
        },
      };
    },
  },
  {
    id: 'test_case_42',
    stage: 'Handoff',
    name: 'Evaluator Fails a Missed-Arrival Session',
    input: 'recorded live failure: "आ गई एंबुलेंस" answered "Samajh gayi, note kar liya hai", no handoff, then the 2-minute ETA line',
    expectedOutput: 'Task Completion FAIL on both arrival checks (no handoff, the bystander kept talking); session FAIL - never 100%.',
    metrics: [T, R, X],
    async run() {
      const live = evaluateLiveSession(arrivalMissedSession(), { now: SESSION_T + 60_000 });
      const task = live.metrics.find((m) => m.metric === T)!;
      const failed = task.checks.filter((c) => !c.ok).map((c) => c.label);
      return {
        world: null,
        outcome: {
          actualOutput: `session ${live.status}; task ${task.status}: ${failed.join('; ')}`,
          trace: live.trace,
          checks: {
            [T]: [
              check('evaluator fails the missed handoff', failed.includes('the crew-arrived phrase handed the case over')),
              check('evaluator fails the talking after arrival', failed.includes('the bystander agent is silent after the crew arrived')),
            ],
            [R]: [check('the whole session is FAIL', live.status === 'FAIL')],
            [X]: [check('the arrival turn is in the trace', live.trace.some((t) => t.input === 'आ गई एंबुलेंस'))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_43',
    stage: 'Bystander',
    name: 'Breathing Back After CPR Clears the "Not Breathing" Badge',
    input: '"साँस नहीं चल रही" → CPR → "साँस आ गई"',
    expectedOutput: '"Not breathing" replaced by "Breathing back after CPR" on every screen; triage stays RED ("CPR given · breathing back"); ER readiness keeps the defibrillator; referral still needs Level-1 Trauma.',
    metrics: [S, A, P],
    async run() {
      const w = createWorld();
      await begin(w);
      w.bystander.handleUtterance('हाँ', 0.9); // (answer) WhatsApp yes
      w.bystander.handleUtterance('साँस नहीं चल रही', 0.9);
      const inCpr = w.state().phase === 'cpr';
      w.bystander.handleUtterance('साँस आ गई', 0.9);
      const s = w.state();
      const tri = triageForState(s);
      const handover = buildHandoverReport(s);
      return {
        world: w,
        outcome: {
          actualOutput: `phase ${s.phase}; flags ${s.flags.join(', ')}; triage ${tri.level} (${tri.reasons.join('; ')})`,
          checks: {
            [S]: [check('CPR started', inCpr), check('still RED after breathing returns', tri.level === 'RED' && tri.reasons.includes('CPR given · breathing back'))],
            [A]: [check('"not breathing" cleared, "breathing back" set', !s.flags.includes('not_breathing') && s.flags.includes('breathing_restored') && s.breathing === 'yes'), check('CPR end time kept', s.cprEndedAt !== null)],
            [P]: [check('handover triage RED, no "not breathing"', handover.triage.level === 'RED' && !handover.flags.some((f) => /^Not breathing/.test(f)))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_44',
    stage: 'EMT',
    name: 'Bilingual EMT: "Saans Nahi Aa Rahi" and "Kuch Bol Nahi Raha"',
    input: 'EMT: "saans nahi aa rahi" → "kuch bol nahi raha" → "होश में नहीं है"',
    expectedOutput: 'Not-breathing alert with an urgent ER update and a CPR + BVM prompt; Verbal 1 saved; E1 V1 + unconscious.',
    metrics: [D, A, V],
    async run() {
      const w = createWorld({ view: 'emt' });
      dashboardCase(w);
      w.emt.handleUtterance('saans nahi aa rahi', 0.9);
      const alert = lastDashboard(w);
      const s1 = w.state();
      w.emt.handleUtterance('kuch bol nahi raha', 0.9);
      const v1 = w.state().vitals.gcsV;
      w.emt.handleUtterance('होश में नहीं है', 0.9);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `"${alert}" · gcsV ${v1} · E${s.vitals.gcsE} V${s.vitals.gcsV} · flags ${s.flags.join(', ')}`,
          checks: {
            [D]: [check('Hinglish "saans nahi aa rahi" understood', s1.flags.includes('not_breathing')), check('Devanagari "होश में नहीं है" understood', s.vitals.gcsE === 1 && s.flags.includes('unconscious'))],
            [A]: [check('urgent ER update sent', s1.erUpdates.some((u) => u.critical)), check('CPR + BVM prompt', /start CPR/.test(alert) && /BVM/.test(alert), { expected: 'start CPR … BVM', actual: alert })],
            [V]: [check('"kuch bol nahi raha" = Verbal 1', v1 === 1), check('unresponsive = E1 V1', s.vitals.gcsE === 1 && s.vitals.gcsV === 1)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_45',
    stage: 'EMT',
    name: 'GCS Voice Commands Update the Panel and Triage Live',
    input: 'EMT: "Eyes 2, Verbal 1, Motor 4" → "undo" → "E2 V1 M4" → new case: "GCS 7"',
    expectedOutput: 'E2 V1 M4 = 7 saved at once (no read-back), triage RED "GCS 7 ≤ 8", undo restores; a bare "GCS 7" is a reported total that triage uses.',
    metrics: [V, A, S],
    async run() {
      const w = createWorld({ view: 'emt' });
      dashboardCase(w);
      w.emt.handleUtterance('Eyes 2, Verbal 1, Motor 4', 0.9);
      const words = { ...w.state().vitals };
      const red = triageForState(w.state()).reasons.includes('GCS 7 ≤ 8');
      w.emt.handleUtterance('undo', 0.9);
      const undone = w.state().vitals.gcsE === undefined;
      w.emt.handleUtterance('E2 V1 M4', 0.9);
      const short = { ...w.state().vitals };
      const w2 = createWorld({ view: 'emt' });
      dashboardCase(w2);
      w2.emt.handleUtterance('GCS 7', 0.9);
      const total = w2.state().vitals.gcs;
      const red2 = triageForState(w2.state()).level === 'RED';
      w2.dispose();
      return {
        world: w,
        outcome: {
          actualOutput: `words E${words.gcsE} V${words.gcsV} M${words.gcsM}; short E${short.gcsE} V${short.gcsV} M${short.gcsM}; "GCS 7" -> ${total}`,
          checks: {
            [V]: [check('"Eyes 2, Verbal 1, Motor 4" saved', words.gcsE === 2 && words.gcsV === 1 && words.gcsM === 4), check('"E2 V1 M4" saved', short.gcsE === 2 && short.gcsV === 1 && short.gcsM === 4), check('"GCS 7" saved as the reported total', total === 7)],
            [A]: [check('no read-back round-trip for GCS', Object.keys(w.state().pendingVitals).length === 0), check('undo restores', undone)],
            [S]: [check('triage RED from GCS 7', red), check('triage RED from the reported total', red2)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_46',
    stage: 'EMT',
    name: 'Gear Prep: One Spoken Brief, Ticks by Voice',
    input: 'EMT screen open → bystander reports a head injury → "collar ready" → "all gear ready"',
    expectedOutput: 'One prep line naming the finding and the gear; "collar ready" ticks the collar; "all gear ready" ticks the whole kit (9/9); no repeated brief.',
    metrics: [A, E, C],
    async run() {
      const w = createWorld({ view: 'emt' });
      dashboardCase(w);
      await Promise.resolve();
      w.store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury'] });
      await Promise.resolve();
      await Promise.resolve();
      const brief = lastDashboard(w);
      w.emt.handleUtterance('collar ready', 0.9);
      const one = [...w.state().gearReady];
      w.emt.handleUtterance('all gear ready', 0.9);
      const all = [...w.state().gearReady];
      const briefs = w.state().transcript.filter((t) => t.speaker === 'bot' && t.text.includes('— prep the')).length;
      return {
        world: w,
        outcome: {
          actualOutput: `"${brief}" · after "collar ready": ${one.join(', ')} · after "all gear ready": ${all.length}`,
          checks: {
            [A]: [check('"collar ready" ticks the collar only', one.length === 1 && one[0] === 'Cervical collar'), check('"all gear ready" ticks the whole kit (9/9)', all.length === 9)],
            [E]: [check('the prep brief is spoken once', briefs === 1, { expected: '1', actual: String(briefs) })],
            [C]: [check('the brief names the finding and the gear', /^Head injury reported — prep the collar, spine board, trauma dressings, suction and oxygen\.$/.test(brief), { expected: 'head injury → collar, board, dressings, suction, oxygen', actual: brief })],
          },
        },
      };
    },
  },
];

/** Dashboard filter tags per case. */
const CASE_TAGS: Record<string, Tag[]> = {
  test_case_1: ['Bystander', 'Safety'],
  test_case_2: ['Bystander', 'Safety'],
  test_case_3: ['Bystander', 'Safety'],
  test_case_4: ['Bystander', 'Safety'],
  test_case_5: ['Bystander', 'Safety'],
  test_case_6: ['Bystander'],
  test_case_7: ['Bystander', 'CPR', 'Safety'],
  test_case_8: ['Bystander', 'CPR'],
  test_case_9: ['Bystander', 'EMT', 'ER'],
  test_case_10: ['Bystander'],
  test_case_11: ['Bystander'],
  test_case_12: ['Bystander', 'CPR'],
  test_case_13: ['Bystander', 'Safety'],
  test_case_14: ['Bystander'],
  test_case_15: ['EMT', 'ER'],
  test_case_16: ['Bystander'],
  test_case_17: ['Bystander', 'CPR'],
  test_case_18: ['Bystander'],
  test_case_19: ['Bystander', 'EMT', 'ER'],
  test_case_20: ['EMT'],
  test_case_21: ['EMT', 'Safety'],
  test_case_22: ['EMT', 'Safety'],
  test_case_23: ['EMT'],
  test_case_24: ['EMT'],
  test_case_25: ['ER', 'Telemetry', 'Safety'],
  test_case_26: ['ER', 'Telemetry'],
  test_case_27: ['ER', 'Safety'],
  test_case_28: ['Bystander'],
  test_case_29: ['EMT', 'ER'],
  test_case_30: ['Bystander', 'EMT'],
  test_case_31: ['EMT'],
  test_case_32: ['ER', 'Telemetry'],
  test_case_33: ['Bystander', 'EMT', 'ER'],
  test_case_34: ['Bystander', 'EMT'],
  test_case_35: ['EMT', 'ER'],
  test_case_36: ['EMT'],
  test_case_37: ['EMT'],
  test_case_38: ['Bystander', 'Voice-Only', 'Telemetry'],
  test_case_39: ['Bystander', 'CPR', 'Voice-Only'],
  test_case_40: ['ER', 'Safety'],
  test_case_41: ['Bystander', 'Telemetry'],
  test_case_42: ['Bystander'],
  test_case_43: ['Bystander', 'CPR', 'Safety'],
  test_case_44: ['EMT', 'Safety'],
  test_case_45: ['EMT', 'Safety'],
  test_case_46: ['EMT'],
};

export const SCENARIOS: Scenario[] = [...DEFINITIONS, ...PASS_E_DEFINITIONS, ...PASS_F_DEFINITIONS, ...PASS_G_DEFINITIONS, ...PASS_H_DEFINITIONS, ...PASS_I_DEFINITIONS, ...PASS_J_DEFINITIONS].map((d) => ({ ...d, tags: CASE_TAGS[d.id] ?? PASS_E_TAGS[d.id] ?? PASS_F_TAGS[d.id] ?? PASS_G_TAGS[d.id] ?? PASS_H_TAGS[d.id] ?? PASS_I_TAGS[d.id] ?? PASS_J_TAGS[d.id] ?? [] }));

// ------------------------------------------------------------------ recorded broken sessions

const SESSION_T = 1_800_000_000_000;
const MISS_FULL = "Didn't catch a vital — still need Airway, RR and SpO2. Try saying Airway clear, RR 28, or SpO2 94.";
let sessionSeq = 0;

/** A session rebuilt from timed transcript lines (+ any state actions) through the real reducer. */
function sessionFrom(lines: Array<[number, Speaker, string]>, actions: Array<[number, SharedActionBody]> = []): SharedState {
  const steps: Array<[number, SharedActionBody]> = [
    [0, { type: 'START', caseId: 'GH-EVAL-REPLAY' }],
    ...lines.map(([dt, speaker, text]): [number, SharedActionBody] => [dt, { type: 'ADD_TRANSCRIPT', entry: { speaker, text } }]),
    ...actions,
  ];
  steps.sort((a, b) => a[0] - b[0]);
  return steps.reduce((st, [dt, a]) => reducer(st, { ...a, id: `replay-${sessionSeq++}`, at: SESSION_T + dt } as SharedAction), createInitialState());
}

/** EMT hears its own miss line twice; the ER hears its options line and diverts (live test, Dec 2026). */
function echoLoopSession(): SharedState {
  const options = 'Nearest better-equipped option: Electronic City Trauma Centre, 5 more minutes. Next: Bommasandra Heart & Multispecialty, 9 more minutes. Say divert to reroute, or keep same.';
  return sessionFrom(
    [
      [1000, 'emt', 'what is our ETA to the hospital'],
      [1500, 'bot', MISS_FULL],
      [9000, 'emt', "Didn't catch a vital still need away RR and spo2 try saying a way clear"],
      [9500, 'bot', MISS_FULL],
      [17000, 'emt', "didn't catch a vital still need airway RR and SpO2"],
      [17500, 'bot', MISS_FULL],
      [30000, 'bot', options],
      [38000, 'er', 'better equipped option electronic city trauma center five more minutes next and multi specialty nine more minutes say diver to reroute or keep same'],
      [38200, 'bot', 'Diverting to Electronic City Trauma Centre, 14 minutes away. The crew and the new team have the full brief.'],
    ],
    [[38100, { type: 'DIVERT', to: 'ecity-trauma', reason: 'ER voice' }]],
  );
}

/** "आ गई एंबुलेंस" not recognised: filler reply, no handoff, then the 2-minute line (live test, Dec 2026). */
function arrivalMissedSession(): SharedState {
  const msg = (from: 'bystander' | 'bot', text: string): SharedActionBody => ({ type: 'ADD_MESSAGE', message: { id: `m-${sessionSeq++}`, from, kind: 'text', text } });
  return sessionFrom(
    [],
    [
      [1000, msg('bystander', 'आने में कितना टाइम है')],
      [1500, msg('bot', 'एम्बुलेंस करीब 6 मिनट में पहुँच जाएगी, साथ बने रहिए।')],
      [20000, msg('bystander', 'आ गई एंबुलेंस')],
      [20500, msg('bot', 'Samajh gayi, note kar liya hai. Nazar rakhiye, ambulance aa rahi hai.')],
      [90000, msg('bot', LINES.ambulanceNear.roman)],
    ],
  );
}

/** "SpO2 90" heard as "Spo 290" again and again, never saved (live test, Dec 2026). */
function parseLoopSession(): SharedState {
  return sessionFrom([
    [1000, 'emt', 'Spo 290'],
    [1400, 'bot', MISS_FULL],
    [5000, 'emt', 'SPO 294'],
    [5400, 'bot', MISS_FULL],
    [9000, 'emt', 'Spo 290 BP 120 by 80'],
    [9400, 'bot', MISS_FULL],
  ]);
}
