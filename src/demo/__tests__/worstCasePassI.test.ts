import { describe, expect, it } from 'vitest';
import { NO_FALLBACKS, worstCase } from '../fallbackSwitches';
import { StoreCore } from '../../state/storeCore';

/** Pass I - Demo ▾ "Worst-Case Mode (All 4 Fallbacks)": one click flips all four; Reset clears it. */
describe('Worst-Case Mode', () => {
  it('on only with all four; survives Start (basic phone applied), cleared by Reset', () => {
    expect(worstCase(NO_FALLBACKS)).toBe(false);
    expect(worstCase({ ...NO_FALLBACKS, sarvamDown: true, aiDown: true, noGps: true })).toBe(false);
    const store = new StoreCore(() => undefined);
    store.dispatch({ type: 'SET_DEMO_FALLBACKS', fallbacks: { sarvamDown: true, aiDown: true, noGps: true, basicPhone: true } });
    expect(worstCase(store.getState().demoFallbacks)).toBe(true);
    store.dispatch({ type: 'START', caseId: 'GH-WORST' });
    expect(worstCase(store.getState().demoFallbacks)).toBe(true);
    expect(store.getState().whatsappAvailable).toBe(false);
    store.dispatch({ type: 'RESET' });
    expect(worstCase(store.getState().demoFallbacks)).toBe(false);
  });
});
