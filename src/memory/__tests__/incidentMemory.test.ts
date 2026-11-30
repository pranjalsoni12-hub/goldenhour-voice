import { describe, expect, it } from 'vitest';
import { buildSteps } from '../../logic/firstAid';
import { createInitialState, reducer } from '../../state/reducer';
import type { SharedAction, SharedActionBody } from '../../state/actions';
import { StoreCore } from '../../state/storeCore';
import type { SharedState } from '../../types';
import {
  buildDialogueWindow,
  buildFactSheet,
  buildMemoryContext,
  DIALOGUE_WINDOW,
  IncidentMemorySync,
  MEMORY_CONTEXT_MAX_BYTES,
} from '../incidentMemory';

let n = 0;
const run = (s: SharedState, body: SharedActionBody, at = 1_000 + n) => reducer(s, { ...body, id: `a${n++}`, at } as SharedAction);

function caseState(): SharedState {
  let s = run(createInitialState(), { type: 'START', caseId: 'GH-1' }, 1_000);
  s = run(s, { type: 'ADD_FLAGS', flags: ['unconscious', 'suspected_head_injury', 'severe_bleeding'] });
  const steps = buildSteps(s.flags);
  s = run(s, { type: 'SET_STEPS', steps, index: 2 });
  for (let i = 0; i < 14; i++) {
    s = run(s, { type: 'ADD_MESSAGE', message: { id: `m${i}`, from: i % 2 ? 'bot' : 'bystander', kind: 'text', text: `line ${i}` } });
  }
  s = run(s, { type: 'ADD_TRANSCRIPT', entry: { speaker: 'emt', text: 'SpO2 90 BP 85 by 50' } });
  s = run(s, { type: 'SET_PENDING_VITALS', values: { spo2: 90, sbp: 85, dbp: 50 }, readback: 'x' });
  s = run(s, { type: 'CONFIRM_VITALS' });
  s = run(s, { type: 'SET_PENDING_VITALS', values: { rr: 33 }, readback: 'y' }); // pending - not a fact yet
  return s;
}

describe('incident memory', () => {
  it('keeps a 10-turn dialogue window across bystander, bot and EMT', () => {
    const w = buildDialogueWindow(caseState());
    expect(w).toHaveLength(DIALOGUE_WINDOW);
    expect(w[w.length - 1]).toMatchObject({ role: 'emt', text: 'SpO2 90 BP 85 by 50' });
    expect(w.every((t) => typeof t.ts === 'number')).toBe(true);
  });

  it('builds a clinical fact sheet from confirmed facts only', () => {
    const s = caseState();
    const f = buildFactSheet(s, 1_000 + 60_000);
    expect(f.flags.map((x) => x.id)).toEqual(['unconscious', 'suspected_head_injury', 'severe_bleeding']);
    expect(f.steps.completed.map((x) => x.id)).toEqual(['safety', 'head']);
    expect(f.steps.current?.id).toBe('spine');
    expect(f.steps.remaining.map((x) => x.id)).toEqual(['bleeding', 'water', 'breathing_check']);
    expect(f.vitals).toEqual({ spo2: 90, sbp: 85, dbp: 50 });
    expect(f.vitals.rr).toBeUndefined();
    expect(f.triage).toBe('RED');
    expect(f.erAlert.status).toBe('sent'); // head injury auto pre-alert from the reducer
    expect(f.gcs).toBeNull();
  });

  it('buildMemoryContext is compact JSON under the size cap', () => {
    const json = buildMemoryContext(caseState());
    expect(json.length).toBeLessThanOrEqual(MEMORY_CONTEXT_MAX_BYTES);
    expect(json).not.toMatch(/\n/);
    const parsed = JSON.parse(json);
    expect(parsed).toHaveProperty('dialogueWindow');
    expect(parsed).toHaveProperty('clinicalFactSheet.caseId', 'GH-1');
  });

  it('resets cleanly when a new case starts', () => {
    const store = new StoreCore(() => undefined);
    const sync = new IncidentMemorySync(store);
    store.dispatch({ type: 'START', caseId: 'GH-A' });
    store.dispatch({ type: 'ADD_FLAGS', flags: ['severe_bleeding'] });
    expect(sync.current()?.clinicalFactSheet.flags).toHaveLength(1);
    store.dispatch({ type: 'START', caseId: 'GH-B' });
    const m = sync.current()!;
    expect(m.caseId).toBe('GH-B');
    expect(m.clinicalFactSheet.flags).toHaveLength(0);
    expect(m.dialogueWindow).toHaveLength(0);
    store.dispatch({ type: 'RESET' });
    expect(sync.current()).toBeNull();
    sync.dispose();
  });
});
