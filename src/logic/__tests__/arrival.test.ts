import { describe, expect, it } from 'vitest';
import { isAmbulanceArrived, isAmbulanceEtaQuestion } from '../keywords';

/** A live test: Chrome wrote "आ गई एंबुलेंस" (anusvara spelling, verb first) and nothing happened. */
describe('arrival in any word order and spelling', () => {
  it('counts every way the caller says the crew is here', () => {
    for (const t of [
      'आ गई एंबुलेंस',
      'आ गई एम्बुलेंस',
      'एम्बुलेंस आ गई',
      'एंबुलेंस आ गयी है',
      'अंबुलेंस पहुँच गई',
      'गाड़ी आ गई',
      'आ गई गाड़ी',
      '108 आ गई',
      'ambulance is here',
      'ambulance arrived',
      'the ambulance has arrived',
      'ambulance aa gayi',
      'aa gayi ambulance',
      'Ambulence aa gai',
      'डॉक्टर आ गए',
    ])
      expect(isAmbulanceArrived(t), t).toBe(true);
  });

  it('never fires on questions, "not yet", "on its way" or the crash story', () => {
    for (const t of [
      'एम्बुलेंस कब आएगी',
      'क्या एम्बुलेंस आ गई?',
      'एम्बुलेंस आ गई?',
      'एम्बुलेंस अभी तक नहीं आई',
      'एम्बुलेंस आ रही है',
      'ambulance is not here yet',
      'when will the ambulance arrive',
      'पीछे से गाड़ी आ गई और टक्कर मार दी',
      'सामने से गाड़ी आ गई',
      'कितनी देर में आ रही है',
    ])
      expect(isAmbulanceArrived(t), t).toBe(false);
    expect(isAmbulanceEtaQuestion('आ गई एंबुलेंस')).toBe(false);
  });
});

describe('"teach me CPR" during CPR (Chrome hears "सीपीआर" as "प्यार")', () => {
  it('is recognised in every form', async () => {
    const { isCprHowTo } = await import('../keywords');
    for (const t of ['प्यार देना नहीं आता है मुझे पहले सिखाए', 'सीपीआर देना नहीं आता', 'cpr kaise karte hain', 'kaise dabau', 'मुझे सिखाइए', 'teach me'])
      expect(isCprHowTo(t), t).toBe(true);
    for (const t of ['साँस आ गई', 'एम्बुलेंस कब आएगी', 'एक दो तीन']) expect(isCprHowTo(t), t).toBe(false);
  });

  it('gets the hands-on teaching line between counts, never silence', async () => {
    const { vi } = await import('vitest');
    vi.useFakeTimers();
    const { StoreCore } = await import('../../state/storeCore');
    const { BystanderEngine } = await import('../../engine/bystanderEngine');
    const { LINES } = await import('../firstAid');
    const store = new StoreCore(() => undefined, 'cpr-teach', { ephemeral: true });
    store.setLocal({ online: true, simulateOffline: false, view: 'bystander' });
    const b = new BystanderEngine(store, { noiseGuard: null });
    await b.start({ demo: true });
    b.handleUtterance('हाँ', 0.9);
    b.handleUtterance('साँस नहीं चल रही', 0.9);
    expect(store.getState().phase).toBe('cpr');
    b.handleUtterance('प्यार देना नहीं आता है मुझे पहले सिखाए', 0.9);
    expect(store.getState().messages.some((m) => m.text === LINES.cprTeach.roman)).toBe(true);
    expect(store.getState().phase).toBe('cpr'); // CPR keeps going
    b.dispose();
    vi.useRealTimers();
  });
});
