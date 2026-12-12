import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ENGLISH_ON, LINES } from '../../logic/firstAid';
import { isArrivalConfirm, isBreathingYes, isCprFatigue, isMouthToMouth, isStopCpr } from '../../logic/keywords';
import { StoreCore } from '../../state/storeCore';
import { BystanderEngine } from '../bystanderEngine';

/**
 * Pass I - Bystander safety, from the 4:00 PM recording:
 *  2:43 "क्या मैं mouth to mouth breathing दे दूँ?" (the bare word "breathing" read as "breathing
 *  is back" - it ENDS CPR); 3:19 "बंद कर दीजिए CPR" ignored; 14:19 the whole CPR intro restarted
 *  (a 4-loop "intro" nudge + fatigue); 4:16-4:35 "हाँ पहुँच गई है" unanswered; 13:14 "आपको मेरी
 *  लोकेशन चाहिए?" got "जी, बस यही करते रहिए"; 17:28-18:19 cloth pressure advice wrong both ways;
 *  17:03 "talk to me in English" stayed in Hindi; 14:54 "हाँ मेरे पास WhatsApp है" ignored.
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function setup() {
  const store = new StoreCore(() => undefined);
  const b = new BystanderEngine(store);
  void b.start({ demo: true });
  await vi.advanceTimersByTimeAsync(2000);
  const bots = () => store.getState().messages.filter((m) => m.from === 'bot').map((m) => m.subtitle ?? m.text ?? '');
  const say = async (t: string) => {
    b.handleUtterance(t, 0.9);
    await vi.advanceTimersByTimeAsync(50);
  };
  return { store, b, bots, say, last: () => bots()[bots().length - 1] };
}

describe('phrases', () => {
  it('only a REPORT ends CPR: never the bare word "breathing", a question, or rescue breaths', () => {
    for (const t of ['breathing', 'is he breathing?', 'क्या मैं mouth to mouth breathing दे दूँ?', 'क्या साँस आ रही है']) expect(isBreathingYes(t), t).toBe(false);
    for (const t of ['he is breathing now', 'साँस आ गई', 'सांस आने लगी', 'breathing is back']) expect(isBreathingYes(t), t).toBe(true);
    for (const t of ['माउथ टू माउथ दूँ?', 'मुँह से साँस दूँ', 'rescue breaths?', 'muh se saans du']) expect(isMouthToMouth(t), t).toBe(true);
    for (const t of ['नहीं आ रही है साँस, बंद कर दीजिए CPR', 'CPR रोक दीजिए', 'रोक दो', 'stop CPR']) expect(isStopCpr(t), t).toBe(true);
    for (const t of ['थक गया', 'नहीं आ रही है साँस, मैंने try कर लिया']) expect(isCprFatigue(t), t).toBe(true);
    for (const t of ['हाँ पहुँच गई है', 'पहुंच गई', 'आ गई है', 'yes it has arrived']) expect(isArrivalConfirm(t), t).toBe(true);
    for (const t of ['अभी नहीं आई', 'नहीं पहुँची', 'क्या पहुँच गई?']) expect(isArrivalConfirm(t), t).toBe(false);
  });
});

describe('CPR control', () => {
  it('mouth-to-mouth during CPR: answered in full between counts - CPR never stops', async () => {
    const { store, b, say } = await setup();
    b.chip('not_breathing');
    await say('क्या मैं mouth to mouth breathing दे दूँ?');
    expect(store.getState().phase).toBe('cpr');
    expect(b.cprAside).toBe(LINES.mouthToMouth);
    b.stopAll();
  });

  it('"बंद कर दीजिए CPR": count paused + what to do next; "फिर से शुरू" resumes with a short line', async () => {
    const { store, b, say, last } = await setup();
    b.chip('not_breathing');
    await say('नहीं आ रही है साँस, बंद कर दीजिए CPR');
    expect(store.getState().phase).toBe('cpr');
    expect(store.getState().cprPausedAt).not.toBeNull();
    expect(last()).toMatch(/^Okay, I have stopped the count\. If someone is nearby, swap over, or restart when you can — the ambulance is \d+ minutes away\.$/);
    await say('फिर से शुरू करो');
    expect(store.getState().cprPausedAt).toBeNull();
    expect(last()).toBe(LINES.cprResume.en);
    b.stopAll();
  });

  it('fatigue / "still not breathing" during CPR: one encouraging aside, never the CPR intro again', async () => {
    const { b, say, bots } = await setup();
    b.chip('not_breathing');
    const intros = () => bots().filter((t) => t === LINES.cprIntro.en).length;
    const before = intros();
    await say('नहीं आ रही है साँस, मैंने try कर लिया, नहीं आ रही है।');
    expect(b.cprAside?.en).toMatch(/^I understand — get someone nearby to help, the ambulance is \d+ minutes away, keep pushing\.$/);
    expect(intros()).toBe(before);
    b.stopAll();
  });
});

describe('call questions', () => {
  it('"हाँ पहुँच गई है" after "has it reached you?" completes the handoff', async () => {
    const { store, b, say } = await setup();
    (b as unknown as { liveCall: boolean }).liveCall = true;
    await say('एम्बुलेंस आ गई');
    expect(store.getState().handoffAt).toBeNull(); // the unit is minutes away: asked first
    await say('हाँ पहुँच गई है');
    expect(store.getState().handoffAt).not.toBeNull();
    b.stopAll();
  });

  it('"आपको मेरी लोकेशन चाहिए?" is answered from what we have: pin, landmark, or ask once', async () => {
    const { store, say, last } = await setup();
    // Approximate corridor only: ask for a landmark.
    await say('आपको मेरी location चाहिए या नहीं चाहिए?');
    expect(last()).toBe('Yes — which place or landmark are you near?');
    store.dispatch({ type: 'SET_SPOKEN_LOCATION', location: { text: 'Silk Board', quote: 'सिल्क बोर्ड के पास' } });
    await say('location chahiye kya?');
    expect(last()).toBe('Yes, the place you gave — Silk Board — is with the ambulance crew.');
    store.dispatch({ type: 'SET_GPS', messageId: 'g2', gps: { lat: 12.9, lng: 77.6, accuracy: 10, source: 'device' } });
    await say('आपको मेरी लोकेशन चाहिए?');
    expect(last()).toBe('Yes, we have your location — the ambulance is heading there.');
  });

  it('cloth pressure: ear / nose / split head get a gentle cloth only; a leg wound gets firm pressure', async () => {
    const a = await setup();
    await a.say('कान से खून आ रहा है');
    await a.say('क्या मैं कपड़ा दबा के रखूँ?');
    expect(a.last()).toBe(LINES.headBleedRule.en);
    a.b.stopAll();
    const c = await setup();
    await c.say('पैर से बहुत खून बह रहा है, क्या मैं कपड़ा दबा के रखूँ?');
    expect(c.bots()).toContain(LINES.limbBleedRule.en);
    c.b.stopAll();
  });

  it('English on request (confirmed in English), Hindi back on request; a new call starts in Hindi', async () => {
    const { store, b, say, bots } = await setup();
    await say('Can you please talk to me in English?');
    expect(store.getState().bystanderLang).toBe('en');
    expect(bots()).toContain(ENGLISH_ON.en);
    await say('हिंदी में बोलिए');
    expect(store.getState().bystanderLang).toBe('hi');
    expect(bots()).toContain(LINES.hindiBack.en);
    await say('talk to me in English');
    store.dispatch({ type: 'RESET' });
    expect(store.getState().bystanderLang).toBe('hi');
    b.stopAll();
  });

  it('"हाँ मेरे पास WhatsApp है" counts whenever the question is still open', async () => {
    const { store, say } = await setup();
    await say('क्या खून बह रहा है पता नहीं'); // something else first: the question is no longer "next"
    expect(store.getState().whatsappAvailable).toBeNull();
    await say('हाँ मेरे पास WhatsApp है');
    expect(store.getState().whatsappAvailable).toBe(true);
  });
});
