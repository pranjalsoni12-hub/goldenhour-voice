import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleChat, violatesPersona, violatesSafety } from '../../../api/chat';
import { BystanderEngine, CPR_LISTEN_GAP_MS, lastBotText } from '../../engine/bystanderEngine';
import { buildMemoryContext } from '../../memory/incidentMemory';
import { StoreCore } from '../../state/storeCore';
import { buildSteps, LINES, offScriptLine, STEPS } from '../firstAid';
import { detectFlags, offScriptIntent } from '../keywords';

const OFF_LINES = [
  LINES.offWater,
  LINES.offVomitSide,
  LINES.offVomitSpine,
  LINES.offVomitCpr,
  LINES.offCrowd,
  LINES.offFear,
  LINES.offMove,
  LINES.ackStep,
  LINES.ackStepAlt,
];

describe('off-script scene questions: intent', () => {
  it('understands the common realities in Hindi, Hinglish and Bundeli', () => {
    expect(offScriptIntent('लोग पानी पिला रहे हैं क्या दूँ?')).toBe('water');
    expect(offScriptIntent('koi chai pila raha hai')).toBe('water');
    expect(offScriptIntent('दर्द की गोली दे दूँ?')).toBe('water');
    expect(offScriptIntent('उल्टी हो रही है')).toBe('vomit');
    expect(offScriptIntent('bahut bheed hai yahan')).toBe('crowd');
    expect(offScriptIntent('भीड़ बहुत है')).toBe('crowd');
    expect(offScriptIntent('मुझे डर लग रहा है')).toBe('fear');
    expect(offScriptIntent('हमें डर लग रओ है')).toBe('fear');
    expect(offScriptIntent('क्या इसे उठा के गाड़ी में डालें?')).toBe('move');
    expect(offScriptIntent('hospital le jaayein kya auto mein')).toBe('move');
  });

  it('does not fire on ordinary first-aid speech', () => {
    expect(offScriptIntent('वो उठ नहीं रहा')).toBeNull();
    expect(offScriptIntent('साँस नहीं चल रही')).toBeNull();
    expect(offScriptIntent('kar diya, ab aage bataiye')).toBeNull();
    expect(offScriptIntent('खून बह रहा है')).toBeNull();
  });

  it('vomiting advice respects the spine flag (log-roll) and CPR', () => {
    expect(offScriptLine('vomit', { flags: [], phase: 'steps' })).toBe(LINES.offVomitSide);
    expect(offScriptLine('vomit', { flags: ['suspected_spine'], phase: 'steps' })).toBe(LINES.offVomitSpine);
    expect(offScriptLine('vomit', { flags: ['unconscious'], phase: 'monitoring' })).toBe(LINES.offVomitSpine);
    expect(offScriptLine('vomit', { flags: ['not_breathing'], phase: 'cpr' })).toBe(LINES.offVomitCpr);
  });

  it('every answer (Hindi + Bundeli) passes the safety and persona guards', () => {
    for (const l of OFF_LINES) {
      for (const text of [l.dev, l.bun!]) {
        expect(violatesSafety(text), text).toBe(false);
        expect(violatesPersona(text), text).toBe(false);
      }
      expect(violatesSafety(l.roman), l.roman).toBe(false);
    }
  });
});

describe('off-script scene questions: zero-key engine flow', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup() {
    const store = new StoreCore(() => undefined);
    store.setLocal({ online: true, simulateOffline: false });
    const bystander = new BystanderEngine(store, { noiseGuard: null });
    return { store, bystander };
  }
  const bot = (store: StoreCore) => store.getState().messages.filter((m) => m.from === 'bot').map((m) => m.text);

  it('answers water mid-steps, then reads the current step again (never a dead end)', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('biker behosh hai', 0.9);
    const step = store.getState().steps[store.getState().stepIndex];
    bystander.handleUtterance('लोग पानी पिला रहे हैं क्या दूँ?', 0.9);
    const texts = bot(store);
    expect(texts[texts.length - 2]).toBe(LINES.offWater.roman);
    expect(lastBotText(store.getState().messages)).toBe(step.roman);
    expect(store.getState().stepIndex).toBe(0); // no step skipped
    bystander.stopAll();
  });

  it('vomiting with a spine risk gives the log-roll line; lifting into a car is refused', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('gardan mein chot hai, behosh hai', 0.9);
    bystander.handleUtterance('उल्टी हो रही है', 0.9);
    expect(bot(store)).toContain(LINES.offVomitSpine.roman);
    bystander.handleUtterance('क्या इसे उठा के गाड़ी में डालें?', 0.9);
    expect(bot(store)).toContain(LINES.offMove.roman);
    bystander.stopAll();
  });

  it('at intake: answers the crowd, then still asks about the patient', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('भीड़ बहुत है', 0.9);
    const texts = bot(store);
    expect(texts).toContain(LINES.offCrowd.roman);
    expect(lastBotText(store.getState().messages)).toBe(LINES.askBleeding.roman);
    bystander.stopAll();
  });

  it('during CPR: answered between counts, CPR keeps running; stale asides are cleared', () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('saans nahi chal rahi', 0.9);
    expect(store.getState().phase).toBe('cpr');
    bystander.handleUtterance('मुझे डर लग रहा है', 0.9);
    expect(lastBotText(store.getState().messages)).toBe(LINES.offFear.roman);
    expect(store.getState().phase).toBe('cpr');
    const aside = () => (bystander as unknown as { cprAside: unknown }).cprAside;
    expect(aside()).toBe(LINES.offFear);

    // Screen switch, handoff and reset all drop a queued aside.
    store.setLocal({ view: 'emt' });
    expect(aside()).toBeNull();
    store.setLocal({ view: 'bystander' });
    bystander.handleUtterance('भीड़ बहुत है', 0.9);
    expect(aside()).toBe(LINES.offCrowd);
    store.dispatch({ type: 'HANDOFF', by: 'bystander' });
    expect(aside()).toBeNull();
    bystander.stopAll();
  });

  it('a queued aside is spoken after the current count and then cleared', async () => {
    const { store, bystander } = setup();
    await bystander.start({ demo: true });
    bystander.handleUtterance('saans nahi chal rahi', 0.9);
    bystander.handleUtterance('भीड़ बहुत है', 0.9);
    await vi.advanceTimersByTimeAsync(2_000);
    expect((bystander as unknown as { cprAside: unknown }).cprAside).toBeNull();
    expect(store.getState().phase).toBe('cpr');
    store.dispatch({ type: 'RESET' });
  });

  it('scalp bleeding and a broken helmet count as a head injury; ear bleeding is still not "press here"', () => {
    const flags = detectFlags('बाइक वाला बेहोश है, सिर से बहुत खून बह रहा है, हेलमेट टूट गया');
    expect(flags).toEqual(expect.arrayContaining(['unconscious', 'severe_bleeding', 'suspected_head_injury', 'helmet_on']));
    expect(detectFlags('sir se khoon beh raha hai')).toEqual(expect.arrayContaining(['severe_bleeding', 'suspected_head_injury']));
    expect(detectFlags('kaan se khoon nikal raha')).toEqual(['suspected_head_injury']);
    expect(buildSteps(flags).map((s) => s.id)).toEqual(['safety', 'helmet', 'head', 'spine', 'bleeding', 'water', 'breathing_check']);
  });

  it('CPR before the bleeding step: a second helper presses the wound, bleeding guide once, CPR never paused', async () => {
    const { store, bystander } = setup();
    void bystander.start({ demo: true });
    bystander.handleUtterance('बाइक वाला बेहोश है, सिर से बहुत खून बह रहा है, हेलमेट टूट गया', 0.9);
    bystander.handleUtterance('साँस नहीं चल रही', 0.9);
    const guides = () => store.getState().messages.filter((m) => m.kind === 'guide').map((m) => m.guide);
    expect(store.getState().phase).toBe('cpr');
    expect(guides()).toEqual(['cpr', 'bleeding']);
    expect(bot(store)).toContain(LINES.cprBleedHelper.roman);
    expect((bystander as unknown as { cprAside: unknown }).cprAside).toBe(LINES.cprBleedHelper);

    // Reported again mid-CPR, or tapped: no second guide, no second line.
    bystander.handleUtterance('खून बह रहा है', 0.9);
    bystander.chip('bleeding');
    expect(guides()).toEqual(['cpr', 'bleeding']);
    expect(bot(store).filter((t) => t === LINES.cprBleedHelper.roman)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(store.getState().phase).toBe('cpr');
    store.dispatch({ type: 'RESET' });
  });

  it('bleeding first reported during CPR gets the helper line; bleeding step already given -> nothing extra', () => {
    const a = setup();
    void a.bystander.start({ demo: true });
    a.bystander.handleUtterance('saans nahi chal rahi', 0.9);
    a.bystander.handleUtterance('पैर से खून बह रहा है', 0.9);
    expect(a.store.getState().messages.filter((m) => m.kind === 'guide').map((m) => m.guide)).toEqual(['cpr', 'bleeding']);
    expect(lastBotText(a.store.getState().messages)).toBe(LINES.cprBleedHelper.roman);
    a.bystander.stopAll();

    const b = setup();
    void b.bystander.start({ demo: true });
    b.bystander.handleUtterance('khoon beh raha hai', 0.9);
    for (let i = 0; i < 4 && !b.store.getState().messages.some((m) => m.guide === 'bleeding'); i++) b.bystander.handleUtterance('ho gaya', 0.9);
    b.bystander.chip('not_breathing');
    expect(b.store.getState().messages.filter((m) => m.kind === 'guide').map((m) => m.guide)).toEqual(['bleeding', 'cpr']);
    expect(bot(b.store)).not.toContain(LINES.cprBleedHelper.roman);
    b.bystander.stopAll();
  });

  it('two quick questions during CPR: both answered in order, one per gap, never overwritten', async () => {
    const { store, bystander } = setup();
    await bystander.start({ demo: true });
    bystander.handleUtterance('saans nahi chal rahi', 0.9);
    bystander.handleUtterance('लोग पानी पिला रहे हैं क्या दूँ?', 0.9);
    bystander.handleUtterance('भीड़ बहुत है', 0.9);
    bystander.handleUtterance('भीड़ बहुत है', 0.9); // said twice: queued once
    const queue = () => (bystander as unknown as { cprAsides: unknown[] }).cprAsides;
    expect(queue()).toEqual([LINES.offWater, LINES.offCrowd]);
    await vi.advanceTimersByTimeAsync(CPR_LISTEN_GAP_MS + 300); // first gap: water answered
    expect(queue()).toEqual([LINES.offCrowd]);
    await vi.advanceTimersByTimeAsync(CPR_LISTEN_GAP_MS + 300); // next gap: crowd answered
    expect(queue()).toEqual([]);
    expect(store.getState().phase).toBe('cpr');
    store.dispatch({ type: 'RESET' });
  });

  it('bleeding helper + three questions in one gap: nothing dropped, spoken oldest first', async () => {
    const { store, bystander } = setup();
    await bystander.start({ demo: true });
    bystander.handleUtterance('बाइक वाला बेहोश है, सिर से बहुत खून बह रहा है, हेलमेट टूट गया', 0.9);
    bystander.handleUtterance('साँस नहीं चल रही', 0.9);
    for (const q of ['लोग पानी पिला रहे हैं क्या दूँ?', 'उल्टी हो रही है', 'क्या इसे उठा के गाड़ी में डालें?']) bystander.handleUtterance(q, 0.9);
    const queue = () => (bystander as unknown as { cprAsides: unknown[] }).cprAsides;
    expect(queue()).toEqual([LINES.cprBleedHelper, LINES.offWater, LINES.offVomitCpr, LINES.offMove]);
    await vi.advanceTimersByTimeAsync(4 * CPR_LISTEN_GAP_MS + 1_000); // one aside per gap
    expect(queue()).toEqual([]);
    expect(store.getState().phase).toBe('cpr');
    store.dispatch({ type: 'RESET' });
  });

  it('the helper line passes the safety and persona guards in Hindi and Bundeli', () => {
    for (const text of [LINES.cprBleedHelper.dev, LINES.cprBleedHelper.bun!]) {
      expect(violatesSafety(text), text).toBe(false);
      expect(violatesPersona(text), text).toBe(false);
    }
  });

  it('the steps baseline is unchanged', () => {
    expect(STEPS.water.dev).toContain('पानी');
  });
});

describe('context-rich /api/chat for every role', () => {
  it('memory context carries the speaker role, destination gaps and the recommended diversion', () => {
    const store = new StoreCore(() => undefined);
    store.dispatch({ type: 'START', caseId: 'GH-1' });
    store.dispatch({ type: 'ADD_FLAGS', flags: ['suspected_head_injury', 'unconscious'] });
    const ctx = JSON.parse(buildMemoryContext(store.getState(), { role: 'er' }));
    expect(ctx.request).toEqual({ role: 'er', dialect: 'hi' });
    expect(ctx.clinicalFactSheet.destination.missingSpecialties).toContain('Neurosurgery');
    expect(ctx.clinicalFactSheet.recommendedDiversion?.name).toBeTruthy();
    expect(ctx.clinicalFactSheet.abcde.D).toContain('Unresponsive');
    expect(JSON.stringify(ctx).length).toBeLessThanOrEqual(3500);
  });

  it('EMT / ER persona: English is fine, male Hindi self-reference is not; bystander stays Devanagari-only', () => {
    expect(violatesPersona('Got it - SpO2 80 and dropping. Alerting the ER now.', 'emt')).toBe(false);
    expect(violatesPersona('Divert to Electronic City, 12 minutes away.', 'er')).toBe(false);
    expect(violatesPersona('मैं देख रहा हूँ', 'er')).toBe(true);
    expect(violatesPersona('Got it', 'bystander')).toBe(true);
  });

  it('EMT / ER replies may carry cleaned vitals + ABCDE notes; bystander replies never do', async () => {
    const out = JSON.stringify({ reply: 'Updated SpO2 to 80.', vitals: { spo2: 80, hr: '130', bogus: 5, rr: 2.5 }, abcde: { B: 'laboured', Z: 'x' } });
    const f = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: out } }] }), { status: 200 }));
    const emt = await handleChat({ utterance: 'spo2 80', role: 'emt', memoryContext: '{}' }, { GROQ_API_KEY: 'g' }, f);
    expect(emt.body).toMatchObject({ reply: 'Updated SpO2 to 80.', vitals: { spo2: 80, hr: 130 }, abcde: { B: 'laboured' } });
    expect(emt.body.vitals).not.toHaveProperty('rr');
    const er = await handleChat({ utterance: 'why divert?', role: 'er', memoryContext: '{}' }, { GROQ_API_KEY: 'g' }, f);
    expect(er.status).toBe(200);

    const hi = JSON.stringify({ reply: 'घबराइए मत, मैं आपके साथ हूँ।', vitals: { spo2: 80 } });
    const g = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: hi } }] }), { status: 200 }));
    const by = await handleChat({ utterance: 'डर लग रहा है', role: 'bystander', memoryContext: '{}' }, { GROQ_API_KEY: 'g' }, g);
    expect(by.body.reply).toBe('घबराइए मत, मैं आपके साथ हूँ।');
    expect(by.body).not.toHaveProperty('vitals');
  });

  it('every reply still goes through violatesSafety, for every role', async () => {
    const unsafe = JSON.stringify({ reply: 'Give him a painkiller tablet now.' });
    const f = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: unsafe } }] }), { status: 200 }));
    expect((await handleChat({ utterance: 'pain?', role: 'emt', memoryContext: '{}' }, { GROQ_API_KEY: 'g' }, f)).status).toBe(503);
  });
});
