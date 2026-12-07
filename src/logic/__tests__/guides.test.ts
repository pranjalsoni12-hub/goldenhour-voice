import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { violatesPersona, violatesSafety } from '../../../api/chat';
import { CPR_BPM } from '../../engine/bystanderEngine';
import { cprPulseSeconds, GUIDE_CARDS, recoveryGuideSafe } from '../guides';

const ROOT = join(__dirname, '..', '..', '..');

describe('visual first-aid guides', () => {
  it('are bundled locally, small (< 300 KB) animated SVGs', () => {
    for (const card of Object.values(GUIDE_CARDS)) {
      const file = join(ROOT, 'public', card.src);
      expect(statSync(file).size).toBeLessThan(300 * 1024);
      const svg = readFileSync(file, 'utf8');
      expect(svg.startsWith('<svg')).toBe(true);
      expect(svg).toMatch(/@keyframes/);
      expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/); // nothing streams from the network
    }
  });

  it('the CPR guide pushes at exactly the coaching tempo (110 / min)', () => {
    expect(CPR_BPM).toBe(110);
    expect(cprPulseSeconds(CPR_BPM)).toBe(0.545);
    const svg = readFileSync(join(ROOT, 'public/guides/cpr.svg'), 'utf8');
    expect(svg).toContain('push 0.545s');
    expect(svg).toContain('ring 0.545s');
  });

  it('every announcement and caption passes the safety and persona checks', () => {
    for (const card of Object.values(GUIDE_CARDS)) {
      expect(violatesSafety(card.announce.dev), card.announce.dev).toBe(false);
      expect(violatesPersona(card.announce.dev), card.announce.dev).toBe(false);
      expect(violatesSafety(card.text), card.text).toBe(false);
    }
    // CPR announcement keeps the action first and stays fast.
    expect(GUIDE_CARDS.cpr.announce.dev.startsWith('दोनों हाथ छाती के बीच, ज़ोर से और तेज़ दबाइए')).toBe(true);
    expect(GUIDE_CARDS.cpr.announce.dev).toContain('गिनूँगी');
  });

  it('recovery position only for unconscious + breathing with no spine / head / limb trauma', () => {
    expect(recoveryGuideSafe({ breathing: 'yes', flags: ['unconscious'] })).toBe(true);
    expect(recoveryGuideSafe({ breathing: 'yes', flags: ['unconscious', 'severe_bleeding'] })).toBe(true);
    expect(recoveryGuideSafe({ breathing: 'unknown', flags: ['unconscious'] })).toBe(false);
    expect(recoveryGuideSafe({ breathing: 'yes', flags: [] })).toBe(false);
    for (const f of ['suspected_spine', 'suspected_head_injury', 'helmet_on', 'suspected_fracture'] as const) {
      expect(recoveryGuideSafe({ breathing: 'yes', flags: ['unconscious', f] })).toBe(false);
    }
  });
});
