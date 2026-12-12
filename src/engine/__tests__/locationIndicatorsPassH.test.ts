import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_FALLBACKS } from '../../demo/fallbackSwitches';
import { ENERGY_VAD, EnergySegmenter } from '../../audio/energyVad';
import { extractLandmark } from '../../logic/landmarks';
import { buildHubReport } from '../../logic/hub';
import { extractIndicators, INDICATOR_RULES, recommendedFromCall } from '../../logic/traumaIndicators';
import { buildHandoverReport } from '../../report/handoverReport';
import { buildReferralEmail } from '../../report/referralEmail';
import { locationSourceOf } from '../../state/reducer';
import { StoreCore } from '../../state/storeCore';
import { BystanderEngine } from '../bystanderEngine';

/**
 * Pass H - fallbacks that keep the case moving with no GPS, no WhatsApp and no photos: a spoken
 * landmark is the location; the caller's trauma cues reach the EMT, ER and Hub as structured
 * "Suspected … (from bystander call)" indicators; the energy VAD keeps cloud STT alive if Silero
 * cannot run.
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const botEn = (store: StoreCore) => store.getState().messages.filter((m) => m.from === 'bot').map((m) => m.subtitle ?? '');

describe('spoken-landmark location', () => {
  it.each([
    ['सिल्क बोर्ड के पास', 'Silk Board'],
    ['near Silk Board flyover', 'Silk Board flyover'],
    ['Electronic City Phase 1 mein accident hua', 'Electronic City Phase 1'],
    ['Hosur Road toll ke paas', 'Hosur Road toll'],
    ['Wipro gate ke paas', 'Wipro gate'],
    ['NH-44 par truck ne maara', 'NH-44'],
  ])('%s -> %s', (said, place) => {
    expect(extractLandmark(said)?.text).toBe(place);
  });

  it('possession / the patient is never a place', () => {
    for (const t of ['मेरे पास WhatsApp है', 'patient ke paas baitha hoon', 'kaunse hospital mein le jayenge', 'मैं उसके पास हूँ']) expect(extractLandmark(t), t).toBeNull();
  });

  it('no GPS: asked ONCE after the WhatsApp answer; the landmark is confirmed once and becomes the location', async () => {
    const store = new StoreCore(() => undefined);
    store.dispatch({ type: 'SET_DEMO_FALLBACKS', fallbacks: { ...NO_FALLBACKS, noGps: true } });
    const b = new BystanderEngine(store);
    void b.start({ demo: true });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(store.getState().locationSource).toBe('corridor_approx');
    expect(store.getState().messages.some((m) => m.kind === 'gps')).toBe(false); // no fake pin shared
    b.handleUtterance('नहीं', 0.9); // no WhatsApp
    await vi.advanceTimersByTimeAsync(5_000);
    expect(botEn(store)).toContain('Which place or landmark are you near?');
    b.handleUtterance('सिल्क बोर्ड के पास', 0.9);
    await vi.advanceTimersByTimeAsync(5_000);
    const s = store.getState();
    expect(s.spokenLocation?.text).toBe('Silk Board');
    expect(s.locationSource).toBe('spoken_landmark');
    expect(botEn(store).filter((t) => t === 'Location noted — near Silk Board.')).toHaveLength(1);
    b.handleUtterance('Hosur Road toll ke paas', 0.9);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(store.getState().spokenLocation?.text).toBe('Silk Board');
    expect(botEn(store).filter((t) => t === 'Which place or landmark are you near?')).toHaveLength(1);
    b.stopAll();
  });

  it('source order: device GPS > WhatsApp pin > spoken landmark > approximate corridor', () => {
    const base = { started: true, spokenLocation: null, whatsappAvailable: null } as const;
    const fix = (source: 'device' | 'demo' | 'fallback') => ({ lat: 0, lng: 0, accuracy: null, source, ts: 0 });
    expect(locationSourceOf({ ...base, gps: fix('device') })).toBe('gps');
    expect(locationSourceOf({ ...base, gps: fix('demo') })).toBe('whatsapp_pin');
    expect(locationSourceOf({ ...base, gps: fix('fallback'), spokenLocation: { text: 'NH-44', quote: 'NH-44', at: 1 } })).toBe('spoken_landmark');
    expect(locationSourceOf({ ...base, gps: fix('fallback') })).toBe('corridor_approx');
  });
});

describe('voice-reported trauma indicators', () => {
  it('all 6 groups, Hindi / Hinglish / English, phrased "Suspected …" with caution + gear', () => {
    const cases: Array<[string, string]> = [
      ['कान से खून आ रहा है', 'ear_nose_bleed'],
      ['sir phat gaya hai aur ulti ho rahi hai', 'head_trauma'],
      ['कमर टेढ़ी है, पैर सुन्न है', 'spinal_limb'],
      ['khoon ruk nahi raha', 'severe_bleeding'],
      ['he is gasping, chest injury', 'airway_chest'],
      ['ट्रक के नीचे फँसा है', 'high_energy'],
    ];
    for (const [said, id] of cases) {
      const got = extractIndicators(said);
      expect(got.map((g) => g.id), said).toContain(id);
      const v = got.find((g) => g.id === id)!;
      expect(v.suspectedInjury).toMatch(/^(?:Suspected |High-Energy)/);
      expect(v.caution.length).toBeGreaterThan(5);
      expect(v.recommendedGear.length).toBeGreaterThan(0);
    }
    expect(INDICATOR_RULES).toHaveLength(6);
  });

  it('negations never create an indicator', () => {
    for (const t of ['खून नहीं है', 'no bleeding, he is conscious', 'साँस आ रही है', 'होश में है', 'not trapped']) expect(extractIndicators(t), t).toEqual([]);
  });

  it('a basic-phone call with zero photos: indicators sync to EMT + ER + Hub, reports and the gear checklist', async () => {
    const store = new StoreCore(() => undefined);
    store.dispatch({ type: 'SET_DEMO_FALLBACKS', fallbacks: { ...NO_FALLBACKS, basicPhone: true } });
    const b = new BystanderEngine(store);
    void b.start({ demo: true });
    await vi.advanceTimersByTimeAsync(3_000);
    b.handleUtterance('कान से खून आ रहा है, कमर टेढ़ी है', 0.9);
    const s = store.getState();
    expect(s.whatsappAvailable).toBe(false);
    expect(s.voiceIndicators.map((v) => v.id)).toEqual(['ear_nose_bleed', 'spinal_limb']);
    expect(s.scenePhotos.length + s.messages.filter((m) => m.kind === 'photo').length).toBe(0);
    // EMT prep checklist: tagged "Recommended · from call"
    expect([...recommendedFromCall(s.voiceIndicators)].sort()).toEqual(['Cervical collar', 'Oxygen', 'Spine board', 'Suction unit']);
    // ER referral email + MLC / handover + Hub case
    const email = buildReferralEmail(s, Date.now());
    expect(email.fields.find((f) => /Voice-reported/.test(f.label))?.value).toMatch(/Reported: "कान से खून आ रहा है" → Suspected Skull Base \/ Head Injury \(from bystander call\)/);
    expect(buildHandoverReport(s).voiceIndicators).toHaveLength(2);
    expect(buildHubReport(s).voiceIndicators?.[1]).toMatch(/Suspected Spinal \/ Pelvic \/ Limb Trauma/);
    // A second mention never duplicates
    b.handleUtterance('kaan se khoon aa raha hai', 0.9);
    expect(store.getState().voiceIndicators).toHaveLength(2);
    b.stopAll();
  });
});

describe('Demo fallback switches', () => {
  it('Force Basic Phone applies mid-call at once, and "WhatsApp: Yes" cannot undo it', async () => {
    const store = new StoreCore(() => undefined);
    const b = new BystanderEngine(store);
    void b.start({ demo: true });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(store.getState().whatsappAvailable).toBeNull();
    store.dispatch({ type: 'SET_DEMO_FALLBACKS', fallbacks: { ...NO_FALLBACKS, basicPhone: true } });
    expect(store.getState().whatsappAvailable).toBe(false);
    b.setWhatsapp(true);
    expect(store.getState().whatsappAvailable).toBe(false);
    b.stopAll();
  });

  it('switches survive START and are cleared by RESET', () => {
    const store = new StoreCore(() => undefined);
    store.dispatch({ type: 'SET_DEMO_FALLBACKS', fallbacks: { sarvamDown: true, aiDown: true, noGps: true, basicPhone: true } });
    store.dispatch({ type: 'START', caseId: 'GH-SW' });
    expect(store.getState().demoFallbacks).toEqual({ sarvamDown: true, aiDown: true, noGps: true, basicPhone: true });
    expect(store.getState().whatsappAvailable).toBe(false);
    store.dispatch({ type: 'RESET' });
    expect(store.getState().demoFallbacks).toEqual(NO_FALLBACKS);
  });
});

describe('energy VAD (tier 2 when Silero fails)', () => {
  const chunk = (db: number, ms: number) => {
    const n = Math.round((16_000 * ms) / 1000);
    const amp = Math.pow(10, db / 20) * Math.SQRT2;
    return Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * 220 * i) / 16_000));
  };

  it('a 600 ms voice over a quiet room is one segment; the room alone never is', () => {
    const cb = { onSpeechStart: vi.fn(), onSpeechEnd: vi.fn() };
    const seg = new EnergySegmenter(cb);
    for (let i = 0; i < 30; i++) seg.push(chunk(-60, 40)); // 1.2 s of room
    expect(cb.onSpeechStart).not.toHaveBeenCalled();
    for (let i = 0; i < 15; i++) seg.push(chunk(-25, 40)); // 600 ms of speech
    for (let i = 0; i < 18; i++) seg.push(chunk(-60, 40)); // 720 ms of quiet
    expect(cb.onSpeechStart).toHaveBeenCalledTimes(1);
    expect(cb.onSpeechEnd).toHaveBeenCalledTimes(1);
    const ms = ((cb.onSpeechEnd.mock.calls[0][0] as Float32Array).length / 16_000) * 1000;
    expect(ms).toBeGreaterThanOrEqual(600 + ENERGY_VAD.redemptionMs - 50);
  });
});

describe('echo guard never eats a landmark answer', () => {
  it('"सिल्क बोर्ड के पास" after "आप किस जगह या लैंडमार्क के पास हैं?" is an answer', async () => {
    const { echoesLine } = await import('../../voice/echoGuard');
    expect(echoesLine('सिल्क बोर्ड के पास', 'आप किस जगह या लैंडमार्क के पास हैं?')).toBe(false);
    expect(echoesLine('Hosur Road toll ke paas', 'Aap kis jagah ya landmark ke paas hain?')).toBe(false);
    // the question itself coming back through the speaker is still an echo
    expect(echoesLine('आप किस जगह या लैंडमार्क के पास हैं', 'आप किस जगह या लैंडमार्क के पास हैं?')).toBe(true);
  });
});
