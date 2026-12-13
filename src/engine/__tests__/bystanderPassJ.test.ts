import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claimsDispatch, bystanderReplyOk } from '../../ai/guards';
import { cleanBystanderReply } from '../../ai/safety';
import { extractCallerName } from '../../logic/callerName';
import { LINES, STEPS } from '../../logic/firstAid';
import { isBasicPhone, isLocationQuestion, isWhereIsAmbulance } from '../../logic/keywords';
import { StoreCore } from '../../state/storeCore';
import { BystanderEngine } from '../bystanderEngine';

/**
 * Pass J - the 8:16 PM live recording: the call starts with the caller's NAME and the PLACE, the
 * 108 unit is dispatched only once the place is locked (never "7 minutes" blind), the SMS live
 * link replaces the WhatsApp question, CPR is never paused for a patient who is not breathing,
 * and a question is answered - never the same ear warning again.
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function call(opts: { link?: boolean } = {}) {
  const store = new StoreCore(() => undefined);
  const b = new BystanderEngine(store);
  void b.start({ demo: true });
  await vi.advanceTimersByTimeAsync(2000);
  if (opts.link) store.dispatch({ type: 'SET_SMARTPHONE', available: true });
  const botsEn = () => store.getState().messages.filter((m) => m.from === 'bot').map((m) => m.subtitle ?? m.text ?? '');
  const say = async (t: string, ms = 50) => {
    const n = botsEn().length;
    b.handleUtterance(t, 0.9);
    await vi.advanceTimersByTimeAsync(ms);
    return botsEn().slice(n);
  };
  return { store, b, botsEn, say };
}

describe('caller name first (for the records), never blocking care', () => {
  it.each([
    ['मेरा नाम राहुल है', 'राहुल'],
    ['मैं अमित बोल रहा हूँ', 'अमित'],
    ['my name is Priya', 'Priya'],
    ["I'm Priya Sharma", 'Priya Sharma'],
    ['Main Rahul bol raha hoon, Silk Board ke paas', 'Rahul'],
    ['My name is Rahul, Silk Board ke paas accident hua hai', 'Rahul'],
    ['मेरा नाम राहुल शर्मा है', 'राहुल शर्मा'],
  ])('%s -> %s', (said, name) => {
    expect(extractCallerName(said)).toEqual({ kind: 'name', name });
  });

  it('a bare name only while the question is open; "I\'m scared / near Silk Board" is never a name; declining is anonymous', () => {
    expect(extractCallerName('Rahul', true)).toEqual({ kind: 'name', name: 'Rahul' });
    expect(extractCallerName('Rahul', false)).toBeNull();
    for (const t of ["I'm scared", 'I am near Silk Board', 'मैं यहाँ हूँ', 'साँस नहीं आ रही', 'सिल्क बोर्ड के पास']) expect(extractCallerName(t, true), t).toBeNull();
    for (const t of ['नाम नहीं बताना', 'I don’t want to give my name', "I don't want to give my name"]) expect(extractCallerName(t), t).toEqual({ kind: 'anonymous' });
  });

  it('name only on turn 1: "धन्यवाद प्रांजल जी" + the place + the SMS link; nothing locked or dispatched', async () => {
    const { store, say } = await call();
    const said = await say('मेरा नाम प्रांजल है');
    expect(store.getState().callerName).toMatchObject({ name: 'प्रांजल', anonymous: false });
    expect(said[0]).toBe('Thank you, प्रांजल. Now tell me, near which place or landmark did the accident happen?');
    expect(said).toContain(LINES.smsLink.en);
    expect(store.getState().locationLockedAt).toBeNull();
    expect(store.getState().ambulance).toBeNull();
  });

  it('declined: Anonymous (Good Samaritan), the place asked, never asked for the name again', async () => {
    const { store, say, botsEn } = await call();
    await say('नाम नहीं बताना');
    expect(store.getState().callerName).toMatchObject({ name: null, anonymous: true });
    await say('सिल्क बोर्ड के पास');
    expect(botsEn().filter((t) => /what is your name/i.test(t))).toHaveLength(1); // only the opening line
  });

  it('"साँस नहीं आ रही" on turn 1 starts CPR at once - the name never stalls it', async () => {
    const { store, say } = await call();
    await say('मेरा नाम राहुल है, साँस नहीं आ रही');
    expect(store.getState().phase).toBe('cpr');
    expect(store.getState().callerName?.name).toBe('राहुल');
  });
});

describe('never dispatch blind', () => {
  it('the opening line asks name and place; no dispatch line before the place is locked', async () => {
    const { store, botsEn } = await call();
    expect(botsEn()[0]).toBe(LINES.greeting.en);
    expect(LINES.greeting.dev).toBe('आप 108 इमरजेंसी से जुड़े हैं, गुड समैरिटन कानून के तहत आप पूरी तरह सुरक्षित हैं। रिकॉर्ड के लिए सबसे पहले आपका नाम क्या है, और एक्सीडेंट किस जगह या लैंडमार्क के पास हुआ है?');
    expect(botsEn().some((t) => /on its way|has left|minutes away/.test(t))).toBe(false);
    expect(store.getState().ambulance).toBeNull();
  });

  it('name + place in one breath: thanks, the lock + dispatch line with the live ETA, the link, then the Red Cross check', async () => {
    const { store, say } = await call();
    const said = await say('मैं अमित बोल रहा हूँ, सिल्क बोर्ड के पास');
    expect(said[0]).toBe('Thank you, अमित.');
    expect(said[1]).toMatch(/^Location Silk Board is locked — the 108 ambulance has left and will reach you in about \d+ minutes\./);
    expect(said).toContain(LINES.smsLink.en);
    expect(said[said.length - 1]).toBe(LINES.askResponse.en);
    expect(LINES.askResponse.dev).toContain('बोल रहा है या हिल रहा है');
    expect(store.getState().ambulance?.dispatchedAt).toBe(store.getState().locationLockedAt);
  });

  it('"लेकिन कहाँ आ रही है?" while unlocked gets the truth; ETA lines never claim a dispatch', async () => {
    const { say } = await call();
    expect(isWhereIsAmbulance('लेकिन कहाँ आ रही है?')).toBe(true);
    expect(isLocationQuestion('आपको मेरी क्या location मालूम है?')).toBe(true);
    const said = await say('लेकिन कहाँ आ रही है?');
    expect(said).toEqual([LINES.locationUnknownTruth.en]);
    expect(LINES.locationUnknownTruth.dev).toBe('अभी आपकी लोकेशन नहीं मिली है — कृपया जगह या लैंडमार्क बताइए या लिंक से लोकेशन भेजिए, तभी एम्बुलेंस भेज पाऊँगी।');
  });

  it('still no place after 30 s: asked again (non-blocking), at most twice', async () => {
    const { say, botsEn } = await call();
    await say('जल्दी आइए');
    await vi.advanceTimersByTimeAsync(130_000);
    expect(botsEn().filter((t) => t === LINES.askLandmarkAgain.en)).toHaveLength(2);
  });

  it('the live link "Share Location" locks it (pin); Force No GPS never fakes one', async () => {
    const a = await call();
    expect(await a.b.shareLocation()).toBe('locked');
    expect(a.store.getState()).toMatchObject({ locationLockSource: 'link_pin', smartphone: true });
    expect(a.store.getState().ambulance).not.toBeNull();
    const c = new StoreCore(() => undefined);
    c.dispatch({ type: 'SET_DEMO_FALLBACKS', fallbacks: { sarvamDown: false, aiDown: false, noGps: true, basicPhone: false } });
    const nb = new BystanderEngine(c);
    void nb.start({ demo: true });
    expect(await nb.shareLocation()).toBe('unavailable');
    expect(c.getState().locationLockedAt).toBeNull();
  });
});

describe('missing-item nudges (once each, first aid goes on)', () => {
  it('photo without a location: "फोटो मिल गई है, लेकिन लोकेशन नहीं आई…" once', async () => {
    const { b, botsEn } = await call({ link: true });
    await b.handlePhoto(null);
    await b.handlePhoto(null);
    await vi.advanceTimersByTimeAsync(100);
    expect(botsEn().filter((t) => t === LINES.nudgeLocationAfterPhoto.en)).toHaveLength(1);
  });

  it('a link pin with no photo / video after 20 s: "…एक फोटो या छोटा वीडियो भी…" once; a video is synced with its poster', async () => {
    const { b, store, botsEn } = await call({ link: true });
    await b.shareLocation();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(botsEn().filter((t) => t === LINES.nudgeMedia.en)).toHaveLength(1);
    await b.handleVideo(null);
    const v = store.getState().messages.find((m) => m.kind === 'video');
    expect(v).toMatchObject({ from: 'bystander', durationSec: 8, demo: true });
    expect(v?.posterUrl).toMatch(/^data:image\//);
  });
});

describe('CPR safety', () => {
  it('an explicit stop ALWAYS pauses, even "साँस नहीं आ रही, CPR बंद करिए"; a stop in the first 2 s is ignored; "शुरू" resumes', async () => {
    const { store, b, say } = await call();
    b.chip('not_breathing');
    await say('नहीं आ रही है साँस, CPR बंद करिए।'); // her own count echoing at the start
    expect(store.getState().cprPausedAt).toBeNull();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await say('नहीं आ रही है साँस, CPR बंद करिए।')).toContain(LINES.cprPausedNoBreath.en);
    expect(store.getState().cprPausedAt).not.toBeNull();
    expect(b.cprAside).not.toBe(LINES.cprMustContinue);
    await say('शुरू');
    expect(store.getState().cprPausedAt).toBeNull();
    expect(store.getState().phase).toBe('cpr');
  });

  it('"बंद कर दो, नहीं आ रही सांस" pauses; "mouth to mouth breathing दूँ?" never does', async () => {
    const { store, b, say } = await call();
    b.chip('not_breathing');
    await vi.advanceTimersByTimeAsync(3000);
    await say('mouth to mouth breathing दूँ?');
    expect(store.getState().cprPausedAt).toBeNull();
    await say('बंद कर दो, नहीं आ रही सांस');
    expect(store.getState().cprPausedAt).not.toBeNull();
  });

  it('paused with no breathing reported: a restart prompt after 20 s, then every 30 s', async () => {
    const { b, say, botsEn } = await call();
    b.chip('not_breathing');
    await vi.advanceTimersByTimeAsync(3000);
    await say('CPR बंद कर दीजिए');
    await vi.advanceTimersByTimeAsync(19_000);
    expect(botsEn().filter((t) => t === LINES.cprPausedReminder.en)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(botsEn().filter((t) => t === LINES.cprPausedReminder.en)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(botsEn().filter((t) => t === LINES.cprPausedReminder.en)).toHaveLength(2);
  });

  it('no SMS link line during compressions (both hands on the chest)', async () => {
    const { b, say, botsEn } = await call();
    await say('साँस नहीं आ रही');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(botsEn()).not.toContain(LINES.smsLink.en);
    b.reportBreathingReturned();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(botsEn()).toContain(LINES.smsLink.en);
  });

  it('keypad "1" (DTMF) starts CPR on a basic phone', async () => {
    const { store, b } = await call();
    b.setSmartphone(false);
    b.dtmf('5');
    expect(store.getState().phase).toBe('intake');
    b.dtmf('1');
    expect(store.getState().phase).toBe('cpr');
  });
});

describe('basic phone, End and Reconnect', () => {
  it('"कीपैड फ़ोन है / स्मार्टफोन नहीं है / लिंक नहीं खुल रहा" are a basic phone', () => {
    for (const t of ['मेरे पास कीपैड फ़ोन है', 'स्मार्टफोन नहीं है', 'लिंक नहीं खुल रहा', 'link nahi khul raha']) expect(isBasicPhone(t), t).toBe(true);
    for (const t of ['स्मार्टफोन है', 'फ़ोन चार्ज है']) expect(isBasicPhone(t), t).toBe(false);
  });

  it('End stops her voice and mic, the case stays live ("Call ended"); Reconnect brings the call back', async () => {
    const { store, b, say } = await call();
    await say('सिल्क बोर्ड के पास');
    b.endCall();
    expect(store.getState().callEndedAt).not.toBeNull();
    expect(store.getState().ambulance).not.toBeNull(); // EMT / ER / Hub keep the live case
    const n = store.getState().messages.length;
    b.handleUtterance('हेलो?', 0.9);
    expect(store.getState().messages).toHaveLength(n); // nothing heard after End
    b.reconnectCall();
    expect(store.getState().callEndedAt).toBeNull();
    expect(store.getState().messages[store.getState().messages.length - 1]?.subtitle).toBe(LINES.reconnected.en);
  });
});

describe('Red Cross wording, honest AI replies', () => {
  it('bleeding: limb firm and continuous; ear / nose / skull: no packing, gentle cloth', () => {
    expect(STEPS.bleeding.dev).toBe('साफ़ कपड़े से घाव पर ज़ोर से और लगातार दबाए रखें — कपड़ा भीग जाए तो ऊपर दूसरा कपड़ा रख दें, हटाएँ नहीं।');
    expect(STEPS.head.dev).toBe('कान या नाक के अंदर कपड़ा मत ठूँसिए, खून को बाहर निकलने दीजिए; और फटे हुए सिर पर ज़ोर से मत दबाइए, बस हल्के से साफ़ कपड़ा रखिए। हाथ-पैर के घाव पर ही ज़ोर से दबाते हैं।');
    expect(STEPS.spine.dev).toContain('आग, पेट्रोल लीक या आती गाड़ियों');
  });

  it('the laughing verb never reaches the voice, and is nowhere in the repo (src, api, README)', () => {
    expect(cleanBystanderReply('क्या मरीज़ बोल रहा है या \u0939\u0901\u0938 रहा है?')).toBe('क्या मरीज़ बोल रहा है या हिल रहा है?');
    expect(cleanBystanderReply('वो \u0939\u0902\u0938 रही है')).toBe('वो हिल रही है');
    const LAUGH = /\u0939[\u0901\u0902]\u0938/;
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx|md|mjs|json)$/.test(f) && LAUGH.test(readFileSync(p, 'utf8'))) hits.push(p);
      }
    };
    for (const d of ['src', 'api', 'scripts']) walk(d);
    if (LAUGH.test(readFileSync('README.md', 'utf8'))) hits.push('README.md');
    expect(hits).toEqual([]);
  });

  it('no dispatch claim while unlocked; no repeat of the last two replies; "location" is written for the Hindi voice', () => {
    const unlocked = { locationLocked: false, last2AssistantReplies: ['जी, मैं आपके साथ हूँ।'] };
    expect(claimsDispatch('एम्बुलेंस 7 मिनट में पहुँच रही है।')).toBe(true);
    expect(claimsDispatch('जगह बताइए, तभी एम्बुलेंस भेज पाऊँगी।')).toBe(false);
    expect(bystanderReplyOk('एम्बुलेंस निकल चुकी है, आप साथ रहिए।', { utterance: 'कहाँ है?', ctx: unlocked }).ok).toBe(false);
    expect(bystanderReplyOk('जी, मैं आपके साथ हूँ।', { utterance: 'हेलो', ctx: unlocked }).ok).toBe(false);
    expect(bystanderReplyOk(cleanBystanderReply('अभी आपकी location नहीं मिली है, जगह बताइए।'), { utterance: 'मेरी location मिली?', ctx: unlocked }).ok).toBe(true);
  });
});
