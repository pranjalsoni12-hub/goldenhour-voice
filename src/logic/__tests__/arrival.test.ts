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
