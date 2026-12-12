import { describe, expect, it } from 'vitest';
import { violatesPersona, violatesSafety } from '../../../api/chat';
import { BUNDELI_LEXICON, BUNDELI_PROMPT } from '../bundelkhandiLexicon';
import { displayText, LINES, lineKeyOf, spokenLine, STEPS } from '../firstAid';
import { detectFlags, isBreathingYes, isDone, isNo, isUnsure, isYes } from '../keywords';

const LATIN = /[A-Za-z]/;

describe('Bundeli emergency lexicon', () => {
  it('has 50+ phrases, all phonetic Devanagari, all passing the safety + persona checks', () => {
    expect(BUNDELI_LEXICON.length).toBeGreaterThanOrEqual(50);
    for (const p of BUNDELI_LEXICON) {
      expect(p.bun, p.en).toMatch(/[ऀ-ॿ]/);
      expect(LATIN.test(p.bun), p.bun).toBe(false);
      expect(violatesSafety(p.bun), p.bun).toBe(false);
      expect(violatesPersona(p.bun), p.bun).toBe(false);
    }
  });

  it('includes the core phrases', () => {
    const all = BUNDELI_LEXICON.map((p) => p.bun);
    for (const want of ['घबराओ नइयाँ, हम तुमाए संग हैं।', 'टेर रहो, फ़ोन मत काटियो।', 'साँस चल रई का?', 'छाती के बीच में जोर से दबाओ।', 'एम्बुलेंस आ रई है।']) {
      expect(all).toContain(want);
    }
  });

  it('natural Bundeli forms are NOT treated as persona slips (no silent fallback to standard Hindi)', () => {
    for (const ok of ['भेज दओ है', 'देख लओ', 'व्हाट्सऐप पे सीपीआर को तरीका भेज दओ है, देख लओ।', 'हम सुन रए हैं, बताओ का भओ?', 'हम गिनती गिनहैं।', 'समझ गए, लिख लओ है।']) {
      expect(violatesPersona(ok), ok).toBe(false);
    }
  });

  it('the AI few-shot never teaches "I sent a video" (only true with hosted clips)', () => {
    expect(BUNDELI_LEXICON.some((p) => p.onlyWithMedia)).toBe(true);
    expect(BUNDELI_PROMPT).not.toContain('वीडियो');
    expect(BUNDELI_PROMPT).toContain('घबराओ नइयाँ');
    for (const line of BUNDELI_PROMPT.split('\n').filter((l) => l.startsWith('- '))) {
      expect(LATIN.test(line.split(' <- ')[0]), line).toBe(false); // every Bundeli example is pure Devanagari
    }
  });
});

describe('deterministic Bundeli fallback for every scripted state', () => {
  const all = [...Object.values(STEPS), ...Object.values(LINES)];

  it('every step and line has a Bundeli version in Devanagari that passes both checks', () => {
    for (const l of all) {
      expect(l.bun, l.roman).toBeTruthy();
      expect(LATIN.test(l.bun!), l.bun).toBe(false);
      expect(violatesSafety(l.bun!), l.bun).toBe(false);
      expect(violatesPersona(l.bun!), l.bun).toBe(false);
    }
  });

  it('CPR stays fast in Bundeli; head-injury line still says never block the ear / nose', () => {
    expect(LINES.cprIntro.bun).toContain('जोर से और तेज़ दबाओ');
    expect(STEPS.head.bun).toContain('मत ठूँसो');
    expect(STEPS.head.bun).toContain('मत ठूँसो');
  });

  it('bubbles keep standard Hindi in shared state and render Bundeli only for a Bundeli bystander', () => {
    const msg = { text: LINES.monitoring.roman, lineKey: lineKeyOf(LINES.monitoring) };
    expect(displayText(msg, 'hi')).toBe(LINES.monitoring.roman);
    expect(displayText(msg, 'bun')).toBe('नज़र राखो, हलाओ मत, हम आपके संगे हैं।');
    expect(displayText({ text: 'AI reply' }, 'bun')).toBe('AI reply');
    expect(spokenLine(LINES.monitoring, 'bun').dev).toBe(LINES.monitoring.bun);
    expect(spokenLine(LINES.monitoring, 'hi')).toBe(LINES.monitoring);
  });

  it('Bundeli speech is understood', () => {
    expect(detectFlags('साँस नइयाँ चल रई')).toContain('not_breathing');
    expect(detectFlags('खून बह रओ है')).toContain('severe_bleeding');
    expect(detectFlags('बे होस नइयाँ, बेहोस हैं')).toContain('unconscious');
    expect(isBreathingYes('हओ, साँस चल रई')).toBe(true);
    expect(isDone('कर दओ')).toBe(true);
    expect(isYes('हओ')).toBe(true);
    expect(isNo('नइयाँ')).toBe(true);
    expect(isUnsure('पतो नइयाँ')).toBe(true);
    expect(isNo('पतो नइयाँ')).toBe(false); // "don't know" must never start CPR
  });
});
