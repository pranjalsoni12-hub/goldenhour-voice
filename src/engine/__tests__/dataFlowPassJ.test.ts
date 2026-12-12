import { describe, expect, it } from 'vitest';
import { createWorld } from '../../evals/harness';
import { buildHubReport, liveCase } from '../../logic/hub';
import { buildHandoverReport } from '../../report/handoverReport';
import { buildMlcPdf } from '../../report/mlcReport';
import { buildReferralEmail } from '../../report/referralEmail';
import { triageForState } from '../../logic/triage';

/**
 * Pass J - the system invariant: every fact from second 1 of the 108 call (caller name, the
 * locked place, the caller's photo + video, trauma cues, CPR) flows unbroken through the EMT,
 * the ER, the Doctor's Hub and the MLC / handover / referral reports - one shared case, real
 * engines, zero keys.
 */
describe('Bystander → EMT → ER → Doctor’s Hub, from second 1', () => {
  it('one call fills every screen and report', async () => {
    const w = createWorld();
    await w.bystander.start({ demo: true });
    // Second 1: the caller (name + place), the live link (photo + video), the injury, CPR.
    w.bystander.handleUtterance('My name is Rahul, Silk Board ke paas accident hua hai', 0.9);
    w.bystander.openLink();
    await w.bystander.handlePhoto(null);
    await w.bystander.handleVideo(null);
    w.bystander.handleUtterance('कान से खून आ रहा है, बेहोश है', 0.9);
    w.bystander.handleUtterance('साँस नहीं आ रही', 0.9);
    let s = w.state();
    expect(s.callerName?.name).toBe('Rahul');
    expect(s.locationLockSource).toBe('spoken_landmark');
    expect(s.ambulance?.dispatchedAt).toBe(s.locationLockedAt);
    expect(s.phase).toBe('cpr');

    // EMT: confirmed vitals on the same case.
    w.store.setLocal({ view: 'emt' });
    w.emt.handleUtterance('SpO2 88', 0.9);
    w.emt.handleUtterance('confirm', 0.9);
    s = w.state();
    expect(s.vitals.spo2).toBe(88);
    expect(triageForState(s).level).toBe('RED');
    expect(s.erAlert).not.toBeNull(); // pre-alert reached the ER

    // ER -> Doctor's Hub: the report carries the call's records.
    w.store.setLocal({ view: 'er' });
    w.er.sendHubReport();
    s = w.state();
    expect(s.hubReport).toMatchObject({ caller: 'Rahul', videos: 1 });
    expect(s.hubReport?.location).toMatch(/^Silk Board .*spoken landmark/);
    expect(liveCase(s)).toBe(true);
    expect(buildHubReport(s).voiceIndicators?.some((v) => /Skull Base|Head/i.test(v))).toBe(true);

    // Reports: handover, referral email, MLC PDF.
    const h = buildHandoverReport(s);
    expect(h.caller).toBe('Rahul');
    expect(h.callerMedia).toBe("1 photo, 1 video (0:08) from the caller's live link");
    expect(buildReferralEmail(s).text).toContain('108 caller: Rahul');
    const pdf = buildMlcPdf(s, Date.now()).output();
    expect(pdf).toContain('Informant \\(108 caller\\)');
    expect(pdf).toContain('Rahul');
    expect(pdf).toContain('Silk Board');
    w.dispose();
  });
});
