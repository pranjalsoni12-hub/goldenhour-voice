import { describe, expect, it } from 'vitest';
import { bystanderCallVisible, dispatchBannerVisible } from '../callScreens';

/** A live test: the incoming-call modal rang over the EMT dashboard while it was being presented. */
describe('phone-call screens', () => {
  const local = { view: 'bystander' as const, incomingCall: true, inspector: false, dismissedCallAt: null };
  const idle = { started: false, alertCall: null };
  const call = { at: 1000, mode: 'simulated' as const, trigger: 'auto' as const };

  it('the ringing 108 call-back shows ONLY on the Bystander screen, before a case starts', () => {
    expect(bystanderCallVisible(local, idle)).toBe(true);
    expect(bystanderCallVisible({ ...local, view: 'emt' }, idle)).toBe(false);
    expect(bystanderCallVisible({ ...local, view: 'er' }, idle)).toBe(false);
    expect(bystanderCallVisible({ ...local, incomingCall: false }, idle)).toBe(false);
    expect(bystanderCallVisible({ ...local, inspector: true }, idle)).toBe(false);
    expect(bystanderCallVisible(local, { started: true })).toBe(false);
  });

  it('the crew dispatch alert is a banner on EMT / ER only - never on Bystander, gone once dismissed', () => {
    const live = { started: true, alertCall: call };
    expect(dispatchBannerVisible({ ...local, view: 'emt' }, live)).toBe(true);
    expect(dispatchBannerVisible({ ...local, view: 'er' }, live)).toBe(true);
    expect(dispatchBannerVisible(local, live)).toBe(false);
    expect(dispatchBannerVisible({ ...local, view: 'emt', dismissedCallAt: 1000 }, live)).toBe(false);
    expect(dispatchBannerVisible({ ...local, view: 'emt' }, { started: true, alertCall: { ...call, mode: 'twilio' } })).toBe(false);
    expect(dispatchBannerVisible({ ...local, view: 'emt' }, idle)).toBe(false);
  });
});
