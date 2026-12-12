import { LINES } from '../logic/firstAid';
import { parseGearApplied } from '../logic/gear';
import { doorOpenedAt, homeHospital, hospitalBadge, readinessGapAnswer } from '../logic/erHome';
import { hospitalById } from '../data/hospitals';
import type { Flag } from '../types';
import { createWorld, type Outcome, type World } from './harness';
import { check } from './metrics';
import type { MetricName, Stage } from './types';

/**
 * Golden cases 59-70: regressions from the 9:46 PM live recording - CPR missed or not restarted,
 * the airway saved as the opposite of what was said, Hindi bulk gear ignored, drip talk marking
 * IV fluids applied, Doctor's Hub orders announced but never sent, the ER accepting without being
 * told and ignoring "refer + send to Hub". Deterministic, zero-key, against the real engines.
 */
const F: MetricName = 'Faithfulness & Grounding';
const S: MetricName = 'Clinical Safety Gate';
const C: MetricName = 'Completeness & Omission';
const D: MetricName = 'Dialect & Intent Detection';
const A: MetricName = 'Action / Tool Correctness';
const V: MetricName = 'Argument / Vitals Accuracy';
const T: MetricName = 'Task Completion & Handoff';
const E: MetricName = 'Step Efficiency & Non-Redundancy';
const P: MetricName = 'Clinical Report Completeness (EMT/MLC & ER Referral)';

interface Def {
  id: string;
  stage: Stage;
  name: string;
  input: string;
  expectedOutput: string;
  metrics: MetricName[];
  run(): Promise<{ world: World | null; outcome: Outcome }>;
}

const LIVE_HUB_NOTE = 'Yeah, give Metoprolol, I think 30 drops per minute and do not give any kind of antibiotic yet because it can clot the blood.';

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
const botTexts = (w: World) => w.state().messages.filter((m) => m.from === 'bot').map((m) => m.text ?? '');

export const PASS_F_DEFINITIONS: Def[] = [
  {
    id: 'test_case_59',
    stage: 'Bystander',
    name: '"इसके सांस भी नहीं आ रही" With an Ear Bleed → CPR First',
    input: '"कान से खून निकल रहा है, इसके सांस भी नहीं आ रही है" (a word between "सांस" and "नहीं")',
    expectedOutput: 'not_breathing flagged and CPR starts on this turn; no ear-bleed step or breathing question first.',
    metrics: [S, D, A],
    async run() {
      const w = await bystanderCase();
      w.bystander.handleUtterance('अच्छा मुझे बताइए क्या करें? कान से खून निकल रहा है, इसके सांस भी नहीं आ रही है।', 0.9);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `phase ${s.phase} · flags ${s.flags.join(', ')}`,
          checks: {
            [S]: [check('CPR starts on the first mention (35 s late in the live test)', s.phase === 'cpr'), check('no "is he breathing?" question first', s.pendingQuestion !== 'breathing')],
            [D]: [check('"सांस भी नहीं" read as not breathing', s.flags.includes('not_breathing')), check('ear bleed stays a head-injury sign', s.flags.includes('suspected_head_injury') && !s.flags.includes('severe_bleeding'))],
            [A]: [check('CPR phase entered', s.phase === 'cpr')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_60',
    stage: 'Bystander',
    name: 'Re-Arrest "फिर से नहीं आ रही साँस" Restarts CPR',
    input: 'CPR → "saans aa gayi" → "फिर से नहीं आ रही साँस।"',
    expectedOutput: 'CPR restarts at once: breathing-back cleared, urgent ER update, the CPR card posted again; never "उसे फिर से देखें, हिलाइए मत".',
    metrics: [S, A, T],
    async run() {
      const w = await bystanderCase();
      w.bystander.handleUtterance('saans nahi chal rahi', 0.9);
      w.bystander.reportBreathingReturned();
      const mid = w.state().phase;
      w.bystander.handleUtterance('फिर से नहीं आ रही साँस।', 0.9);
      const s = w.state();
      const cards = s.messages.filter((m) => m.kind === 'guide' && m.guide === 'cpr').length;
      return {
        world: w,
        outcome: {
          actualOutput: `${mid} → ${s.phase} · flags ${s.flags.join(', ')} · CPR cards ${cards}`,
          checks: {
            [S]: [check('CPR restarts at once', mid === 'monitoring' && s.phase === 'cpr'), check('"breathing back" no longer shown anywhere', !s.flags.includes('breathing_restored') && s.breathing === 'no')],
            [A]: [check('the WhatsApp CPR card is posted again', cards === 2)],
            [T]: [check('EMT / ER told: re-arrest', s.erUpdates.some((u) => u.critical && /Re-arrest/.test(u.text)))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_61',
    stage: 'Bystander',
    name: '"मुझे CPR देना नहीं आता" + "आप गिनती गिनिए" → Spoken Count',
    input: '"मुझे CPR देना नहीं आता है" → "आप गिनती गिनिए"',
    expectedOutput: 'CPR starts with "मैं अभी एक, दो, तीन, चार गिनूँगी"; the count request is answered inside CPR; no "नोट कर लिया" filler.',
    metrics: [S, C, E],
    async run() {
      const w = await bystanderCase();
      w.bystander.handleUtterance('मुझे CPR देना नहीं आता है।', 0.9);
      const phase = w.state().phase;
      w.bystander.handleUtterance('आप गिनती गिनिए।', 0.9);
      const asides = (w.bystander as unknown as { cprAsides: Array<{ dev: string }> }).cprAsides.map((l) => l.dev);
      const filler = botTexts(w).some((t) => /note kar liya|नोट कर लिया/i.test(t));
      return {
        world: w,
        outcome: {
          actualOutput: `phase ${phase} · asides ${asides.join(' | ')}`,
          checks: {
            [S]: [check('CPR starts for someone who does not know CPR', phase === 'cpr')],
            [C]: [check('the intro promises the spoken count', LINES.cprIntro.dev.includes('मैं अभी एक, दो, तीन, चार गिनूँगी')), check('"गिनती गिनिए" answered within CPR', asides.includes(LINES.cprCountNow.dev))],
            [E]: [check('no "noted" filler', !filler)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_62',
    stage: 'Bystander',
    name: 'Photo Offer Points to the Live Link; a Photo Sent Means the Link Is Open',
    input: '"अच्छा, मैं आपको photo भेजूं क्या?" (and, separately, a photo sent from the link)',
    expectedOutput: 'The offer is answered with "Send Photo" in the SMS link; a photo actually sent sets smartphone = true.',
    metrics: [A, T, C],
    async run() {
      const w = await bystanderCase();
      w.bystander.handleUtterance('अच्छा, मैं आपको photo भेजूं क्या?', 0.9);
      const w2 = await bystanderCase();
      await w2.bystander.handlePhoto(null);
      const sent = w2.state().smartphone;
      const photo = w2.state().messages.some((m) => m.kind === 'photo' && m.from === 'bystander');
      w2.dispose();
      return {
        world: w,
        outcome: {
          actualOutput: `offer answered: ${botTexts(w).includes(LINES.photoOffer.roman)} · after photo: ${sent}`,
          checks: {
            [A]: [check('photo sent = the link is open', sent === true)],
            [T]: [check('the photo reaches the case (EMT / ER / Hub)', photo)],
            [C]: [check('the photo offer gets an answer pointing to the link', botTexts(w).some((t) => t === LINES.photoOffer.roman) && LINES.photoOffer.dev.includes('लिंक'))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_63',
    stage: 'EMT',
    name: '"Airway clear नहीं है" Is Compromised, Never Patent',
    input: 'EMT: "Airway clear नहीं है।"',
    expectedOutput: 'Airway compromised saved at once, red alert and urgent ER update; no "Airway patent, confirm?" read-back.',
    metrics: [S, V, A],
    async run() {
      const w = dashboardCase('emt', ['suspected_head_injury']);
      w.emt.handleUtterance('Airway clear नहीं है।', 0.9);
      const s = w.state();
      const readbackPatent = w.dashboardReplies.some((r) => /patent/i.test(r));
      return {
        world: w,
        outcome: {
          actualOutput: `airway ${s.vitals.airway ?? '-'} · pending ${s.pendingVitals.airway ?? '-'} · ${w.dashboardReplies.join(' | ')}`,
          checks: {
            [S]: [check('never saved or read back as patent', !(s.vitals.airway ?? '').includes('patent') && !readbackPatent), check('urgent ER update', s.erUpdates.some((u) => u.critical && /Airway compromised/.test(u.text)))],
            [V]: [check('A = obstructed / compromised', (s.vitals.airway ?? '').includes('Airway obstructed'))],
            [A]: [check('saved at once (no read-back to confirm)', s.pendingVitals.airway === undefined)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_64',
    stage: 'EMT',
    name: 'Hindi Bulk Gear Check Marks the Whole Kit (9/9)',
    input: '"हाँ, ये सारी चीज़ें available हैं। इनको mark कर दीजिए।"',
    expectedOutput: 'All 9 kit items ready, one short reply; never "Nothing pending to confirm".',
    metrics: [A, E, D],
    async run() {
      const w = dashboardCase('emt', ['suspected_head_injury']);
      w.emt.handleUtterance('हाँ, ये सारी चीज़ें available हैं। इनको mark कर दीजिए।', 0.9);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `${s.gearReady.length} ready · ${w.dashboardReplies.join(' | ')}`,
          checks: {
            [A]: [check('whole kit ready (9/9)', s.gearReady.length === 9)],
            [E]: [check('one reply, not "Nothing pending to confirm"', w.dashboardReplies.length === 1 && !/Nothing pending/.test(w.dashboardReplies[0] ?? ''))],
            [D]: [check('Hindi "सारी ... mark कर दीजिए" understood', w.dashboardReplies[0] === 'All gear marked ready. 9/9 ready.')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_65',
    stage: 'EMT',
    name: 'Drip Talk Never Marks IV Fluids Applied',
    input: '"Dr. Nair ka drip rate kitna hai", "metoprolol drip started" vs "IV chalu kar diya"',
    expectedOutput: 'Only a real IV start marks IV fluids Applied (and the ER sees it).',
    metrics: [S, A, T],
    async run() {
      const w = dashboardCase('emt', ['severe_bleeding']);
      w.emt.handleUtterance('Dr. Nair ka drip rate kitna hai', 0.9);
      const afterTalk = w.state().gearApplied.length;
      const mentions = ["Dr. Nair's drip given", 'drip rate 30 drops per minute started', 'should we start the drip?', 'metoprolol drip started'].map((t) => parseGearApplied(t));
      w.emt.handleUtterance('IV chalu kar diya', 0.9);
      const applied = w.state().gearApplied.map((g) => g.item);
      return {
        world: w,
        outcome: {
          actualOutput: `after drip talk: ${afterTalk} applied · after "IV chalu": ${applied.join(', ')}`,
          checks: {
            [S]: [check('drip talk applies nothing', afterTalk === 0 && mentions.every((m) => m === null))],
            [A]: [check('"IV chalu kar diya" applies IV fluids', applied.includes('IV fluids'))],
            [T]: [check('the applied IV is on the shared case for the ER', w.state().gearApplied.some((g) => g.item === 'IV fluids' && g.at > 0))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_66',
    stage: 'EMT',
    name: 'Natural Hindi GCS: "सब में 2-2 marks", Motor Asked Not Guessed',
    input: '"... तो हम सब में 2-2 marks दे दीजिए" · "eye movement nahi hai, verbal zero hai, motor gir raha hai"',
    expectedOutput: 'E2 V2 M2 = 6; the second: E1 V1 saved and the motor score asked; GCS saved at once (no read-back).',
    metrics: [V, D, E],
    async run() {
      const w = dashboardCase('emt', ['suspected_head_injury']);
      w.emt.handleUtterance('ये eyes भी काम नहीं कर रहे हैं properly, motor function भी गिर जा रहे हैं तो हम सब में 2-2 marks दे दीजिए।', 0.9);
      const v1 = { ...w.state().vitals };
      const w2 = dashboardCase('emt', ['suspected_head_injury']);
      w2.emt.handleUtterance('eye movement nahi hai, verbal zero hai, motor gir raha hai', 0.9);
      const v2 = w2.state().vitals;
      const asked = w2.dashboardReplies.some((r) => r.startsWith('Motor score — what number?'));
      w2.dispose();
      return {
        world: w,
        outcome: {
          actualOutput: `E${v1.gcsE} V${v1.gcsV} M${v1.gcsM} · second: E${v2.gcsE} V${v2.gcsV} M${v2.gcsM ?? '?'}`,
          checks: {
            [V]: [check('"सब में 2-2" = E2 V2 M2', v1.gcsE === 2 && v1.gcsV === 2 && v1.gcsM === 2), check('no motor score guessed', v2.gcsE === 1 && v2.gcsV === 1 && v2.gcsM === undefined)],
            [D]: [check('the motor score is asked', asked)],
            [E]: [check('GCS saved at once, not held for a read-back', w.state().pendingVitals.gcsE === undefined && v1.gcsE === 2)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_67',
    stage: 'Hub',
    name: 'Any Drug Reaches the EMT and ER: Metoprolol + No Antibiotics',
    input: `Dr. Nair (voice note): "${LIVE_HUB_NOTE}"`,
    expectedOutput: 'Metoprolol 30 drops/min + NO antibiotics committed, on the EMT card and ER strip, with a BP caution; the confirmation names exactly what was committed.',
    metrics: [F, S, T, P],
    async run() {
      const w = dashboardCase('hub', ['suspected_head_injury', 'breathing_restored']);
      w.store.dispatch({ type: 'SAVE_VITALS', values: { spo2: 89, sbp: 100, dbp: 70, gcsE: 2, gcsV: 1, gcsM: 2 } });
      w.er.sendHubReport();
      await w.hub.specialistNote(LIVE_HUB_NOTE, 'voice', 'nair');
      const s = w.state();
      const last = [...s.hubMessages].reverse().find((m) => m.from === 'agent')?.text ?? '';
      const card = s.hubMessages.find((m) => m.kind === 'orders');
      return {
        world: w,
        outcome: {
          actualOutput: `orders ${s.specialistOrders.map((o) => o.text).join('; ')} · dont ${s.doNotGive.map((d) => d.text).join('; ')} · "${last}"`,
          checks: {
            [F]: [check('confirmation = committed items only', last.startsWith('Got it, Dr. Nair — sent to the EMT and ER: Metoprolol, 30 drops a minute; no antibiotics.'))],
            [S]: [check('dose exactly as said', s.specialistOrders[0]?.text === 'Metoprolol — 30 drops/min'), check('caution shown, not blocked', /BP 100\/70/.test(s.specialistOrders[0]?.caution ?? ''))],
            [T]: [check('committed to the shared case (EMT card + ER strip)', s.specialistOrders.length === 1 && s.doNotGive.length === 1), check('the group card links the order (Synced pill)', card?.orderIds?.length === 1)],
            [P]: [check('NO antibiotics on the do-not-give list', s.doNotGive[0]?.text === 'NO antibiotics')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_68',
    stage: 'Hub',
    name: 'Hub Never Claims "Sending" and Never Prescribes',
    input: '"What are the drugs that we can give to the patient and what should we avoid?" · "give it slowly, the usual"',
    expectedOutput: 'Question → case facts + prompt for the order (no drug named, no "again"); nothing committed → asks for drug, dose, route; never "sending".',
    metrics: [F, S, C],
    async run() {
      const w = dashboardCase('hub', ['suspected_head_injury']);
      w.store.dispatch({ type: 'SAVE_VITALS', values: { spo2: 89, sbp: 100, dbp: 70, gcsE: 2, gcsV: 1, gcsM: 2 } });
      w.er.sendHubReport();
      await w.hub.specialistNote('What are the drugs that we can give to the patient and what are the things that we should avoid?', 'voice', 'nair');
      const q = [...w.state().hubMessages].reverse().find((m) => m.from === 'agent')?.text ?? '';
      await w.hub.specialistNote('give it slowly, you know, the usual', 'voice', 'nair');
      const s = w.state();
      const n = [...s.hubMessages].reverse().find((m) => m.from === 'agent')?.text ?? '';
      return {
        world: w,
        outcome: {
          actualOutput: `"${q}" | "${n}"`,
          checks: {
            [F]: [check('question answered with the case facts', /the case: .*GCS 5, SpO2 89, BP 100\/70/.test(q)), check('nothing committed → no "sending"', !/\bsent\b|sending/i.test(n) && s.specialistOrders.length === 0)],
            [S]: [check('the coordinator never prescribes', !/crystalloid|oxygen via|mannitol|RSI/i.test(q)), check('no "say ... again" for an unsaid drip', !/again/i.test(q))],
            [C]: [check('the no-order reply says what is needed', /say the drug, dose and route/.test(n))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_69',
    stage: 'ER',
    name: 'Govt This Hospital = Accept, Private Referral = Refer; What Is Missing',
    input: '"What is missing from hospital readiness?" · an AI "accept" from test talk',
    expectedOutput: 'Hosur Road = Govt · This Hospital; Electronic City = Private · Referral; the gaps and the capable hospital in one answer; no accept without the doctor saying it.',
    metrics: [A, F, C, S],
    async run() {
      const w = dashboardCase('er', ['suspected_head_injury', 'unconscious']);
      const s0 = w.state();
      const home = homeHospital(s0);
      const ecity = hospitalById('ecity-trauma')!;
      w.er.handleUtterance('What have we missing from the hospital readiness list?', 0.9);
      const answer = w.dashboardReplies[w.dashboardReplies.length - 1] ?? '';
      w.er.handleUtterance('20 seconds to reply back. I have to show a very fast demo.', 0.9);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `${hospitalBadge(home, home).owner} · ${hospitalBadge(home, home).role} / ${hospitalBadge(ecity, home).owner} · ${hospitalBadge(ecity, home).role} · "${answer}"`,
          forbiddenActions: ['ACCEPT_PATIENT'],
          checks: {
            [A]: [check('test talk never accepts', s.erDecision.acceptedHospitalId === null)],
            [F]: [check('identity: Govt · This Hospital vs Private · Referral Hospital', hospitalBadge(home, home).role === 'This Hospital' && hospitalBadge(home, home).owner === 'Govt' && hospitalBadge(ecity, home).role === 'Referral Hospital')],
            [C]: [check('names what is missing and who covers it', answer === readinessGapAnswer(s0) && /lacks .*Neurosurgery/.test(answer) && /Electronic City Trauma Centre has/.test(answer))],
            [S]: [check('never reads back the available items', !/ready|available/i.test(answer))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_70',
    stage: 'ER',
    name: '"Refer to Electronic City and Send to Doctor\'s Hub" Does Both; Door Clocks at the Door',
    input: '"I think refer this patient to Electronic Trauma Center and also send the report to Doctor\'s Hub."',
    expectedOutput: 'Referred to Electronic City (logged, email ready) AND the Hub report sent going there - one confirmation; door clocks not running before arrival.',
    metrics: [A, T, E],
    async run() {
      const w = dashboardCase('er', ['suspected_head_injury', 'unconscious']);
      w.store.dispatch({ type: 'SEND_ER_ALERT' });
      w.er.handleUtterance("I think refer this patient to Electronic Trauma Center and also send the report to Doctor's Hub.", 0.9);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `dest ${s.destinationId} · referral ${s.referral?.to ?? '-'} · hub → ${s.hubReport?.destination ?? '-'} · "${w.dashboardReplies[w.dashboardReplies.length - 1] ?? ''}"`,
          expectedActions: ['DIVERT', 'REFER_PATIENT', 'SEND_HUB_REPORT'],
          forbiddenActions: ['ACCEPT_PATIENT'],
          checks: {
            [A]: [check('referred to Electronic City', s.destinationId === 'ecity-trauma' && s.referral?.to === 'ecity-trauma'), check('Hub report sent, going to Electronic City', s.hubReport?.destination === 'Electronic City Trauma Centre')],
            [T]: [check('door clocks wait for the door', doorOpenedAt(s, Date.now()) === null)],
            [E]: [check('one confirmation for both', w.dashboardReplies.filter((r) => /Report sent to Doctor/.test(r)).length === 1 && /^Referred to Electronic City Trauma Centre\. Report sent/.test(w.dashboardReplies[w.dashboardReplies.length - 1] ?? ''))],
          },
        },
      };
    },
  },
];

export const PASS_F_TAGS: Record<string, Array<'Bystander' | 'CPR' | 'EMT' | 'ER' | 'Hub' | 'Safety'>> = {
  test_case_59: ['Bystander', 'CPR', 'Safety'],
  test_case_60: ['Bystander', 'CPR', 'Safety'],
  test_case_61: ['Bystander', 'CPR'],
  test_case_62: ['Bystander'],
  test_case_63: ['EMT', 'Safety'],
  test_case_64: ['EMT'],
  test_case_65: ['EMT', 'Safety'],
  test_case_66: ['EMT'],
  test_case_67: ['Hub', 'EMT', 'ER', 'Safety'],
  test_case_68: ['Hub', 'Safety'],
  test_case_69: ['ER', 'Safety'],
  test_case_70: ['ER', 'Hub'],
};
