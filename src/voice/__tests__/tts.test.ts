import { describe, expect, it } from 'vitest';
import { DEFAULT_RATE, EN_RATE, normalizeForSpeech, pickVoice } from '../tts';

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

describe('pickVoice: Indian voices first, never en-US while an Indian voice exists', () => {
  const v = (name: string, lang: string) => ({ name, lang });
  const usGoogle = v('Google US English', 'en-US');
  const ukGoogle = v('Google UK English Female', 'en-GB');
  const googleHindi = v('Google हिन्दी', 'hi-IN');
  const lekha = v('Lekha', 'hi-IN');
  const rishi = v('Rishi', 'en-IN');
  const veena = v('Veena', 'en_IN');
  const samantha = v('Samantha', 'en-US');

  it('EMT English prefers en-IN over Google US / UK', () => {
    expect(pickVoice([usGoogle, ukGoogle, googleHindi, rishi], 'en-IN')).toBe(rishi);
    expect(pickVoice([samantha, veena], 'en-IN')).toBe(veena); // en_IN spelling too
  });

  it('with no en-IN voice, an Indian hi-IN voice beats any American one', () => {
    expect(pickVoice([usGoogle, samantha, googleHindi], 'en-IN')).toBe(googleHindi);
    expect(pickVoice([usGoogle, lekha], 'en-IN')).toBe(lekha);
  });

  it('no Indian voice at all: en-GB, then other English, en-US last', () => {
    expect(pickVoice([usGoogle, ukGoogle], 'en-IN')).toBe(ukGoogle);
    expect(pickVoice([usGoogle, v('Karen', 'en-AU')], 'en-IN')?.name).toBe('Karen');
    expect(pickVoice([samantha, usGoogle], 'en-IN')).toBe(usGoogle);
  });

  it('bystander Hindi prefers "Google हिन्दी", then any hi-IN voice', () => {
    expect(pickVoice([lekha, googleHindi, rishi], 'hi-IN')).toBe(googleHindi);
    expect(pickVoice([usGoogle, lekha], 'hi-IN')).toBe(lekha);
    expect(pickVoice([usGoogle, rishi], 'hi-IN')).toBeUndefined();
  });

  it('rates: warm, unhurried bystander and crisp EMT read-backs at normal speed', () => {
    expect(DEFAULT_RATE).toBe(1);
    expect(EN_RATE).toBe(1);
  });
});
