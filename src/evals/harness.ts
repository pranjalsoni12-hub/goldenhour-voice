import { disabledAi } from '../ai/chatClient';
import { HubEngine } from '../engine/hubEngine';
import { BystanderEngine } from '../engine/bystanderEngine';
import { EmtEngine } from '../engine/emtEngine';
import { ErEngine } from '../engine/erEngine';
import { lineByKey, spokenLine } from '../logic/firstAid';
import type { SharedAction } from '../state/actions';
import { StoreCore } from '../state/storeCore';
import type { Dialect, SharedState, View } from '../types';
import { drainSandboxSpeech, type SandboxSpeech } from '../voice/audioSandbox';
import { diffStates, repliesBetween } from './trace';
import type { Check, Evidence, MetricName, Reply, TraceTurn } from './types';

/**
 * A self-contained incident world for one evaluation case: an ephemeral store (never touches
 * the live snapshot) and the REAL bystander, EMT and ER engines, with no AI and no road-noise
 * capture. Must run inside withAudioSandbox (the runner does this).
 */
export interface World {
  store: StoreCore;
  bystander: BystanderEngine;
  emt: EmtEngine;
  er: ErEngine;
  /** Doctor's Hub agent (4th agent). */
  hub: HubEngine;
  /** Semantic actions in the order they happened (raw action types + derived transitions). */
  fired: string[];
  /** EMT / ER assistant replies (dashboard transcript lines). */
  dashboardReplies: string[];
  state(): SharedState;
  /** Forget the actions so far (forbidden-action checks then judge only what follows). */
  resetActions(): void;
  /** Let pending microtasks and 0 ms timers (auto-listen, async speech) settle. */
  tick(ms?: number): Promise<void>;
  /** Turn-by-turn trace of every utterance the case fed the engines. */
  trace(): TraceTurn[];
  dispose(): void;
}

let worldSeq = 0;

/** Derived, human-meaningful action names for an applied action. */
export function describeAction(a: SharedAction, prev: SharedState, next: SharedState): string[] {
  const out: string[] = [a.type];
  if (prev.phase !== 'cpr' && next.phase === 'cpr') out.push('startCpr');
  if (a.type === 'ADD_MESSAGE' && a.message.kind === 'guide' && a.message.guide) out.push(`pushGuide:${a.message.guide}`);
  if (!prev.erAlert && next.erAlert && a.type !== 'SEND_ER_ALERT') out.push('SEND_ER_ALERT');
  if (prev.handoffAt === null && next.handoffAt !== null && a.type !== 'HANDOFF') out.push('HANDOFF');
  if (prev.destinationId !== next.destinationId && a.type !== 'DIVERT') out.push('DIVERT');
  return out;
}

export function createWorld(opts: { dialect?: Dialect; view?: View } = {}): World {
  const store = new StoreCore(() => undefined, `eval-${++worldSeq}`, { ephemeral: true });
  store.setLocal({ view: opts.view ?? 'bystander', dialect: opts.dialect ?? 'hi' });
  const bystander = new BystanderEngine(store, { ai: disabledAi, noiseGuard: null });
  const emt = new EmtEngine(store, { ai: disabledAi });
  const er = new ErEngine(store, { ai: disabledAi });
  const hub = new HubEngine(store, { ai: disabledAi });
  const fired: string[] = [];
  const dashboardReplies: string[] = [];
  let prev = store.getState();
  store.subscribe((a) => {
    const next = store.getState();
    fired.push(...describeAction(a, prev, next));
    if (a.type === 'ADD_TRANSCRIPT' && a.entry.speaker === 'bot') dashboardReplies.push(a.entry.text);
    prev = next;
  });
  drainSandboxSpeech(); // start every case with an empty speech log

  // Turn trace: each handleUtterance opens a turn; it closes (replies + state diff) at the next one.
  const turns: TraceTurn[] = [];
  let open: { turn: TraceTurn; before: SharedState } | null = null;
  const close = () => {
    if (!open) return;
    const after = store.getState();
    open.turn.replies = repliesBetween(open.before, after);
    open.turn.diff = diffStates(open.before, after);
    open = null;
  };
  const record = (engine: { handleUtterance(text: string, confidence?: number): void }, role: TraceTurn['role']) => {
    const original = engine.handleUtterance.bind(engine);
    engine.handleUtterance = (text: string, confidence?: number) => {
      close();
      const turn: TraceTurn = { index: turns.length, role, input: text, replies: [], diff: [] };
      turns.push(turn);
      open = { turn, before: store.getState() };
      original(text, confidence);
    };
  };
  record(bystander, 'bystander');
  record(emt, 'emt');
  record(er, 'er');

  return {
    store,
    bystander,
    emt,
    er,
    hub,
    fired,
    dashboardReplies,
    state: () => store.getState(),
    resetActions: () => {
      fired.length = 0;
    },
    tick: (ms = 0) => new Promise((r) => setTimeout(r, ms)),
    trace: () => {
      close();
      return turns.map((t) => ({ ...t, replies: [...t.replies], diff: [...t.diff] }));
    },
    dispose: () => {
      bystander.dispose();
      emt.dispose();
      er.dispose();
      hub.dispose();
    },
  };
}

/** Bystander bot bubbles as replies: screen text + the exact line handed to the voice. */
export function bystanderReplies(s: SharedState, dialect: Dialect): Reply[] {
  return s.messages
    .filter((m) => m.from === 'bot' && m.kind === 'text' && m.text)
    .map((m) => {
      const line = m.lineKey ? lineByKey(m.lineKey) : undefined;
      return { role: 'bystander' as const, text: m.text!, spoken: line ? spokenLine(line, dialect).dev : m.text! };
    });
}

export interface Outcome {
  actualOutput: string;
  expectedActions?: string[];
  forbiddenActions?: string[];
  checks: Partial<Record<MetricName, Check[]>>;
  /** Extra replies produced outside the world (pure-function cases). */
  replies?: Reply[];
  /** Conversation for cases without a world (e.g. a replayed recorded session). */
  trace?: TraceTurn[];
  speech?: SandboxSpeech[];
}

/** Collect the world's evidence (replies, spoken lines, actions) plus the case's own checks. */
export function evidenceFrom(w: World | null, o: Outcome, dialect: Dialect = 'hi'): Evidence {
  const speech = [...(w ? drainSandboxSpeech() : []), ...(o.speech ?? [])];
  const replies: Reply[] = [
    ...(w ? bystanderReplies(w.state(), dialect) : []),
    ...(w ? w.dashboardReplies.map((t) => ({ role: 'emt' as const, text: t, spoken: t })) : []),
    ...(o.replies ?? []),
  ];
  return {
    replies,
    speech,
    actionsFired: w ? [...w.fired] : [],
    expectedActions: o.expectedActions ?? [],
    forbiddenActions: o.forbiddenActions ?? [],
    checks: o.checks,
  };
}

/** Walk the steps with "Ho gaya" until the breathing check, then answer "saans chal rahi hai". */
export function advanceToMonitoring(w: World): void {
  for (let i = 0; i < 10; i++) {
    const s = w.state();
    if (s.phase !== 'steps' || s.steps[s.stepIndex]?.id === 'breathing_check') break;
    w.bystander.handleUtterance('Ho gaya', 0.9);
  }
  w.bystander.handleUtterance('Haan, saans chal rahi hai', 0.9);
}

/** Bot bubble texts (romanised screen text), oldest first. */
export const botTexts = (s: SharedState) => s.messages.filter((m) => m.from === 'bot').map((m) => m.text ?? '');
export const lastBot = (s: SharedState) => {
  const t = botTexts(s);
  return t[t.length - 1] ?? '';
};
/** Dashboard assistant's latest reply. */
export const lastDashboard = (w: World) => w.dashboardReplies[w.dashboardReplies.length - 1] ?? '';
export const countOf = (list: readonly string[], item: string) => list.filter((x) => x === item).length;
