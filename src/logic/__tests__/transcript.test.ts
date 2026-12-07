import { describe, expect, it } from 'vitest';
import { EmtEngine } from '../../engine/emtEngine';
import { buildDialogueWindow } from '../../memory/incidentMemory';
import { StoreCore } from '../../state/storeCore';
import { isTimelineEvent, transcriptLabel, transcriptLine } from '../transcript';

describe('role-labelled transcript (EMT + ER screens)', () => {
  it('labels every speaker by who actually spoke', () => {
    expect(transcriptLabel('bystander')).toBe('Bystander');
    expect(transcriptLabel('emt')).toBe('EMT');
    expect(transcriptLabel('er')).toBe('ER Doctor');
    expect(transcriptLabel('bot')).toBe('GoldenHour Voice');
    expect(transcriptLabel('system')).toBe('GoldenHour Voice');
    expect(isTimelineEvent('system')).toBe(true);
    expect(isTimelineEvent('bot')).toBe(false);
    expect(transcriptLine({ speaker: 'er', text: 'Divert.' })).toBe('ER Doctor: Divert.');
  });

  it('EMT read-backs are logged as the assistant, not as anonymous system lines', () => {
    const store = new StoreCore(() => undefined);
    store.dispatch({ type: 'START', caseId: 'GH-T' });
    const emt = new EmtEngine(store);
    emt.handleUtterance('SpO2 90', 1);
    const lines = store.getState().transcript.slice(-2).map(transcriptLine);
    expect(lines).toEqual(['EMT: SpO2 90', 'GoldenHour Voice: SpO2 90, confirm?']);
  });

  it('ER doctor turns and timeline events carry their labels into the AI memory too', () => {
    const store = new StoreCore(() => undefined);
    store.dispatch({ type: 'START', caseId: 'GH-T' });
    store.dispatch({ type: 'ADD_TRANSCRIPT', entry: { speaker: 'er', text: 'Why divert?' } });
    store.dispatch({ type: 'ACCEPT_PATIENT' });
    const w = buildDialogueWindow(store.getState());
    expect(w.map((t) => t.who)).toEqual(['ER Doctor', 'GoldenHour Voice']);
    expect(transcriptLine(store.getState().transcript[1])).toMatch(/^GoldenHour Voice: ER accepted at /);
  });
});
