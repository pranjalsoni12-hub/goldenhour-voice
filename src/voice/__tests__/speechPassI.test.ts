import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sttDropReason } from '../../ai/sttFilter';
import { EmtEngine } from '../../engine/emtEngine';
import { ErEngine } from '../../engine/erEngine';
import { BystanderEngine } from '../../engine/bystanderEngine';
import { isBareHearingCheck } from '../../logic/keywords';
import { StoreCore } from '../../state/storeCore';
import { echoesLine, stripEchoPrefix } from '../echoGuard';

/**
 * Pass I - speech robustness, from the 4:00 PM recording:
 *  4:16-4:35 "हाँ, पहुँच गई है" after "क्या एम्बुलेंस आपके पास पहुँच गई है? हाँ बोलिए।" never landed;
 *  14:37 "क्या आपके पास WhatsApp है? हाँ या नहीं बोलिए। नहीं, मेरे पास WhatsApp नहीं है" (our own
 *  question bled into the transcript) was unreadable; 15:58-16:21 a Bundeli question had no
 *  reply (a Marathi label would drop it); 6:33 / 10:07 "can you hear me?" got silence.
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('echo guard: answers that reuse the question', () => {
  it('"हाँ, पहुँच गई है" opens with the answer - never our echo; the line\'s own tail still is', () => {
    const q = 'क्या एम्बुलेंस आपके पास पहुँच गई है? हाँ बोलिए।';
    expect(echoesLine('हाँ, पहुँच गई है', q)).toBe(false);
    expect(echoesLine('जी पहुँच गई है', q)).toBe(false);
    expect(echoesLine('आपके पास पहुँच गई है', q)).toBe(true);
  });

  it('our question at the start of a transcript is cut; the caller\'s answer is kept', () => {
    const q = 'क्या आपके पास व्हाट्सएप है? हाँ या नहीं बोलिए।';
    expect(stripEchoPrefix('क्या आपके पास WhatsApp है? हाँ या नहीं बोलिए। नहीं, मेरे पास WhatsApp नहीं है', [q])).toBe('नहीं, मेरे पास WhatsApp नहीं है');
    expect(stripEchoPrefix('हाँ या नहीं बोलिए। हाँ है', [q])).toBe('हाँ है');
    // Not our line, or it does not run to the line's end: unchanged.
    expect(stripEchoPrefix('क्या आपके पास पानी है', [q])).toBe('क्या आपके पास पानी है');
    expect(stripEchoPrefix('नहीं, मेरे पास WhatsApp नहीं है', [q])).toBe('नहीं, मेरे पास WhatsApp नहीं है');
  });
});

describe('language label vs script', () => {
  it('Bundeli / Hindi labelled Marathi is kept; real Marathi and other scripts are dropped', () => {
    expect(sttDropReason('हाओ काहे आपको हमारी आवाज़ आ रही है?', 'mr-IN', 0.7)).toBeNull();
    expect(sttDropReason('हओ सर फट गओ ईको, का करना है?', 'mr-IN', 0.7)).toBeNull();
    expect(sttDropReason('तुम्ही काय करताय', 'mr-IN', 0.9)).toBe('language');
    expect(sttDropReason('ఎంబులెన్స్', 'hi-IN', 0.9)).toBe('language'); // the script decides, not the label
    expect(sttDropReason('please help him', 'mr-IN', 0.6)).toBeNull();
  });
});

describe('"can you hear me?" is answered on every clinical screen', () => {
  it('EMT and ER: one immediate "Yes, I can hear you clearly."', () => {
    expect(isBareHearingCheck('Hi, uh, can you listen to me?')).toBe(true);
    expect(isBareHearingCheck('क्या आप मुझे सुन पा रही हैं?')).toBe(true);
    expect(isBareHearingCheck('SpO2 90, can you hear me')).toBe(false);
    for (const make of [(s: StoreCore) => new EmtEngine(s), (s: StoreCore) => new ErEngine(s)]) {
      const store = new StoreCore(() => undefined);
      store.dispatch({ type: 'START', caseId: 'GH-I-H' });
      const e = make(store);
      e.handleUtterance('क्या आप मुझे सुन पा रही हैं?', 1);
      const bots = store.getState().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);
      expect(bots[bots.length - 1]).toBe('Yes, I can hear you clearly.');
    }
  });
});

describe('step reminders never fire over a turn in flight', () => {
  it('while a segment is being transcribed, the 11 s check-in waits', async () => {
    const store = new StoreCore(() => undefined);
    const b = new BystanderEngine(store);
    void b.start({ demo: true });
    b.handleUtterance('बहुत खून बह रहा है, बेहोश है, साँस चल रही है', 0.9);
    await vi.advanceTimersByTimeAsync(1000);
    (b as unknown as { setSnap(p: object): void }).setSnap({ stage: 'transcribing', on: true });
    expect(b.checkInTick(Date.now() + 60_000)).toBe(false);
    (b as unknown as { setSnap(p: object): void }).setSnap({ stage: null });
    expect(b.checkInTick(Date.now() + 120_000)).toBe(true);
    b.stopAll();
  });
});
