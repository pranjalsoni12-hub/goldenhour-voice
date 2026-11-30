import { describe, expect, it } from 'vitest';
import { normalizeForSpeech } from '../tts';

describe('normalizeForSpeech (speech only)', () => {
  it('reads number ranges as "se" (Hindi) / "to" (English), never "minus"', () => {
    expect(normalizeForSpeech('CPR 100-120 per minute', 'hi-IN')).toBe('C P R 100 se 120 per minute');
    expect(normalizeForSpeech('rate 100–120', 'en-IN')).toBe('rate 100 to 120');
    expect(normalizeForSpeech('100 — 120', 'en-IN')).toBe('100 to 120');
    expect(normalizeForSpeech('E1-V2', 'en-IN')).toBe('E1-V2'); // not a number range
  });

  it('spells out medical acronyms, SBP before BP', () => {
    expect(normalizeForSpeech('SpO2 90, BP 95 by 60, RR 28, GCS 8, CPR', 'en-IN')).toBe(
      'S P O 2 90, B P 95 by 60, R R 28, G C S 8, C P R',
    );
    expect(normalizeForSpeech('SBP < 90', 'en-IN')).toBe('S B P < 90');
    expect(normalizeForSpeech('spo2 and bp', 'en-IN')).toBe('S P O 2 and B P');
  });

  it('leaves ordinary words alone', () => {
    expect(normalizeForSpeech('BPO RRR GCSE cprx', 'en-IN')).toBe('BPO RRR GCSE cprx');
    expect(normalizeForSpeech('घबराइए मत, एम्बुलेंस आ रही है।', 'hi-IN')).toBe('घबराइए मत, एम्बुलेंस आ रही है।');
  });
});
