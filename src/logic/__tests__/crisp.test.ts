import { describe, expect, it } from 'vitest';
import { sanitizeReply } from '../../ai/chatClient';
import { crispSpoken, stripDemoLabel, summarizeLongLists } from '../crisp';
import { HOSPITALS } from '../../data/hospitals';

describe('crisp clinical speech', () => {
  it('never reads an 8-item checklist aloud', () => {
    const long = 'All readiness items are still pending – bay, team, airway, resus, blood, TXA, CT and C-spine are not yet ready.';
    const out = summarizeLongLists(long);
    expect(out).toBe('All readiness items are still pending – bay, team, airway and 5 more — on screen.');
    expect(sanitizeReply(long)).toBe(out);
  });

  it('short lists, decimals and plain sentences are untouched', () => {
    expect(summarizeLongLists('Accident site 4.3 km, about 7 minutes.')).toBe('Accident site 4.3 km, about 7 minutes.');
    expect(summarizeLongLists('Prep collar, suction and BVM.')).toBe('Prep collar, suction and BVM.');
  });

  it('"(demo)" is never spoken, and no hospital carries it any more', () => {
    expect(stripDemoLabel("Yes, that's Electronic City Trauma Centre (demo).")).toBe("Yes, that's Electronic City Trauma Centre.");
    expect(crispSpoken('Diverted to Silk Board (demo).')).toBe('Diverted to Silk Board.');
    expect(HOSPITALS.every((h) => !/\(demo\)/i.test(h.name))).toBe(true);
  });
});
