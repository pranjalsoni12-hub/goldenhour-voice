import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiReplier, AiResult } from '../../ai/chatClient';
import { hospitalById } from '../../data/hospitals';
import { hospitalNamed } from '../../logic/erBrief';
import { capabilityFor, groundHospital, homeHospital, parseDoorTarget, referredAway } from '../../logic/erHome';
import { buildReferralEmail } from '../../report/referralEmail';
import { StoreCore } from '../../state/storeCore';
import type { Flag } from '../../types';
import { ErEngine } from '../erEngine';
import { handleReferral, resetReferralRateLimit } from '../../../api/referral';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(flags: Flag[] = ['suspected_head_injury'], ai?: AiReplier) {
  const store = new StoreCore(() => undefined);
  store.dispatch({ type: 'START', caseId: 'GH-ER' });
  if (flags.length) store.dispatch({ type: 'ADD_FLAGS', flags });
  const er = new ErEngine(store, { ai });
  const bot = () => store.getState().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);
  return { store, er, lastBot: () => bot()[bot().length - 1] };
}

describe('ER: Refer Patient instead of Accept after a diversion', () => {
  it('"refer kar dete hain" refers from the pre-alerted hospital; it never accepts for the other one', () => {
    const { store, er, lastBot } = setup();
    expect(homeHospital(store.getState()).id).toBe('hosur-road-general');
    er.handleUtterance('Electronic City refer kar dete hain', 1);
    const s = store.getState();
    expect(s.destinationId).toBe('ecity-trauma');
    expect(referredAway(s)).toBe(true);
    expect(s.referral).toMatchObject({ to: 'ecity-trauma', from: 'hosur-road-general', email: null });
    expect(lastBot()).toMatch(/^Referring to Electronic City Trauma Centre, \d+ minutes away\. The referral email is ready on screen\.$/);
    er.handleUtterance('accept the patient there', 1);
    expect(store.getState().erDecision.acceptedHospitalId).toBeNull();
  });

  it('Accept stays the action while the destination is this hospital', () => {
    const { store, er, lastBot } = setup(['suspected_fracture']);
    er.handleUtterance('accept', 1);
    expect(store.getState().erDecision.acceptedHospitalId).toBe('hosur-road-general');
    expect(lastBot()).toBe('Accepted at Hosur Road General Hospital. The bay is locked and the crew can see it.');
  });
});

describe('hospital names come from the known list only', () => {
  it('"Esco Airport" is no hospital; misheard Electronic City still grounds', () => {
    expect(groundHospital('Esco Airport')).toBeNull();
    expect(hospitalNamed('Esco Airport')).toBeNull();
    expect(hospitalNamed('Not a square Port electronic CT Trauma Center')?.id).toBe('ecity-trauma');
    expect(groundHospital('silk bord neuro')?.id).toBe('silk-board-neuro');
  });

  it('an AI "divert" on noise ("Esco Airport") moves nothing and asks', async () => {
    const ai: AiReplier = { status: () => 'on', ask: vi.fn(async () => ({ reply: 'Diverting now.', command: 'divert', targetHospitalId: 'ecity-trauma', advanceStep: false, startSteps: false }) as AiResult) };
    const { store, er, lastBot } = setup(['suspected_head_injury'], ai);
    er.handleUtterance('Esco Airport', 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().destinationId).toBeNull();
    expect(store.getState().erDecision.diversions).toHaveLength(0);
    expect(lastBot()).toBe('Did you mean refer to Electronic City Trauma Centre? Say "refer" to confirm.');
  });
});

describe('readiness profile, readiness voice, door targets', () => {
  it('each hospital starts from what it has: Hosur Road has no neurosurgery (Electronic City covers it)', () => {
    const hosur = hospitalById('hosur-road-general')!;
    expect(capabilityFor(hosur, 'bay')).toEqual({ available: true, note: 'On site' });
    expect(capabilityFor(hosur, 'ct')).toMatchObject({ available: false, note: 'No Neurosurgery on site', coveredBy: { id: 'ecity-trauma' } });
    expect(capabilityFor(hospitalById('ecity-trauma')!, 'ct').available).toBe(true);
  });

  it('"Pure battery ready" ticks nothing and asks which item (never invents a ready state)', () => {
    const { store, er, lastBot } = setup(['suspected_head_injury', 'unconscious']);
    er.handleUtterance('Pure battery ready', 1);
    expect(store.getState().erReady).toEqual([]);
    expect(lastBot()).toBe('Which item is ready — airway tray, resus bay, blood or CT?');
    er.handleUtterance('airway tray ready', 1);
    expect(store.getState().erReady).toContain('airway');
  });

  it('door-to targets: "triage done", "CT ready", "OT ready" by voice', () => {
    expect(parseDoorTarget('triage done')).toEqual([{ target: 'triage', status: 'done' }]);
    expect(parseDoorTarget('OT ready')).toEqual([{ target: 'ot', status: 'ready' }]);
    const { store, er } = setup();
    er.handleUtterance('triage done', 1);
    er.handleUtterance('CT ready', 1);
    const d = store.getState().doorTargets;
    expect(d.triage?.doneAt).toBeGreaterThan(0);
    expect(d.ct?.readyAt).toBeGreaterThan(0);
    expect(store.getState().erReady).toContain('ct');
  });

  it('a critical inbound patient: the ER voice points at the readiness list before accept / refer', () => {
    const { store, er, lastBot } = setup([]);
    store.setLocal({ view: 'er' });
    store.dispatch({ type: 'ADD_FLAGS', flags: ['not_breathing'] });
    er.brief({ force: true });
    expect(lastBot()).toMatch(/Check the readiness list, then accept or refer\.$/);
  });
});

describe('Hospital Referral Email', () => {
  it('carries the referral facts; receipt mode without a provider', async () => {
    const { store, er } = setup();
    store.dispatch({ type: 'APPLY_GEAR', items: ['Cervical collar'], applied: true });
    er.handleUtterance('refer to Electronic City', 1);
    const mail = buildReferralEmail(store.getState());
    const labels = mail.fields.map((f) => f.label);
    for (const l of ['Receiving hospital', 'MLC case ID', 'Triage', 'Live ETA', 'Vitals', 'GCS', 'Injury flags', 'EMT photos', 'Pre-hospital interventions', 'Referring ER note']) expect(labels).toContain(l);
    expect(mail.recipient).toBe('Electronic City Trauma Centre ER desk');
    expect(mail.text).toContain('Cervical collar');
    expect(mail.text).not.toContain('(demo)');
    resetReferralRateLimit();
    expect(await handleReferral({ subject: mail.subject, text: mail.text }, {}, vi.fn())).toEqual({ status: 200, body: { sent: false, mode: 'receipt' } });
    store.dispatch({ type: 'REFERRAL_EMAIL', mode: 'receipt', recipient: mail.recipient });
    expect(store.getState().referral?.email).toMatchObject({ mode: 'receipt', recipient: 'Electronic City Trauma Centre ER desk' });
    expect(store.getState().transcript.some((t) => t.text === 'Referral email logged (receipt) to Electronic City Trauma Centre ER desk')).toBe(true);
  });

  it('with Resend configured it sends to the fixed server inbox only; the key is never echoed', async () => {
    resetReferralRateLimit();
    const f = vi.fn(async () => new Response(JSON.stringify({ id: 'em_1' }), { status: 200 }));
    const env = { RESEND_API_KEY: 're_secret', REFERRAL_EMAIL_FROM: 'GoldenHour <referrals@example.org>', REFERRAL_EMAIL_TO: 'desk@example.org' };
    const r = await handleReferral({ subject: 'S', text: 'T', recipient: 'X ER desk' }, env, f);
    expect(r).toEqual({ status: 200, body: { sent: true, mode: 'sent', id: 'em_1' } });
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body)).to).toEqual(['desk@example.org']);
    expect(JSON.stringify(r)).not.toContain('re_secret');
    expect((await handleReferral({ subject: '', text: 'T' }, env, f)).status).toBe(400);
  });
});
