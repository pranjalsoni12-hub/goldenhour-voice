import { describe, expect, it } from 'vitest';
import { closeInspector, openInspector, toggleInspector } from '../../engine/inspector';
import { activeScreen, PRIMARY_VIEWS } from '../../logic/views';
import { audioReleaseCount } from '../../voice/audioOwner';
import { withAudioSandbox } from '../../voice/audioSandbox';
import { metronome } from '../../voice/metronome';
import { createWorld } from '../harness';

describe('Eval Inspector overlay', () => {
  it("keeps the clinical navigation at exactly four screens (four agents, Doctor's Hub last)", () => {
    expect(PRIMARY_VIEWS.map((v) => v.id)).toEqual(['bystander', 'emt', 'er', 'hub']);
    expect(PRIMARY_VIEWS.some((v) => /eval/i.test(v.id) || /eval/i.test(v.label))).toBe(false);
    expect(activeScreen({ view: 'emt', inspector: true })).toBeNull();
    expect(activeScreen({ view: 'emt', inspector: false })).toBe('emt');
  });

  it('opening it stops every mic and sound at once; closing returns to the same screen', async () => {
    await withAudioSandbox(async () => {
      const w = createWorld();
      await w.bystander.start({ demo: true });
      w.bystander.setMic(true);
      w.bystander.handleUtterance('saans nahi chal rahi', 0.9); // CPR: metronome + coaching loop
      expect(w.bystander.getSnapshot().on).toBe(true);
      expect(metronome.running).toBe(true);

      const releases = audioReleaseCount();
      openInspector(w.store, { emt: w.emt, er: w.er });
      expect(w.store.getLocal()).toMatchObject({ inspector: true, view: 'bystander' });
      expect(w.bystander.getSnapshot().on).toBe(false);
      expect(metronome.running).toBe(false);
      expect(audioReleaseCount()).toBeGreaterThan(releases);
      expect(w.bystander.cprCoaching).toBe(false);

      closeInspector(w.store);
      expect(w.store.getLocal().view).toBe('bystander');
      expect(w.bystander.getSnapshot().on).toBe(true); // mic restored
      expect(metronome.running).toBe(true); // CPR coaching resumed

      // On a dashboard: the EMT assistant's mic goes off with the inspector and comes back after.
      w.store.setLocal({ view: 'emt' });
      await w.tick();
      expect(w.emt.getSnapshot().on).toBe(true);
      toggleInspector(w.store, { emt: w.emt, er: w.er });
      expect(w.emt.getSnapshot().on).toBe(false);
      expect(w.er.getSnapshot().on).toBe(false);
      await w.tick();
      expect(w.emt.getSnapshot().on).toBe(false); // no auto-listen while the inspector is open
      toggleInspector(w.store, { emt: w.emt, er: w.er });
      await w.tick();
      expect(w.store.getLocal()).toMatchObject({ inspector: false, view: 'emt' });
      expect(w.emt.getSnapshot().on).toBe(true);
      w.dispose();
    });
  });
});
