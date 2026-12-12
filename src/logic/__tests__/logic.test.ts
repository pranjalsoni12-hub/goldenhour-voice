import { describe, expect, it } from 'vitest';
import { createInitialState, reducer } from '../../state/reducer';
import type { SharedAction, SharedActionBody } from '../../state/actions';
import { pdfSafe, transliterate } from '../../utils/translit';
import { buildSteps, LINES, STEPS, wordCount } from '../firstAid';
import { gcsTotal, parseGcs } from '../gcs';
import { gearForFlags } from '../gear';
import { detectFlags, isAmbulanceArrived, isBreathingHowTo, isBreathingYes, isConfirm, isCprUnknown, isDone, isNo, isPhotoQuestion, isUnsure, isYes, normalize } from '../keywords';
import { buildBrief, buildNextSteps } from '../brief';
import { buildReadiness } from '../readiness';
import { displayTriage } from '../triage';
import { wordsToDigits } from '../numbers';
import { violatesPersona } from '../../../api/chat';
import { computeAlerts, computeTriage, erAlertReasons, triageForState } from '../triage';
import { parseVitals, readbackText, validateVitals } from '../vitals';

describe('numbers', () => {
  it('converts Hindi number words', () => {
    expect(wordsToDigits('spo2 nabbe')).toBe('spo2 90');
    expect(wordsToDigits('bp sau by assii')).toBe('bp 100 by 80');
    expect(wordsToDigits('sau das')).toBe('110');
    expect(wordsToDigits('ek sau bees')).toBe('120');
    expect(wordsToDigits('नब्बे')).toBe('90');
  });
  it('converts English number words', () => {
    expect(wordsToDigits('ninety five by sixty')).toBe('95 by 60');
    expect(wordsToDigits('one hundred and twenty')).toBe('120');
    expect(wordsToDigits('twenty eight')).toBe('28');
  });
});

describe('keywords', () => {
  it('detects Hinglish / Bundelkhandi / Devanagari flags', () => {
    expect(detectFlags('Biker behosh hai, helmet pehna hai')).toEqual(['unconscious', 'helmet_on']);
    expect(detectFlags('mora ke lohu beh rao')).toEqual(['severe_bleeding']);
    expect(detectFlags('KHOON BEH RAHA hai')).toEqual(['severe_bleeding']);
    expect(detectFlags('खून बह रहा है')).toEqual(['severe_bleeding']);
    expect(detectFlags('gardan mein dard, ghutna mud gaya')).toEqual(['suspected_spine', 'suspected_fracture']);
    expect(detectFlags('saans nahi chal rahi')).toEqual(['not_breathing']);
    expect(detectFlags('chhaati mein dard')).toEqual(['chest_pain']);
    expect(detectFlags('kuch samajh nahi aa raha')).toEqual([]);
  });
  it('detects intents', () => {
    expect(isBreathingYes('haan, saans chal rahi hai')).toBe(true);
    expect(isBreathingYes('saans nahi chal rahi')).toBe(false);
    expect(isDone('Ho gaya')).toBe(true);
    expect(isCprUnknown('mujhe CPR nahi aata')).toBe(true);
    expect(isYes('haan ji')).toBe(true);
    expect(isNo('nahi')).toBe(true);
    expect(isNo('haan')).toBe(false);
    expect(isConfirm('Confirm.')).toBe(true);
  });
});

describe('first-aid steps', () => {
  it('always includes the safety baseline', () => {
    expect(buildSteps([]).map((s) => s.id)).toEqual(['safety', 'spine', 'water', 'breathing_check']);
  });
  it('adds helmet and bleeding steps in order', () => {
    expect(buildSteps(['helmet_on', 'severe_bleeding']).map((s) => s.id)).toEqual([
      'safety', 'helmet', 'spine', 'bleeding', 'water', 'breathing_check',
    ]);
  });
  it('can skip the breathing check when breathing is known', () => {
    expect(buildSteps([], { skipBreathingCheck: true }).map((s) => s.id)).not.toContain('breathing_check');
  });
  it('keeps every step short (the Red Cross head / bleeding / do-not-move wording up to 40 words)', () => {
    // Pass J: the head (ear / nose / skull exception), bleeding and do-not-move steps carry the
    // Indian Red Cross wording in full; every other step stays at 12 words or fewer.
    const full = new Set(['head', 'bleeding', 'spine']);
    for (const s of Object.values(STEPS)) {
      const cap = full.has(s.id) ? 40 : 12;
      expect(wordCount(s.roman)).toBeLessThanOrEqual(cap);
      expect(wordCount(s.en)).toBeLessThanOrEqual(cap);
    }
    expect(wordCount(LINES.monitoring.roman)).toBeLessThanOrEqual(12);
  });
});

const HANDOFF = 'Collar on, SpO2 90, BP 95 by 60, RR 28, eyes open to pain, incomprehensible sounds, withdraws from pain.';

describe('vitals + GCS', () => {
  it('parses the reference EMT handoff', () => {
    expect(parseVitals(HANDOFF)).toEqual({
      airway: 'C-collar on',
      spo2: 90,
      sbp: 95,
      dbp: 60,
      rr: 28,
      gcsE: 2,
      gcsV: 2,
      gcsM: 4,
    });
  });
  it('parses Hindi numbers and slash BP', () => {
    expect(parseVitals('SpO2 nabbe, BP sau by assii')).toMatchObject({ spo2: 90, sbp: 100, dbp: 80 });
    expect(parseVitals('blood pressure 120/80 pulse 110')).toMatchObject({ sbp: 120, dbp: 80, hr: 110 });
    expect(parseVitals('SpO2 ninety four')).toMatchObject({ spo2: 94 });
  });
  it('rejects out-of-range values', () => {
    const { valid, rejected } = validateVitals(parseVitals('SpO2 45, BP 300 by 90, RR 70'));
    expect(valid).toEqual({});
    expect(rejected.map((r) => r.key).sort()).toEqual(['rr', 'sbp', 'spo2']);
    expect(validateVitals({ rr: 0 }).valid).toEqual({ rr: 0 });
    expect(validateVitals({ spo2: 100, sbp: 40 }).rejected).toEqual([]);
  });
  it('builds the read-back sentence', () => {
    expect(readbackText({ spo2: 90, sbp: 95, dbp: 60 })).toBe('SpO2 90, BP 95 by 60, confirm?');
  });
  it('computes GCS in plain code', () => {
    expect(gcsTotal(2, 2, 4)).toBe(8);
    expect(gcsTotal(4, 5, undefined)).toBeNull();
    expect(parseGcs('e4 v5 m6')).toEqual({ gcsE: 4, gcsV: 5, gcsM: 6 });
    expect(parseGcs('eyes open to voice confused localises pain')).toEqual({ gcsE: 3, gcsV: 4, gcsM: 5 });
    expect(parseGcs('abnormal flexion')).toEqual({ gcsM: 3 });
  });
});

describe('triage + alerts', () => {
  it('follows RED / GREEN / YELLOW rules', () => {
    expect(computeTriage({ rr: 28, gcs: 8, sbp: 95, walking: false }).level).toBe('RED');
    expect(computeTriage({ rr: 31, gcs: 15, sbp: 120, walking: true }).level).toBe('RED');
    expect(computeTriage({ rr: 18, gcs: 15, sbp: 85, walking: true }).level).toBe('RED');
    expect(computeTriage({ rr: 18, gcs: 15, sbp: 120, walking: true }).level).toBe('GREEN');
    expect(computeTriage({ rr: 18, gcs: 15, sbp: 120, walking: false }).level).toBe('YELLOW');
    expect(computeTriage({ walking: false }).level).toBe('YELLOW');
  });
  it('a CPR / not-breathing patient or SpO2 < 90 is always RED, never YELLOW', () => {
    let k = 0;
    const build = (bodies: SharedActionBody[]) =>
      bodies.reduce((s, b) => reducer(s, { ...b, id: `t${k++}`, at: 1_000_000 + k * 1000 } as SharedAction), createInitialState());
    expect(computeTriage({ notBreathing: true, walking: false })).toEqual({ level: 'RED', reasons: ['Not breathing / CPR'] });
    expect(computeTriage({ notBreathing: true, rr: 18, gcs: 15, sbp: 120, spo2: 98, walking: true }).level).toBe('RED');
    expect(computeTriage({ spo2: 89, walking: false })).toEqual({ level: 'RED', reasons: ['SpO2 89 < 90'] });
    expect(computeTriage({ spo2: 90, walking: false }).level).toBe('YELLOW');

    // Live state: the bystander flag or the CPR phase alone, with or without vitals.
    const cpr = build([{ type: 'START', caseId: 'x' }, { type: 'ADD_FLAGS', flags: ['not_breathing'] }]);
    expect(triageForState(cpr).level).toBe('RED');
    expect(displayTriage(cpr)).toBe('RED');
    expect(triageForState({ ...cpr, flags: [], phase: 'cpr' }).level).toBe('RED');
    const normalVitals = build([
      { type: 'START', caseId: 'x' },
      { type: 'ADD_FLAGS', flags: ['not_breathing'] },
      { type: 'SAVE_VITALS', values: { spo2: 96, sbp: 120, rr: 16 } },
    ]);
    expect(triageForState(normalVitals).level).toBe('RED'); // CPR at the scene outranks reassuring vitals
    // Unconfirmed values still never reach triage.
    const pending = build([{ type: 'START', caseId: 'x' }, { type: 'SET_PENDING_VITALS', values: { spo2: 80 }, readback: 'SpO2 80, confirm?' }]);
    expect(triageForState(pending).level).toBe('YELLOW');
    // The ER alert names CPR once, not twice.
    expect(erAlertReasons(cpr)).toEqual(['Not breathing - CPR in progress']);
  });
  it('raises alert chips', () => {
    const active = computeAlerts({ spo2: 90, sbp: 95, gcsE: 2, gcsV: 2, gcsM: 4 }).filter((a) => a.active).map((a) => a.id);
    expect(active).toEqual(['gcs', 'spo2']);
  });
});

describe('gear', () => {
  it('maps flags to gear', () => {
    expect(gearForFlags(['suspected_spine', 'severe_bleeding', 'not_breathing', 'helmet_on']).map((g) => g.item)).toEqual([
      'Cervical collar', 'Spine board', 'Trauma dressings', 'Tourniquet', 'IV fluids', 'BVM', 'AED', 'Oxygen',
    ]);
  });
});

describe('reducer', () => {
  let n = 0;
  const act = (body: SharedActionBody, at = 1000 + n): SharedAction => ({ ...body, id: `a${n++}`, at }) as SharedAction;

  it('keeps unconfirmed vitals separate until confirm', () => {
    let s = reducer(createInitialState(), act({ type: 'START', caseId: 'GH-1' }));
    s = reducer(s, act({ type: 'SET_PENDING_VITALS', values: { spo2: 90 }, readback: 'SpO2 90, confirm?' }));
    expect(s.vitals.spo2).toBeUndefined();
    expect(s.pendingVitals.spo2).toBe(90);
    s = reducer(s, act({ type: 'CONFIRM_VITALS' }));
    expect(s.vitals.spo2).toBe(90);
    expect(s.pendingVitals).toEqual({});
    expect(s.readback).toBeNull();
    expect(s.vitalsLog).toHaveLength(1);
  });
  it('dedupes flags and stamps updatedAt', () => {
    let s = reducer(createInitialState(), act({ type: 'START', caseId: 'GH-2' }, 5000));
    s = reducer(s, act({ type: 'ADD_FLAGS', flags: ['unconscious'] }, 6000));
    s = reducer(s, act({ type: 'ADD_FLAGS', flags: ['unconscious', 'helmet_on'] }, 7000));
    expect(s.flags).toEqual(['unconscious', 'helmet_on']);
    expect(s.updatedAt).toBe(7000);
    expect(s.crashTime).toBe(5000);
  });
});

describe('translit', () => {
  it('transliterates Devanagari for the PDF', () => {
    expect(transliterate('खून बह रहा है')).toBe('khoon bah rahaa hai');
    expect(pdfSafe('GCS ≤ 8 · ok')).toBe('GCS <= 8 - ok');
  });
});

describe('head injury', () => {
  it('detects suspected_head_injury in Roman Hindi and Devanagari', () => {
    for (const phrase of [
      'sar fat gaya', 'sir fat gaya hai', 'सर फट गया', 'kaan se khoon aa raha', 'kaan mein khoon', 'कान में खून', 'कान से खून',
      'ear se khoon', 'naak se khoon', 'head injury hai', 'sir mein chot lagi', 'सर में चोट',
    ]) {
      expect(detectFlags(phrase), phrase).toContain('suspected_head_injury');
    }
  });
  it('does not treat ear/nose bleeding as severe (press-on) bleeding', () => {
    expect(detectFlags('kaan se khoon nikal raha hai')).toEqual(['suspected_head_injury']);
    expect(detectFlags('kaan se khoon aur pair se khoon beh raha')).toEqual(['severe_bleeding', 'suspected_head_injury']);
  });
  it('inserts the head step after helmet; it says never pack the ear / nose, gentle cloth on the head', () => {
    expect(buildSteps(['helmet_on', 'suspected_head_injury']).map((x) => x.id)).toEqual([
      'safety', 'helmet', 'head', 'spine', 'water', 'breathing_check',
    ]);
    expect(wordCount(STEPS.head.roman)).toBeLessThanOrEqual(40);
    expect(STEPS.head.roman).toMatch(/kapda mat thoonsiye/);
    expect(STEPS.head.dev).toContain('कान या नाक के अंदर कपड़ा मत ठूँसिए, खून को बाहर निकलने दीजिए');
    expect(STEPS.head.dev).toContain('हाथ-पैर के घाव पर ही ज़ोर से दबाते हैं');
  });
  it('maps head injury to collar, board, dressings, suction and oxygen (deduped with spine)', () => {
    const head = ['Cervical collar', 'Spine board', 'Trauma dressings', 'Suction unit', 'Oxygen'];
    expect(gearForFlags(['suspected_head_injury']).map((g) => g.item)).toEqual(head);
    expect(gearForFlags(['suspected_spine', 'suspected_head_injury']).map((g) => g.item)).toEqual(head);
    expect(gearForFlags([], { spo2: 90 }).map((g) => g.item)).toEqual(['Oxygen']);
  });
});

describe('off-script intents', () => {
  it('recognises photo / how-to / unsure', () => {
    expect(isPhotoQuestion('photo dekh ke batao')).toBe(true);
    expect(isPhotoQuestion('फोटो देखो')).toBe(true);
    expect(isPhotoQuestion('kya lag raha hai')).toBe(true);
    expect(isBreathingHowTo('naak ke paas haath rakhun?')).toBe(true);
    expect(isBreathingHowTo('कैसे देखूं')).toBe(true);
    expect(isBreathingHowTo('naak se khoon aa raha')).toBe(false);
    expect(isUnsure('pata nahi')).toBe(true);
    expect(isNo('pata nahi')).toBe(false); // must never start CPR
    expect(isNo('nahi')).toBe(true);
  });
});

describe('brief, next steps, readiness, STANDBY', () => {
  let k = 0;
  const build = (bodies: SharedActionBody[]) =>
    bodies.reduce((s, b) => reducer(s, { ...b, id: `b${k++}`, at: 1_000_000 + k * 1000 } as SharedAction), createInitialState());

  const headCase = () =>
    build([
      { type: 'START', caseId: 'GH-B' },
      { type: 'SET_GPS', messageId: 'g', gps: { lat: 12.8452, lng: 77.6602, accuracy: null, source: 'fallback' } },
      { type: 'ADD_FLAGS', flags: ['suspected_head_injury', 'severe_bleeding'] },
      { type: 'SET_BREATHING', value: 'yes' },
      { type: 'ADD_MESSAGE', message: { id: 'p', from: 'bystander', kind: 'photo', imageUrl: 'data:x', blurry: true } },
    ]);

  it('writes a plain-English brief', () => {
    const brief = buildBrief(headCase(), 1_000_000 + 10 * 60_000).join(' ');
    expect(brief).toMatch(/caller location not given yet - unit not dispatched/); // never a scene from the approximate point
    const located = buildBrief(build([{ type: 'START', caseId: 'x' }, { type: 'LOCK_LOCATION', source: 'spoken_landmark', text: 'Silk Board flyover' }]), 1_000_000 + 60_000).join(' ');
    expect(located).toMatch(/near Silk Board flyover \(spoken landmark, locked\)/);
    expect(brief).toMatch(/Suspected head injury, Severe bleeding/);
    expect(brief).toMatch(/Breathing: YES/);
    expect(brief).toMatch(/1 caller photo\(s\), 1 blurry/);
  });
  it('recommends deterministic next steps from flags and vitals', () => {
    const steps = buildNextSteps(headCase(), 1_000_000 + 10 * 60_000);
    const text = steps.map((s) => s.text).join(' | ');
    expect(text).toMatch(/basilar skull fracture: do NOT pack ear\/nose, apply C-collar, maintain SpO2 ≥ 94%, pre-alert ER for urgent CT Head/);
    expect(text).toMatch(/Control hemorrhage \(direct pressure \/ tourniquet\), 2 large-bore IVs, give TXA within the 3h window/);
    const cpr = buildNextSteps(build([{ type: 'START', caseId: 'x' }, { type: 'ADD_FLAGS', flags: ['not_breathing'] }]));
    expect(cpr[0].text).toMatch(/Continue CPR at 110\/min, BVM ventilation, attach AED/);
  });
  it('builds the hospital readiness checklist', () => {
    const ids = buildReadiness(headCase()).map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining(['bay', 'team', 'blood', 'txa', 'ct', 'cspine']));
    expect(buildReadiness(createInitialState())).toEqual([]);
  });
  it('shows STANDBY with no active case', () => {
    expect(displayTriage(createInitialState())).toBe('STANDBY');
    expect(displayTriage(build([{ type: 'START', caseId: 'x' }]))).toBe('YELLOW');
  });
  it('auto pre-alerts on head injury but never overwrites a manual alert', () => {
    expect(headCase().erAlert).toMatchObject({ mode: 'auto', reasons: ['Suspected head injury'] });
    const manual = build([
      { type: 'START', caseId: 'm' },
      { type: 'SEND_ER_ALERT' },
      { type: 'ADD_FLAGS', flags: ['not_breathing'] },
    ]);
    expect(manual.erAlert?.mode).toBe('manual');
    expect(build([{ type: 'START', caseId: 'y' }, { type: 'ADD_FLAGS', flags: ['helmet_on'] }]).erAlert).toBeNull();
  });
});

describe('Hindi intents', () => {
  it('detects hearing checks, photo offers and "what do I do" in Roman + Devanagari', async () => {
    const { isHearingCheck, isPhotoOffer, isAskWhatToDo } = await import('../keywords');
    for (const t of ['Sunai de raha hai?', 'सुनाई दे रहा है?', 'hello hello', 'हेलो', 'aawaz aa rahi hai?', 'आवाज़ आ रही है'])
      expect(isHearingCheck(t), t).toBe(true);
    for (const t of ['photo bheju?', 'फोटो भेजूं?', 'फ़ोटो भेजूं', 'photo bhej dun kya'])
      expect(isPhotoOffer(t), t).toBe(true);
    for (const t of ['ab kya karu', 'क्या करूं?', 'bataiye', 'बताइए ना'])
      expect(isAskWhatToDo(t), t).toBe(true);
    expect(isHearingCheck('khoon beh raha hai')).toBe(false);
    expect(isPhotoOffer('photo dekh ke batao')).toBe(false);
    expect(isPhotoQuestion('photo dekh ke bataiye kya lag raha hai')).toBe(true);
  });

  it('treats "next" as done', () => {
    expect(isDone('next')).toBe(true);
    expect(isDone('ok next step')).toBe(true);
  });

  it('currentCardLine mirrors the pinned card', async () => {
    const { currentCardLine } = await import('../firstAid');
    const base = { ...createInitialState(), started: true, phase: 'intake' as const };
    expect(currentCardLine(base).line).toBe(LINES.intakeCard);
    expect(currentCardLine({ ...base, pendingQuestion: 'bleeding' }).line).toBe(LINES.askBleeding);
    const steps = buildSteps(['suspected_head_injury']);
    expect(currentCardLine({ ...base, phase: 'steps', steps, stepIndex: 1 })).toEqual({ line: STEPS.head, badge: `Step 2/${steps.length}` });
    expect(currentCardLine({ ...base, phase: 'monitoring' }).line).toBe(LINES.monitoring);
    expect(currentCardLine({ ...base, phase: 'steps', steps, stepIndex: 1, noiseFallback: true }).line).toBe(LINES.noise);
  });
});

describe('step-advance + fracture keywords', () => {
  it('recognises natural Hindi "finished / what next" phrases as done', () => {
    for (const t of [
      'kar di', 'कर दी', 'कर दिया', 'aage bataiye', 'आगे बताइए', 'aage kya', 'आगे क्या', 'ab aage', 'अब आगे',
      'agla', 'अगला', 'ho gaya', 'हो गया', 'done', 'next', 'kar di, ab aage bataiye', 'haan kar diya bhai',
    ])
      expect(isDone(t), t).toBe(true);
  });

  it('matches DONE on word boundaries', () => {
    expect(isDone('kar dijiye')).toBe(false);
    expect(isDone('kya kar dijiye')).toBe(false);
    expect(isDone('hogaya')).toBe(true);
  });

  it('adds tedha / ghutna (Roman + Devanagari) to suspected_fracture', () => {
    for (const t of ['pair tedha ho gaya', 'टेढ़ा हो गया है', 'ghutna sooj gaya', 'घुटना मुड़ गया', 'haath tedhi hai'])
      expect(detectFlags(t), t).toContain('suspected_fracture');
  });
});

describe('hearing-check phrases (zero-key fallback)', () => {
  it('covers "samajh aa raha" / "sun pa rahe" in Roman + Devanagari', async () => {
    const { isHearingCheck, isShortAnswer } = await import('../keywords');
    for (const t of ['क्या आपको मैं समझ आ रहा हूं', 'samajh aa raha hai?', 'sun pa rahi ho?', 'सुन पा रही हैं', 'sun pa rahe ho', 'सुन पा रहे हैं'])
      expect(isHearingCheck(t), t).toBe(true);
    expect(isShortAnswer('haan ji')).toBe(true);
    expect(isShortAnswer('aap mujhe pehle bataiye na ki main kya karun')).toBe(false);
  });
});

describe('natural offline acknowledgement', () => {
  it('acks are short and human - no command words, no "do the step written above" dead end', () => {
    expect(LINES.ackStep.roman).toBe('Ji, main saath hoon.');
    // Never the canned "noted" filler (a live test heard it in answer to "please count").
    for (const l of [LINES.ackStep, LINES.ackStepAlt, LINES.ackMonitor, LINES.ackMonitorAlt]) {
      expect(l.dev).not.toMatch(/नोट कर लिया|लिख लिया/);
      expect(l.roman).not.toMatch(/note kar liya|likh liya/i);
    }
    for (const l of [LINES.ackStep, LINES.ackStepAlt]) {
      expect(l.roman).not.toMatch(/ho gaya|card wala|upar likha/i);
      expect(l.dev).not.toMatch(/ऊपर लिखा|कार्ड वाला/);
    }
  });
});


describe('natural EMT parser + guidance', () => {
  it('heartbeat / heart beat / heart rate / dil ki dhadkan -> HR', () => {
    expect(parseVitals('heartbeat 90').hr).toBe(90);
    expect(parseVitals('heart beat 88').hr).toBe(88);
    expect(parseVitals('heart rate 100').hr).toBe(100);
    expect(parseVitals('dil ki dhadkan 110').hr).toBe(110);
    expect(parseVitals('dhadkan hai 96').hr).toBe(96);
  });

  it('parses natural English + Hinglish GCS phrases', () => {
    const cases: Array<[string, Record<string, number>]> = [
      ['eyes open', { gcsE: 4 }],
      ['aankh khuli hai', { gcsE: 4 }],
      ['eyes open to voice', { gcsE: 3 }],
      ['aawaz par aankh kholta hai', { gcsE: 3 }],
      ['eyes open to pain', { gcsE: 2 }],
      ['dard par aankh khulti hai', { gcsE: 2 }],
      ['eyes not opening', { gcsE: 1 }],
      ['aankh nahi khul rahi', { gcsE: 1 }],
      ['talking normally', { gcsV: 5 }],
      ['theek bol raha hai', { gcsV: 5 }],
      ['confused', { gcsV: 4 }],
      ['groaning', { gcsV: 2 }],
      ['moaning', { gcsV: 2 }],
      ['karah raha hai', { gcsV: 2 }],
      ['not speaking', { gcsV: 1 }],
      ['no verbal', { gcsV: 1 }],
      ['bol nahi raha', { gcsV: 1 }],
      ['awaz nahi aa rahi', { gcsV: 1 }],
      ['obeys commands', { gcsM: 6 }],
      ['haath hila raha hai', { gcsM: 6 }],
      ['withdraws from pain', { gcsM: 4 }],
      ['no movement', { gcsM: 1 }],
      ['haath nahi chal raha', { gcsM: 1 }],
      ['hath nahi chal raha', { gcsM: 1 }],
      ['hil nahi raha', { gcsM: 1 }],
    ];
    for (const [text, want] of cases) expect(parseVitals(text), text).toMatchObject(want);
  });

  it('negative Hinglish phrases beat their positive counterparts', () => {
    expect(parseVitals('aankh nahi khul rahi').gcsE).toBe(1);
    expect(parseVitals('bol nahi raha').gcsV).toBe(1);
    expect(parseVitals('haath nahi chal raha').gcsM).toBe(1);
  });

  it('accepts shorthand E2 V2 M4 and "eyes 2 verbal 2 motor 4"', () => {
    expect(parseVitals('GCS E2 V2 M4')).toMatchObject({ gcsE: 2, gcsV: 2, gcsM: 4 });
    expect(parseVitals('eyes 2 verbal 2 motor 4')).toMatchObject({ gcsE: 2, gcsV: 2, gcsM: 4 });
  });

  it('a full Hinglish handoff sentence gives E1 V1 M1', () => {
    expect(parseVitals('aankh nahi khul rahi, bol nahi raha, haath nahi chal raha')).toMatchObject({ gcsE: 1, gcsV: 1, gcsM: 1 });
  });

  it('missingCore / savedPrompt / emtHint', async () => {
    const { missingCore, savedPrompt, emtHint, EMT_HINT } = await import('../vitals');
    expect(missingCore({})).toEqual(['Airway', 'RR', 'SpO2', 'BP', 'GCS']);
    expect(savedPrompt({ spo2: 90, sbp: 95, gcsE: 2 })).toBe('Saved. Still need: Airway, RR, and GCS Verbal and Motor.');
    expect(savedPrompt({ airway: 'Airway patent', rr: 28, spo2: 90, gcsE: 2, gcsV: 2, gcsM: 4 })).toBe('Saved. Still need: BP.');
    expect(savedPrompt({ airway: 'x', rr: 28, spo2: 90, gcsE: 2, gcsV: 2, gcsM: 4 })).toBe('Saved. Still need: BP.');
    expect(savedPrompt({ airway: 'x', spo2: 90, sbp: 100, gcsE: 2, gcsV: 2 })).toBe('Saved. Still need: RR and GCS Motor.');
    expect(savedPrompt({ airway: 'x', rr: 20, spo2: 98, sbp: 120, gcsE: 4, gcsV: 5, gcsM: 6 })).toBe('Saved. ABCDE vitals complete.');
    expect(emtHint({ spo2: 90, sbp: 95 })).toBe("Didn't catch a vital — still need Airway, RR and GCS. Try saying Airway clear, RR 28, or GCS E1 V2 M4.");
    expect(emtHint({ airway: 'x', rr: 20, spo2: 98, sbp: 120, gcsE: 4, gcsV: 5, gcsM: 6 })).toBe(EMT_HINT);
  });
});

describe('brief counts ambulance photos', () => {
  it('separates caller live-link and EMT photos', () => {
    let s = reducer(createInitialState(), { type: 'START', caseId: 'GH-P', id: 'p0', at: 1 } as SharedAction);
    const add = (id: string, from: 'bystander' | 'emt') =>
      (s = reducer(s, { type: 'ADD_MESSAGE', message: { id, from, kind: 'photo', imageUrl: 'data:x' }, id: `a${id}`, at: 2 } as SharedAction));
    add('1', 'bystander');
    add('2', 'emt');
    add('3', 'emt');
    expect(buildBrief(s, 10).join(' ')).toContain('Media: 1 caller photo(s); 2 ambulance photo(s).');
  });
});

describe('feminine persona + clean Devanagari scripts', () => {
  const all = [...Object.values(STEPS), ...Object.values(LINES)];

  it('every spoken script line has complete Devanagari (no Latin letters)', () => {
    for (const l of all) {
      expect(l.dev, l.roman).toBeTruthy();
      expect(l.dev, l.roman).toMatch(/[\u0900-\u097F]/);
      expect(l.dev, l.roman).not.toMatch(/[A-Za-z]/);
    }
    expect(LINES.monitoring.dev).toBe('नज़र रखिए, हिलाइए मत, मैं आपके साथ हूँ।'); // never "ambulance coming" before a locked dispatch
    expect(LINES.callback.dev).toContain('मदद करूँगी');
  });

  it('never uses male self-references', () => {
    const male = /\b(?:samajh gaya|raha hoon|karunga|sakta|bataunga)\b/i;
    const maleDev = ['समझ गया', 'रहा हूँ', 'करूँगा', 'सकता', 'बताऊँगा'];
    for (const l of all) {
      expect(l.roman, l.roman).not.toMatch(male);
      for (const m of maleDev) expect(l.dev, l.dev).not.toContain(m);
    }
    expect(LINES.hearingOk.roman).toContain('sun rahi hoon');
  });

  it('every spoken Devanagari line passes the same persona/script backstop as AI replies', () => {
    for (const l of all) expect(violatesPersona(l.dev), l.dev).toBe(false);
    expect(LINES.hearingOk.dev).toContain('मैं आपको बिल्कुल साफ़ सुन रही हूँ');
  });

  it('detects more ways of saying "not breathing"', () => {
    for (const t of ['saans nahi aa rahi', 'सांस नहीं आ रही', 'saans ruk gayi', 'saans band ho gayi', 'साँस रुक गई', 'सांस बंद है', 'stopped breathing', 'श्वास नहीं'])
      expect(detectFlags(t), t).toContain('not_breathing');
    expect(isBreathingYes('saans ruk gayi')).toBe(false);
  });
});


describe('noisy speech-to-text spellings', () => {
  it('Hinglish ASR slips still map to the right intent', () => {
    expect(detectFlags('saans nhi chal rhi')).toContain('not_breathing');
    expect(detectFlags('khoon beh rha hai')).toContain('severe_bleeding');
    expect(isAmbulanceArrived('ambulance aa gyi')).toBe(true);
    expect(normalize('Saans NHI chal rhi!')).toBe('saans nahi chal rahi');
  });
});
