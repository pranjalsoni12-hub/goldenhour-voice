import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseGcs } from '../../logic/gcs';
import { AMBULANCE_KIT, parseGearApplied } from '../../logic/gear';
import { isBareConfirm, isBareDiscard } from '../../logic/keywords';
import { normalizeEmtText } from '../../logic/vitals';
import { buildHandoverReport } from '../../report/handoverReport';
import { StoreCore } from '../../state/storeCore';
import { EmtEngine } from '../emtEngine';

const lastOf = <T,>(a: readonly T[]): T | undefined => a[a.length - 1];

/** Fixes from the 12:52 live recording (EMT dashboard). */
function setup() {
  const store = new StoreCore(() => undefined);
  store.setLocal({ online: true, simulateOffline: false, view: 'emt' });
  store.dispatch({ type: 'START', caseId: 'GH-TEST' });
  const emt = new EmtEngine(store);
  const bot = () => store.getState().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);
  return { store, emt, bot };
}

describe('read-back: confirm and discard', () => {
  it('"हाँ" / "ठीक है" / Chrome\'s "Huh" confirm a waiting reading', () => {
    for (const yes of ['हाँ', 'ठीक है', 'Huh', 'haan ji', 'save karo', 'confirm']) {
      const { store, emt } = setup();
      emt.handleUtterance('SpO2 90', 1);
      expect(store.getState().pendingVitals.spo2).toBe(90);
      emt.handleUtterance(yes, 1);
      expect(store.getState().vitals.spo2, yes).toBe(90);
      expect(store.getState().pendingVitals).toEqual({});
    }
    expect(isBareConfirm('huh')).toBe(true);
    expect(isBareConfirm('huh what is the BP')).toBe(false);
  });

  it('a new reading joins the waiting one instead of replacing it', () => {
    const { store, emt, bot } = setup();
    emt.handleUtterance('SpO2 90', 1);
    emt.handleUtterance('BP 100 by 80', 1);
    expect(lastOf(bot())).toBe('SpO2 90, BP 100 by 80, confirm?');
    emt.handleUtterance('हाँ', 1);
    expect(store.getState().vitals).toMatchObject({ spo2: 90, sbp: 100, dbp: 80 });
  });

  it('"there is no airway working" never discards - it is an airway emergency', () => {
    const { store, emt, bot } = setup();
    emt.handleUtterance('SpO2 90', 1);
    emt.handleUtterance('BP 100 by 80', 1);
    emt.handleUtterance('Erve is not working there is no Airway working', 1);
    const s = store.getState();
    expect(s.pendingVitals).toMatchObject({ spo2: 90, sbp: 100, dbp: 80 }); // kept
    expect(s.vitals.airway).toContain('Airway obstructed');
    expect(s.abcdeNotes.A).toContain('Airway compromised');
    expect(lastOf(s.erUpdates)).toMatchObject({ critical: true });
    expect(bot().join(' ')).toContain('Airway compromised');
    expect(bot().join(' ')).not.toContain('Discarded');
  });

  it('only a bare command discards', () => {
    for (const t of ['no', 'nahi', 'discard', 'cancel', 'गलत है', "don't save"]) expect(isBareDiscard(t), t).toBe(true);
    for (const t of ['there is no airway working', 'no response to pain at all', 'pupils equal no blood']) expect(isBareDiscard(t), t).toBe(false);
    const { store, emt } = setup();
    emt.handleUtterance('SpO2 90', 1);
    emt.handleUtterance('no', 1);
    expect(store.getState().pendingVitals).toEqual({});
    expect(store.getState().vitals.spo2).toBeUndefined();
  });
});

describe('Hinglish GCS and airway', () => {
  it('"eye movement nahi hai, verbal zero hai, motor koi function nahi" -> E1 V1 M1 = 3', () => {
    expect(parseGcs(normalizeEmtText('eye movement nahi hai, verbal zero hai, motor koi function nahi hai'))).toEqual({ gcsE: 1, gcsV: 1, gcsM: 1 });
    expect(parseGcs(normalizeEmtText('aankh nahi khol raha'))).toMatchObject({ gcsE: 1 });
    expect(parseGcs(normalizeEmtText('आँख नहीं खोल रहा'))).toMatchObject({ gcsE: 1 });
    const { store, emt } = setup();
    emt.handleUtterance('eye movement nahi hai, verbal zero hai, motor koi function nahi hai', 1);
    expect(store.getState().vitals).toMatchObject({ gcsE: 1, gcsV: 1, gcsM: 1 });
  });

  it('"airway is not working" / "airway blocked" / "airway nahi" update the A tile and alert', () => {
    for (const t of ['airway is not working', 'airway blocked', 'airway nahi hai']) {
      const { store, emt } = setup();
      emt.handleUtterance(t, 1);
      expect(store.getState().abcdeNotes.A, t).toContain('Airway compromised');
    }
  });
});

describe('gear: Available -> Applied, synced to the ER', () => {
  it('the whole kit starts Available; voice marks items Applied with a time', () => {
    expect(AMBULANCE_KIT).toEqual(expect.arrayContaining(['Cervical collar', 'Oxygen', 'BVM', 'Trauma dressings', 'Suction unit', 'IV fluids', 'Tourniquet']));
    expect(parseGearApplied('I put on trauma dressing')).toEqual({ items: ['Trauma dressings'], applied: true });
    expect(parseGearApplied('oxygen lagaya hai')).toEqual({ items: ['Oxygen'], applied: true });
    expect(parseGearApplied('collar applied')).toEqual({ items: ['Cervical collar'], applied: true });
    expect(parseGearApplied('IV chalu')).toEqual({ items: ['IV fluids'], applied: true });
    expect(parseGearApplied('collar ready')).toBeNull(); // prepped, not applied
    const { store, emt, bot } = setup();
    emt.handleUtterance('oxygen lagaya hai', 1);
    emt.handleUtterance('collar applied', 1);
    const s = store.getState();
    expect(s.gearApplied.map((g) => g.item)).toEqual(['Oxygen', 'Cervical collar']);
    expect(s.vitals.airway).toContain('C-collar on');
    expect(s.readback).toBeNull(); // the collar is not read back a second time
    expect(lastOf(bot())).toMatch(/^Cervical collar applied at .* — on the ER board\.$/);
    expect(buildHandoverReport(s).interventions.map((g) => g.item)).toEqual(['Oxygen', 'Cervical collar']);
  });
});

describe('no MLC export on the EMT screen', () => {
  it('EMT gets the Pre-Hospital Handover Summary; the MLC PDF moved off the ER into Demo ▾ (decluttered)', () => {
    const emtUi = readFileSync(new URL('../../components/emt/EmtDashboard.tsx', import.meta.url), 'utf8');
    const erUi = readFileSync(new URL('../../components/er/ErTraumaBay.tsx', import.meta.url), 'utf8');
    const demoUi = readFileSync(new URL('../../components/DemoMenu.tsx', import.meta.url), 'utf8');
    expect(emtUi).toContain('<ExportButton kind="handover" />');
    expect(emtUi).not.toContain('kind="mlc"');
    expect(erUi).not.toContain('ExportButton');
    expect(demoUi).toContain('<ExportButton kind="mlc" />');
    // The Eval Inspector is one unmissable button right under Diagnostics.
    expect(demoUi).toContain('Open Eval Inspector (Shift+E)');
    expect(demoUi.indexOf('Open Eval Inspector')).toBeLessThan(demoUi.indexOf('Scripted scenarios'));
  });
});
