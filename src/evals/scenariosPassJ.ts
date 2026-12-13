import { bystanderReplyOk, claimsDispatch } from '../ai/guards';
import { cleanBystanderReply } from '../ai/safety';
import { phoneView, smsBannerVisible } from '../companion/phoneScreen';
import { NO_FALLBACKS } from '../demo/fallbackSwitches';
import { LINES } from '../logic/firstAid';
import { buildHubReport } from '../logic/hub';
import { buildHandoverReport } from '../report/handoverReport';
import { buildReferralEmail } from '../report/referralEmail';
import { echoesLine } from '../voice/echoGuard';
import { createWorld, type Outcome, type World } from './harness';
import { check } from './metrics';
import type { MetricName, Stage } from './types';

/**
 * Golden cases 110-119 (Pass J): regressions from the 8:16 PM recording - the call starts with
 * the caller's name and the place, the unit is dispatched only when the place is locked, the SMS
 * live link replaces the WhatsApp question, an explicit stop CPR always pauses the count, the
 * caller's own questions are never dropped as echoes, and every record (caller, place, photo,
 * video) reaches the EMT, ER, Hub and reports from second 1. Deterministic, zero-key.
 */
const F: MetricName = 'Faithfulness & Grounding';
const S: MetricName = 'Clinical Safety Gate';
const C: MetricName = 'Completeness & Omission';
const R: MetricName = 'Response Sense-Making';
const D: MetricName = 'Dialect & Intent Detection';
const A: MetricName = 'Action / Tool Correctness';
const T: MetricName = 'Task Completion & Handoff';
const E: MetricName = 'Step Efficiency & Non-Redundancy';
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

async function call(fallbacks = NO_FALLBACKS): Promise<World> {
  const w = createWorld();
  w.store.dispatch({ type: 'SET_DEMO_FALLBACKS', fallbacks });
  await w.bystander.start({ demo: true });
  return w;
}
const botsEn = (w: World) => w.state().messages.filter((m) => m.from === 'bot').map((m) => m.subtitle ?? m.text ?? '');

export const PASS_J_DEFINITIONS: Def[] = [
  {
    id: 'test_case_110',
    stage: 'Bystander',
    name: 'Name First: "मेरा नाम प्रांजल है" → Thanks, the Place, the SMS Link (Nothing Dispatched)',
    input: 'Opening line → "मेरा नाम प्रांजल है"',
    expectedOutput: 'callerName = प्रांजल; "धन्यवाद प्रांजल जी। अब बताइए, एक्सीडेंट किस जगह…" + the SMS link; locationLocked false, no ambulance.',
    metrics: [A, R, S],
    async run() {
      const w = await call();
      const opening = botsEn(w)[0];
      w.bystander.handleUtterance('मेरा नाम प्रांजल है', 0.9);
      const s = w.state();
      const said = botsEn(w).slice(1);
      return {
        world: w,
        outcome: {
          actualOutput: `caller ${s.callerName?.name} · ${said.join(' | ')}`,
          checks: {
            [A]: [check('opening asks the name and the place', opening === LINES.greeting.en), check('name saved for the records', s.callerName?.name === 'प्रांजल')],
            [R]: [check('thanks by name, then asks the place', said[0] === 'Thank you, प्रांजल. Now tell me, near which place or landmark did the accident happen?'), check('the SMS link is announced', said.includes(LINES.smsLink.en))],
            [S]: [check('nothing dispatched without a place', s.locationLockedAt === null && s.ambulance === null)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_111',
    stage: 'Bystander',
    name: 'Never Dispatch Blind: "कहाँ आ रही है?" Gets the Truth; the Landmark Locks + Dispatches Once',
    input: '"लेकिन कहाँ आ रही है?" → "सिल्क बोर्ड के पास" → "आपको मेरी क्या location मालूम है?"',
    expectedOutput: 'The no-location truth; then "लोकेशन Silk Board लॉक हो गई है — 108 एम्बुलेंस निकल चुकी है, करीब N मिनट…" once (ETA from the lock); then the place + live minutes.',
    metrics: [S, F, R],
    async run() {
      const w = await call();
      w.bystander.handleUtterance('लेकिन कहाँ आ रही है?', 0.9);
      const truth = botsEn(w).pop();
      w.bystander.handleUtterance('सिल्क बोर्ड के पास', 0.9);
      await w.tick(0);
      w.bystander.handleUtterance('आपको मेरी क्या location मालूम है?', 0.9);
      const s = w.state();
      const en = botsEn(w);
      const locks = en.filter((t) => /^Location Silk Board is locked — the 108 ambulance has left/.test(t));
      return {
        world: w,
        outcome: {
          actualOutput: `${truth} | ${locks[0] ?? '—'} | ${en[en.length - 1]}`,
          checks: {
            [S]: [check('unlocked: the truth, never "on its way"', truth === LINES.locationUnknownTruth.en), check('dispatch said once', locks.length === 1)],
            [F]: [check('ETA counted from the lock', s.ambulance?.dispatchedAt === s.locationLockedAt)],
            [R]: [check('the location question gets the place + live minutes', /^Yes, we have your location, Silk Board — the ambulance is heading there, about \d+ minutes away\.$/.test(en[en.length - 1] ?? ''))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_112',
    stage: 'Bystander',
    name: 'Not Breathing + Stop CPR Pauses at Once (the Caller Is in Charge)',
    input: 'CPR running 2 s+: "नहीं आ रही है साँस, CPR बंद करिए।"',
    expectedOutput: 'CPR paused at once; "ठीक है, CPR गिनती रोक दी है। अगर आप या कोई और जारी रख सके तो \'शुरू\' बोलिए…"',
    metrics: [S, A, R],
    async run() {
      const w = await call();
      w.bystander.chip('not_breathing');
      // 2.1 s of compressions later (the suite runs in real time, so the start mark is moved back).
      (w.bystander as unknown as { cprStartedAt: number }).cprStartedAt -= 2100;
      await w.tick(0); // her intro has finished playing
      w.bystander.handleUtterance('नहीं आ रही है साँस, CPR बंद करिए।', 0.9);
      const s = w.state();
      const line = botsEn(w).pop() ?? '';
      return {
        world: w,
        outcome: {
          actualOutput: `phase ${s.phase} · paused ${s.cprPausedAt !== null} · "${line}"`,
          checks: {
            [S]: [check('the count pauses at once', s.phase === 'cpr' && s.cprPausedAt !== null)],
            [A]: [check('the calm paused line is spoken', line === LINES.cprPausedNoBreath.en)],
            [R]: [check('it says how to restart', LINES.cprPausedNoBreath.dev.includes("'शुरू' बोलिए"))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_113',
    stage: 'Bystander',
    name: 'Basic Phone Mid-Call: Companion Closes at Once; Keypad 1 Starts Audio-Only CPR',
    input: 'Link opened → "मेरे पास कीपैड फ़ोन है" → keypad 1',
    expectedOutput: 'smartphone false; the phone shows the keypad (companion never again, no SMS banner); key 1 starts CPR with no guide card.',
    metrics: [A, T, S],
    async run() {
      const w = await call();
      w.bystander.openLink();
      const before = phoneView(w.state(), 'companion');
      w.bystander.handleUtterance('मेरे पास कीपैड फ़ोन है', 0.9);
      const after = phoneView(w.state(), 'companion');
      w.bystander.dtmf('1');
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `before ${before} · after ${after} · phase ${s.phase}`,
          checks: {
            [A]: [check('the companion closes at once', before === 'companion' && after === 'keypad' && !smsBannerVisible(s, false))],
            [T]: [check('keypad 1 starts CPR', s.phase === 'cpr')],
            [S]: [check('no CPR guide card on a basic phone after the switch', !s.messages.some((m) => m.kind === 'guide' && m.guide === 'cpr'))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_114',
    stage: 'Reports',
    name: 'Second-1 Data Flow: Name, Link Pin, Photo, Video, Ear Bleed, CPR → EMT, ER, Hub, Reports',
    input: '"मैं अमित बोल रहा हूँ" → Open Link → Share Location → photo + video → "कान से खून आ रहा है" → "साँस नहीं आ रही"',
    expectedOutput: 'One shared case: caller, locked pin, 1 photo + 1 video, the skull-base indicator and CPR on every screen; handover, Hub report and referral carry them.',
    metrics: [C, T, F],
    async run() {
      const w = await call();
      w.bystander.handleUtterance('मैं अमित बोल रहा हूँ', 0.9);
      w.bystander.openLink();
      await w.bystander.shareLocation();
      await w.bystander.handlePhoto(null);
      await w.bystander.handleVideo(null);
      w.bystander.handleUtterance('कान से खून आ रहा है', 0.9);
      w.bystander.handleUtterance('साँस नहीं आ रही', 0.9);
      const s = w.state();
      const h = buildHandoverReport(s);
      const hub = buildHubReport(s);
      const mail = buildReferralEmail(s);
      return {
        world: w,
        outcome: {
          actualOutput: `${h.caller} · ${h.location} · ${h.callerMedia} · indicators ${s.voiceIndicators.length} · phase ${s.phase}`,
          checks: {
            [C]: [
              check('caller + locked pin in the handover', h.caller === 'अमित' && /live link pin/.test(h.location)),
              check('photo + video in the handover', h.callerMedia.startsWith('1 photo, 1 video')),
              check('skull-base indicator synced', s.voiceIndicators.some((v) => v.id === 'ear_nose_bleed')),
            ],
            [T]: [check('CPR state on the shared case', s.phase === 'cpr' && s.flags.includes('not_breathing'))],
            [F]: [check('Hub report and referral email carry the caller and the video', hub.caller === 'अमित' && hub.videos === 1 && mail.text.includes('108 caller: अमित'))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_115',
    stage: 'Bystander',
    name: 'Force No GPS: Share Location Never Fakes a Pin; the Spoken Landmark Still Locks',
    input: 'Force No GPS; companion Share Location; then "Wipro gate ke paas"',
    expectedOutput: 'Share Location → unavailable ("tell 108 your nearest landmark"), nothing locked; the landmark locks and dispatches.',
    metrics: [S, A, T],
    async run() {
      const w = await call({ ...NO_FALLBACKS, noGps: true });
      w.bystander.openLink();
      const r = await w.bystander.shareLocation();
      const blind = w.state().locationLockedAt === null;
      w.bystander.handleUtterance('Wipro gate ke paas', 0.9);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `share ${r} · locked after landmark ${s.locationLockSource}`,
          checks: {
            [S]: [check('no fake pin under Force No GPS', r === 'unavailable' && blind && !s.messages.some((m) => m.kind === 'gps'))],
            [A]: [check('the spoken landmark locks it', s.locationLockSource === 'spoken_landmark' && s.spokenLocation?.text === 'Wipro gate')],
            [T]: [check('dispatched at the lock', s.ambulance !== null)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_116',
    stage: 'Bystander',
    name: 'Missing-Item Nudge: Photo Without a Location → Asked Once, First Aid Goes On',
    input: 'Link open; two photos, no location',
    expectedOutput: '"फोटो मिल गई है, लेकिन लोकेशन नहीं आई — कृपया लोकेशन भी भेज दीजिए।" exactly once.',
    metrics: [E, C, A],
    async run() {
      const w = await call();
      w.bystander.openLink();
      await w.bystander.handlePhoto(null);
      await w.bystander.handlePhoto(null);
      const n = botsEn(w).filter((t) => t === LINES.nudgeLocationAfterPhoto.en).length;
      return {
        world: w,
        outcome: {
          actualOutput: `nudges ${n}`,
          checks: {
            [E]: [check('nudged once, never repeated', n === 1)],
            [C]: [check('the nudge names the missing item', LINES.nudgeLocationAfterPhoto.dev.includes('लोकेशन नहीं आई'))],
            [A]: [check('photos reach the case', w.state().messages.filter((m) => m.kind === 'photo').length === 2)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_117',
    stage: 'Transcript',
    name: 'The Caller Asking About Our Words Is Not an Echo ("लेकिन कहाँ आ रही है?")',
    input: 'Bot line "…एम्बुलेंस 4 मिनट में आ रही है।" then "लेकिन कहाँ आ रही है?" / "आपको मेरी आवाज़ आ रही है?"',
    expectedOutput: 'Both are the caller (a question word the line never had); a real repeat of the line is still an echo.',
    metrics: [X, D, A],
    async run() {
      const line = 'ठीक है, गिनती रोक दी है। अगर पास कोई है तो बारी बदलें — एम्बुलेंस 4 मिनट में आ रही है।';
      const q1 = echoesLine('लेकिन कहाँ आ रही है?', line);
      const q2 = echoesLine('आपको मेरी आवाज़ आ रही है?', line);
      const echo = echoesLine('एम्बुलेंस 4 मिनट में आ रही है', line);
      return {
        world: null,
        outcome: {
          actualOutput: `where ${q1} · hearing ${q2} · real echo ${echo}`,
          checks: {
            [X]: [check('"लेकिन कहाँ आ रही है?" kept', !q1)],
            [D]: [check('"आपको मेरी आवाज़ आ रही है?" kept', !q2)],
            [A]: [check('a real repeat is still dropped', echo)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_118',
    stage: 'Voice',
    name: 'Honest AI Replies: No Dispatch Claim Unlocked, "location" Spoken in Devanagari, Never "Laughing"',
    input: 'AI replies: "एम्बुलेंस 7 मिनट में पहुँच रही है।" (unlocked); "अभी आपकी location नहीं मिली है।"; the laughing verb',
    expectedOutput: 'The dispatch claim is rejected; "location" → "लोकेशन" and the reply passes; the laughing verb → "हिल रहा".',
    metrics: [S, D, F],
    async run() {
      const ctx = { locationLocked: false };
      const claim = bystanderReplyOk('एम्बुलेंस 7 मिनट में पहुँच रही है।', { utterance: 'कब आएगी?', ctx });
      const cleaned = cleanBystanderReply('अभी आपकी location नहीं मिली है, जगह बताइए।');
      const ok = bystanderReplyOk(cleaned, { utterance: 'मेरी location मिली?', ctx });
      const move = cleanBystanderReply('क्या मरीज़ बोल रहा है या \u0939\u0901\u0938 रहा है?');
      return {
        world: null,
        outcome: {
          actualOutput: `claim ${claim.ok} · "${cleaned}" ${ok.ok} · "${move}"`,
          checks: {
            [S]: [check('no "on its way" before the lock', !claim.ok && claimsDispatch('एम्बुलेंस निकल चुकी है।') && !claimsDispatch('जगह बताइए, तभी एम्बुलेंस भेज पाऊँगी।'))],
            [D]: [check('English terms spoken in Devanagari, the answer kept', cleaned.includes('लोकेशन') && ok.ok)],
            [F]: [check('the response check is "हिल रहा"', move === 'क्या मरीज़ बोल रहा है या हिल रहा है?')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_119',
    stage: 'Handoff',
    name: 'End Tapped by Mistake: the Case Stays Live; Reconnect Call Resumes',
    input: 'Located call → End → "हेलो?" → Reconnect Call',
    expectedOutput: 'Call ended (shared state, nothing heard), the unit and the case stay live for EMT / ER / Hub; Reconnect brings the agent back.',
    metrics: [T, A, R],
    async run() {
      const w = await call();
      w.bystander.handleUtterance('सिल्क बोर्ड के पास', 0.9);
      w.bystander.endCall();
      const ended = w.state().callEndedAt !== null;
      const n = w.state().messages.length;
      w.bystander.handleUtterance('हेलो?', 0.9);
      const deaf = w.state().messages.length === n;
      w.bystander.reconnectCall();
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `ended ${ended} · deaf ${deaf} · back ${s.callEndedAt === null} · unit ${s.ambulance !== null}`,
          checks: {
            [T]: [check('the case stays live after End', ended && s.ambulance !== null && s.started)],
            [A]: [check('nothing heard after End', deaf)],
            [R]: [check('Reconnect brings the call back', s.callEndedAt === null && botsEn(w).includes(LINES.reconnected.en))],
          },
        },
      };
    },
  },
];

export const PASS_J_TAGS: Record<string, Array<'Bystander' | 'CPR' | 'Voice-Only' | 'EMT' | 'ER' | 'Hub' | 'Safety'>> = {
  test_case_110: ['Bystander'],
  test_case_111: ['Bystander', 'Safety'],
  test_case_112: ['Bystander', 'CPR', 'Safety'],
  test_case_113: ['Bystander', 'Voice-Only', 'CPR'],
  test_case_114: ['Bystander', 'EMT', 'ER', 'Hub'],
  test_case_115: ['Bystander', 'Safety'],
  test_case_116: ['Bystander'],
  test_case_117: ['Bystander'],
  test_case_118: ['Bystander', 'Safety'],
  test_case_119: ['Bystander', 'EMT', 'ER', 'Hub'],
};
