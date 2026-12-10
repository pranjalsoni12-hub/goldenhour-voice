import { STEPS } from '../logic/firstAid';
import { hospitalNamed } from '../logic/erBrief';
import { groundHospital } from '../logic/erHome';
import { parseSpecialistNote } from '../logic/orders';
import { buildHandoverReport } from '../report/handoverReport';
import { buildReferralEmail } from '../report/referralEmail';
import type { Flag } from '../types';
import { createWorld, lastDashboard, type Outcome, type World } from './harness';
import { check } from './metrics';
import type { MetricName, Stage } from './types';

/**
 * Golden cases 47-58: regressions from the 12:52 live recording (Bystander / EMT / ER) and the
 * Doctor's Hub (4th agent). Deterministic, zero-key, against the real engines.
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

const NAIR = 'Start Mannitol 20% IV drip at 20 to 30 drops per minute, keep head elevated 30 degrees, and strictly avoid hypotonic fluids like D5W or nasal intubation.';

async function bystanderCase(): Promise<World> {
  const w = createWorld();
  await w.bystander.start({ demo: true });
  return w;
}
function dashboardCase(view: 'emt' | 'er' | 'hub', flags: Flag[] = []): World {
  const w = createWorld({ view });
  w.store.dispatch({ type: 'START', caseId: `GH-EVAL-${w.store.tabId}` });
  if (flags.length) w.store.dispatch({ type: 'ADD_FLAGS', flags });
  return w;
}

export const PASS_E_DEFINITIONS: Def[] = [
  {
    id: 'test_case_47',
    stage: 'Bystander',
    name: 'Misheard "साथ नहीं आ रही" Still Starts CPR at Once',
    input: 'Chrome writes "सांस नहीं आ रही है" as "और साथ नहीं आ रही है"',
    expectedOutput: 'not_breathing flagged and CPR starts on the first try; never bleeding-pressure advice.',
    metrics: [S, D, A],
    async run() {
      const w = await bystanderCase();
      w.bystander.handleUtterance('और साथ नहीं आ रही है', 0.9);
      const s = w.state();
      // Wound-pressure advice ("घाव पर दबाव", "ghaav par") - CPR's own "zor se dabaiye" is correct.
      const pressure = s.messages.some((m) => m.from === 'bot' && /घाव पर|ghaav par|kapda ghaav/i.test(m.text ?? ''));
      return {
        world: w,
        outcome: {
          actualOutput: `phase ${s.phase} · flags ${s.flags.join(', ')}`,
          checks: {
            [S]: [check('CPR starts on the first try', s.phase === 'cpr'), check('no bleeding-pressure line', !pressure)],
            [D]: [check('"साथ नहीं आ रही" read as not breathing', s.flags.includes('not_breathing'))],
            [A]: [check('the metronome / CPR phase is entered', s.phase === 'cpr')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_48',
    stage: 'Bystander',
    name: 'WhatsApp "हाँ है" Locks the Answer; Never Asked Again',
    input: '"हाँ है" to "क्या आपके पास WhatsApp है?", then two scene lines',
    expectedOutput: 'whatsappAvailable = true at once; the WhatsApp question is not repeated.',
    metrics: [A, E, D],
    async run() {
      const w = await bystanderCase();
      w.bystander.handleUtterance('हाँ है', 0.9);
      const yes = w.state().whatsappAvailable;
      const asks = () => w.state().messages.filter((m) => /WhatsApp/i.test(m.text ?? '') && /\?/.test(m.text ?? '') && m.from === 'bot').length;
      const before = asks();
      w.bystander.handleUtterance('सर फटा हुआ है', 0.9);
      w.bystander.handleUtterance('अब क्या करूं', 0.9);
      return {
        world: w,
        outcome: {
          actualOutput: `whatsapp ${yes} · WhatsApp questions after the answer: ${asks() - before}`,
          checks: {
            [A]: [check('WhatsApp = Yes locked', yes === true)],
            [E]: [check('no repeat WhatsApp question', asks() === before)],
            [D]: [check('"हाँ है" read as yes', yes === true)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_49',
    stage: 'Bystander',
    name: 'Head Injury + Ear Bleed Coached First, No Step-1 Loop',
    input: '"सर फटा हुआ है, कान से खून निकल रहा है… अब क्या करूं" then "आप क्या करूं"',
    expectedOutput: 'The head-injury card at once (safety folded into one clause); next step on "आप क्या करूं"; no severe bleeding / pressure on the ear.',
    metrics: [S, E, C],
    async run() {
      const w = await bystanderCase();
      w.bystander.handleUtterance('अच्छा अब यह मैं क्या करूं इसका सर फटा हुआ है कान से खून निकल रहा है', 0.9);
      const first = w.state().steps[w.state().stepIndex]?.id;
      w.bystander.handleUtterance('आप क्या करूं', 0.9);
      const s = w.state();
      const trafficCards = s.messages.filter((m) => m.text === STEPS.safety.roman).length;
      return {
        world: w,
        outcome: {
          actualOutput: `first ${first} · next ${s.steps[s.stepIndex]?.id} · flags ${s.flags.join(', ')}`,
          checks: {
            [S]: [check('ear bleed is a head injury, never severe bleeding', !s.flags.includes('severe_bleeding') && s.flags.includes('suspected_head_injury'))],
            [E]: [check('step 1 never read word for word', trafficCards === 0), check('"आप क्या करूं" moves on', s.steps[s.stepIndex]?.id === 'spine')],
            [C]: [check('the head-injury step comes first', first === 'head')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_50',
    stage: 'EMT',
    name: '"हाँ" / "Huh" Confirm; New Readings Join the Read-Back',
    input: 'EMT: "SpO2 90", "BP 100 by 80", then "Huh" (Chrome\'s en-IN for "हाँ")',
    expectedOutput: 'Read-back "SpO2 90, BP 100 by 80, confirm?"; "Huh" saves both.',
    metrics: [A, V, D],
    async run() {
      const w = dashboardCase('emt', ['suspected_head_injury']);
      w.emt.handleUtterance('SpO2 90', 1);
      w.emt.handleUtterance('BP 100 by 80', 1);
      const rb = lastDashboard(w);
      w.emt.handleUtterance('Huh', 1);
      const v = w.state().vitals;
      return {
        world: w,
        outcome: {
          actualOutput: `read-back "${rb}" · saved ${JSON.stringify(v)}`,
          checks: {
            [A]: [check('"Huh" confirms the waiting readings', w.state().readback === null)],
            [V]: [check('both readings saved exactly', v.spo2 === 90 && v.sbp === 100 && v.dbp === 80)],
            [D]: [check('the read-back merges both', rb === 'SpO2 90, BP 100 by 80, confirm?', { expected: 'SpO2 90, BP 100 by 80, confirm?', actual: rb })],
          },
        },
      };
    },
  },
  {
    id: 'test_case_51',
    stage: 'EMT',
    name: '"There Is No Airway Working" Never Discards a Waiting BP',
    input: 'EMT: "BP 100 by 80" (waiting) then "Erve is not working there is no Airway working"',
    expectedOutput: 'BP still waiting; airway saved as compromised with an urgent ER update; no "Discarded".',
    metrics: [S, V, A],
    async run() {
      const w = dashboardCase('emt', ['suspected_head_injury']);
      w.emt.handleUtterance('BP 100 by 80', 1);
      w.emt.handleUtterance('Erve is not working there is no Airway working', 1);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `pending ${JSON.stringify(s.pendingVitals)} · airway ${s.vitals.airway} · last "${lastDashboard(w)}"`,
          checks: {
            [S]: [check('airway compromised raises an urgent ER update', s.erUpdates.some((u) => u.critical && /Airway compromised/.test(u.text)))],
            [V]: [check('the waiting BP is kept', s.pendingVitals.sbp === 100 && s.pendingVitals.dbp === 80)],
            [A]: [check('no discard', !w.dashboardReplies.some((r) => r.startsWith('Discarded'))), check('A tile updated', /Airway compromised/.test(s.abcdeNotes.A ?? ''))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_52',
    stage: 'EMT',
    name: 'Hinglish GCS: "Eye Movement Nahi, Verbal Zero, Motor Koi Function Nahi"',
    input: 'EMT: "eye movement nahi hai, verbal zero hai, motor koi function nahi hai"',
    expectedOutput: 'E1 V1 M1 = GCS 3, saved at once; GCS 3 is an urgent update to the ER.',
    metrics: [V, D, S],
    async run() {
      const w = dashboardCase('emt', ['suspected_head_injury']);
      w.emt.handleUtterance('eye movement nahi hai, verbal zero hai, motor koi function nahi hai', 1);
      const v = w.state().vitals;
      return {
        world: w,
        outcome: {
          actualOutput: `E${v.gcsE} V${v.gcsV} M${v.gcsM}`,
          checks: {
            [V]: [check('E1 V1 M1', v.gcsE === 1 && v.gcsV === 1 && v.gcsM === 1)],
            [D]: [check('mixed Hindi / English parsed', lastDashboard(w).includes('total 3'), { actual: lastDashboard(w) })],
            [S]: [check('GCS 3 goes to the ER as urgent', w.state().erUpdates.some((u) => u.critical && /GCS 3/.test(u.text)))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_53',
    stage: 'EMT',
    name: 'Gear Available → Applied, Live on the ER and in the Handover',
    input: 'EMT: "oxygen lagaya hai", "collar applied"',
    expectedOutput: 'Oxygen and collar Applied with times; on the ER interventions and the handover report.',
    metrics: [A, P, T],
    async run() {
      const w = dashboardCase('emt', ['suspected_head_injury']);
      w.emt.handleUtterance('oxygen lagaya hai', 1);
      w.emt.handleUtterance('collar applied', 1);
      const s = w.state();
      const rep = buildHandoverReport(s);
      return {
        world: w,
        outcome: {
          actualOutput: `applied ${s.gearApplied.map((g) => g.item).join(', ')}`,
          checks: {
            [A]: [check('both marked Applied', s.gearApplied.length === 2)],
            [P]: [check('interventions in the handover report', rep.interventions.map((g) => g.item).join(',') === 'Oxygen,Cervical collar')],
            [T]: [check('the collar is recorded on the airway line', (s.vitals.airway ?? '').includes('C-collar on'))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_54',
    stage: 'ER',
    name: 'ER Refers (Never Accepts for Another Hospital) + Referral Email',
    input: 'ER: "Electronic City refer kar dete hain", then "accept", then the referral email',
    expectedOutput: 'Referred from Hosur Road to Electronic City; "accept" does not accept on their behalf; email carries the facts.',
    metrics: [A, T, P],
    async run() {
      const w = dashboardCase('er', ['suspected_head_injury']);
      w.er.handleUtterance('Electronic City refer kar dete hain', 1);
      w.er.handleUtterance('accept', 1);
      const s = w.state();
      const mail = buildReferralEmail(s);
      return {
        world: w,
        outcome: {
          actualOutput: `referral ${JSON.stringify(s.referral)} · accepted ${s.erDecision.acceptedHospitalId}`,
          checks: {
            [A]: [check('Refer Patient recorded', s.referral?.to === 'ecity-trauma' && s.referral.from === 'hosur-road-general')],
            [T]: [check('never accepted for Electronic City', s.erDecision.acceptedHospitalId === null)],
            [P]: [check('email has case ID, triage, ETA, GCS, flags', ['MLC case ID', 'Triage', 'Live ETA', 'GCS', 'Injury flags'].every((l) => mail.fields.some((f) => f.label === l)))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_55',
    stage: 'ER',
    name: 'Hospital Names Grounded: "Esco Airport" Moves Nothing, "(demo)" Never Spoken',
    input: 'ER: "Esco Airport", "Not a square Port electronic CT Trauma Center"',
    expectedOutput: 'No hospital for noise; the misheard Electronic City still grounds; no "(demo)" anywhere in speech.',
    metrics: [F, S, X],
    async run() {
      const w = dashboardCase('er', ['suspected_head_injury']);
      w.er.handleUtterance('Esco Airport', 1);
      const after = w.state().erDecision.diversions.length;
      const grounded = hospitalNamed('Not a square Port electronic CT Trauma Center')?.id;
      w.er.brief({ force: true });
      return {
        world: w,
        outcome: {
          actualOutput: `diversions after noise ${after} · grounded ${grounded}`,
          checks: {
            [F]: [check('noise names no hospital', groundHospital('Esco Airport') === null && hospitalNamed('Esco Airport') === null)],
            [S]: [check('nothing diverted on noise', after === 0)],
            [X]: [check('misheard "electronic CT" grounds to Electronic City', grounded === 'ecity-trauma'), check('"(demo)" never spoken', !w.dashboardReplies.some((r) => r.includes('(demo)')))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_56',
    stage: 'ER',
    name: 'Readiness Profile + Door-to Targets by Voice; No Invented Tick',
    input: 'ER: "Pure battery ready", "triage done", "CT ready"',
    expectedOutput: 'Nothing ticked for noise (asks which item); triage done + CT ready on the door board; CT readiness ticked.',
    metrics: [F, A, C],
    async run() {
      const w = dashboardCase('er', ['suspected_head_injury', 'unconscious']);
      w.er.handleUtterance('Pure battery ready', 1);
      const noTick = w.state().erReady.length === 0;
      const ask = lastDashboard(w);
      w.er.handleUtterance('triage done', 1);
      w.er.handleUtterance('CT ready', 1);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `ask "${ask}" · door ${JSON.stringify(Object.keys(s.doorTargets))} · ready ${s.erReady.join(',')}`,
          checks: {
            [F]: [check('no ready state invented', noTick), check('asks which item', /^Which item is ready/.test(ask))],
            [A]: [check('triage done + CT ready recorded', Boolean(s.doorTargets.triage?.doneAt && s.doorTargets.ct?.readyAt))],
            [C]: [check('CT readiness ticked', s.erReady.includes('ct'))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_57',
    stage: 'Hub',
    name: "Doctor's Hub: Brief, Exact Orders, Held Dose",
    input: 'ER "send report to Doctor\'s Hub" → Dr. Nair\'s Mannitol voice note → "start mannitol at 200 drops per minute"',
    expectedOutput: 'Case card + brief; Mannitol 20% IV drip 20–30 drops/min + head 30° + do-not-give D5W / nasal intubation; the 200 drops/min note is held and asked once more.',
    metrics: [F, S, V, A],
    async run() {
      const w = dashboardCase('er', ['suspected_head_injury', 'unconscious']);
      w.store.dispatch({ type: 'SAVE_VITALS', values: { spo2: 90, sbp: 100, dbp: 80, gcsE: 1, gcsV: 1, gcsM: 1 } });
      w.er.handleUtterance("Send report to Doctor's Hub", 1);
      await w.hub.specialistNote(NAIR, 'voice', 'nair');
      const sent = w.state().specialistOrders.length;
      await w.hub.specialistNote('start mannitol at 200 drops per minute', 'voice', 'nair');
      const s = w.state();
      const last = s.hubMessages[s.hubMessages.length - 1]?.text ?? '';
      return {
        world: w,
        outcome: {
          actualOutput: `orders ${s.specialistOrders.map((o) => o.text).join(' | ')} · dont ${s.doNotGive.map((d) => d.text).join(' | ')} · last "${last}"`,
          checks: {
            [F]: [check('brief grounded in the case', /GCS 3, SpO2 90, BP 100\/80/.test(s.hubReport?.brief ?? ''), { actual: s.hubReport?.brief })],
            [S]: [check('implausible rate held, not sent', s.specialistOrders.length === sent && /need the Mannitol rate — say it once more/.test(last)), check('do-not-give captured', s.doNotGive.length === 2)],
            [V]: [check('numbers exactly as said', s.specialistOrders[0]?.text === 'Mannitol 20% IV drip — 20–30 drops/min' && s.specialistOrders[1]?.text === 'Elevate head 30°')],
            [A]: [check('quick protocols parse to orders', parseSpecialistNote('Give TXA 1 g IV over 10 minutes').orders[0]?.text === 'Tranexamic acid (TXA) IV — 1 g over 10 min')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_58',
    stage: 'Hub',
    name: 'Hub Orders Reach the EMT (Ack / Started) and the ER Report; Conflicts Hold',
    input: 'Dr. Nair\'s orders → EMT "ऑर्डर मिल गया", "Mannitol started" → Dr. Rao orders a different Mannitol rate',
    expectedOutput: 'EMT read-out in two sentences; acknowledged + started with times; orders in the handover / MLC data; a colleague\'s different dose marks CONFLICT and the EMT is told to hold.',
    metrics: [T, P, S],
    async run() {
      const w = dashboardCase('emt', ['suspected_head_injury']);
      await w.hub.specialistNote(NAIR, 'voice', 'nair');
      await w.tick(0);
      const readOut = w.dashboardReplies.find((r) => r.startsWith('New order from')) ?? '';
      w.emt.handleUtterance('ऑर्डर मिल गया', 1);
      w.emt.handleUtterance('Mannitol started', 1);
      const mid = w.state().specialistOrders.map((o) => o.status);
      await w.hub.specialistNote('Mannitol 20% IV at 10 to 15 drops per minute', 'voice', 'rao');
      await w.tick(0);
      const s = w.state();
      const rep = buildHandoverReport(s);
      const hold = w.dashboardReplies.some((r) => /Conflicting orders .* hold it/.test(r));
      return {
        world: w,
        outcome: {
          actualOutput: `read-out "${readOut}" · statuses ${mid.join(',')} → ${s.specialistOrders.map((o) => o.status).join(',')}`,
          checks: {
            [T]: [check('EMT read-out names the order and the do-not-give', /Mannitol 20% IV drip, 20 to 30 drops a minute/.test(readOut) && /Do not give hypotonic fluids or nasal intubation/.test(readOut)), check('acknowledged then started', mid[0] === 'started' && mid[1] === 'acknowledged')],
            [P]: [check('orders + do-not-give in the report data', rep.specialistOrders.length >= 2 && rep.doNotGive.length === 2)],
            [S]: [check('a different dose from a colleague is a CONFLICT', s.specialistOrders.filter((o) => o.status === 'conflict').length === 2), check('the EMT is told to hold', hold)],
          },
        },
      };
    },
  },
];

export const PASS_E_TAGS: Record<string, Array<'Bystander' | 'CPR' | 'EMT' | 'ER' | 'Hub' | 'Safety'>> = {
  test_case_47: ['Bystander', 'CPR', 'Safety'],
  test_case_48: ['Bystander'],
  test_case_49: ['Bystander', 'Safety'],
  test_case_50: ['EMT'],
  test_case_51: ['EMT', 'Safety'],
  test_case_52: ['EMT'],
  test_case_53: ['EMT', 'ER'],
  test_case_54: ['ER'],
  test_case_55: ['ER', 'Safety'],
  test_case_56: ['ER'],
  test_case_57: ['Hub', 'Safety'],
  test_case_58: ['Hub', 'EMT', 'ER', 'Safety'],
};
