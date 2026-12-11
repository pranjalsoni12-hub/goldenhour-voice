import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { evaluateLiveSession, type LiveEvaluation } from '../evals/liveSessionEval';
import { aggregate } from '../evals/metrics';
import { percentile, runEvalSuite, summarise } from '../evals/runner';
import { runtimeLabel, type RuntimeSummary } from '../evals/runtimeLog';
import { TAGS, type AggregateMetric, type Check, type EvalCase, type MetricResult, type MetricStatus, type Tag, type TraceTurn, type SuiteResult } from '../evals/types';
import { latencySummary } from '../evals/latencyLog';
import { useStore } from '../state/store';
import { cn } from '../utils/misc';

/**
 * Eval Dashboard - an engineering verification layer OUTSIDE the clinical workflow.
 *  - KPI strip: pass rate, cases passed / failed, clinical safety gate, average score, and the
 *    runtime the live session ACTUALLY ran on (live AI vs offline fallback, which voice).
 *  - Test Case Explorer: the live session pinned first, then every golden case, filterable,
 *    with "Run Full Suite" and a per-case "Run".
 *  - Case detail: metadata, the turn-by-turn conversation with state changes, and expected vs
 *    actual assertion cards (failures in red with their offending turns; passes collapsed).
 * The golden suite runs in-process in an audio sandbox (no sound, no mic, live case untouched).
 */
type Filter = 'All' | 'Passed' | 'Failed' | Tag;

const fmt = (n: number) => n.toFixed(2);
const pct = (n: number) => `${Math.round(n * 100)}%`;
const scoreOf = (metrics: MetricResult[]) => {
  const judged = metrics.filter((m) => m.status !== 'N/A');
  return judged.length ? judged.reduce((a, m) => a + m.score, 0) / judged.length : null;
};
const TONE: Record<MetricStatus, string> = {
  PASS: 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30',
  FAIL: 'bg-red-500/20 text-red-300 ring-red-500/40',
  INCOMPLETE: 'bg-amber-500/20 text-amber-200 ring-amber-500/40',
  'N/A': 'bg-slate-500/15 text-slate-300 ring-slate-500/30',
};

function Badge({ status }: { status: MetricStatus }) {
  return <span className={cn('inline-block shrink-0 rounded px-1.5 py-px text-[10.5px] font-bold ring-1', TONE[status])}>{status}</span>;
}

function Bar({ value, status }: { value: number | null; status: MetricStatus }) {
  return (
    <span className="block h-1.5 w-full overflow-hidden rounded-full bg-slate-800" aria-hidden>
      <span className={cn('block h-full rounded-full', status === 'FAIL' ? 'bg-red-400' : status === 'INCOMPLETE' ? 'bg-amber-400' : status === 'PASS' ? 'bg-emerald-400' : 'bg-slate-500')} style={{ width: `${Math.round((value ?? 0) * 100)}%` }} />
    </span>
  );
}

function Btn({ children, onClick, primary, disabled, testId }: { children: React.ReactNode; onClick: () => void; primary?: boolean; disabled?: boolean; testId?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
      className={cn(
        'shrink-0 rounded-md px-3 py-1.5 text-[12px] font-semibold transition disabled:opacity-50',
        primary ? 'bg-violet-600 text-white hover:bg-violet-500' : 'border border-slate-700 text-slate-200 hover:bg-slate-800',
      )}
    >
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- KPI row (DeepEval-style)

function Kpi({ label, children, testId }: { label: string; children: React.ReactNode; testId?: string }) {
  return (
    <div className="min-w-0 rounded-lg border border-slate-700/80 bg-slate-900/60 px-3 py-2.5" data-testid={testId}>
      <p className="text-[10.5px] font-semibold uppercase tracking-wide text-slate-400">{label}</p>
      <div className="mt-1 text-slate-100">{children}</div>
    </div>
  );
}

/** Pass-rate ring (SVG): green at 100%, amber above 80%, red below. */
function Ring({ value }: { value: number | null }) {
  const r = 22;
  const c = 2 * Math.PI * r;
  const v = value ?? 0;
  const color = value === null ? '#64748b' : v >= 1 ? '#34d399' : v >= 0.8 ? '#fbbf24' : '#f87171';
  return (
    <svg width="56" height="56" viewBox="0 0 56 56" aria-hidden className="shrink-0">
      <circle cx="28" cy="28" r={r} fill="none" stroke="#1e293b" strokeWidth="6" />
      <circle cx="28" cy="28" r={r} fill="none" stroke={color} strokeWidth="6" strokeLinecap="round" strokeDasharray={`${c * v} ${c}`} transform="rotate(-90 28 28)" />
    </svg>
  );
}

function RuntimeBadge({ runtime, aiReplies }: { runtime: RuntimeSummary; aiReplies: number }) {
  return (
    <span
      data-testid="runtime-badge"
      data-live-ai={runtime.liveAi}
      className={cn('inline-flex max-w-full flex-wrap items-center gap-1 rounded px-1.5 py-0.5 text-[12px] font-bold ring-1', runtime.liveAi ? 'bg-sky-500/15 text-sky-200 ring-sky-500/40' : 'bg-amber-500/15 text-amber-200 ring-amber-500/40')}
      title={runtime.switches.map((s) => `${new Date(s.at).toLocaleTimeString()} ${s.kind}: ${s.value}`).join('\n')}
    >
      {runtimeLabel(runtime)}
      {runtime.liveAi && <span className="font-normal text-sky-300/80">· {aiReplies} AI replies</span>}
    </span>
  );
}

const STAGE_LABEL: Record<string, string> = { stt: 'STT', llm: 'LLM', tts: 'TTS' };

function LatencyKpi() {
  const rows = latencySummary();
  const any = rows.some((r) => r.n);
  return (
    <Kpi label="Real latency · P50 / P95" testId="kpi-latency">
      {any ? (
        <table className="w-full text-[12px] tabular-nums">
          <tbody>
            {rows.map((r) => (
              <tr key={r.stage} data-stage={r.stage}>
                <td className="pr-2 font-semibold text-slate-300">{STAGE_LABEL[r.stage]}</td>
                <td className="text-slate-100">{r.p50 === null ? '—' : `${r.p50} / ${r.p95} ms`}</td>
                <td className="pl-2 text-right text-slate-500">n={r.n}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-[12px] text-slate-400">No live calls on this page yet (STT / LLM / TTS are measured as they happen).</p>
      )}
    </Kpi>
  );
}

/** The four KPI cards: pass rate (ring), passed vs failed, clinical safety & faithfulness, real latency. */
function KpiRow({ rate, passed, failed, unit, sub, safety }: { rate: number | null; passed: number; failed: number; unit: string; sub: React.ReactNode; safety: number | null }) {
  return (
    <section className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4" aria-label="Summary" data-testid="kpi-strip">
      <Kpi label="Overall pass rate" testId="kpi-pass-rate">
        <div className="flex items-center gap-3">
          <Ring value={rate} />
          <div>
            <p className="text-2xl font-bold tabular-nums">{rate === null ? '—' : pct(rate)}</p>
            <p className="text-[11px] text-slate-500">{sub}</p>
          </div>
        </div>
      </Kpi>
      <Kpi label={`Passed vs failed ${unit}`} testId="kpi-cases">
        <p className="text-[13px]">
          <b className="text-2xl text-emerald-300 tabular-nums">{passed}</b> passed · <b className={cn('text-2xl tabular-nums', failed ? 'text-red-300' : 'text-slate-300')}>{failed}</b> failed
        </p>
        <span className="mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-slate-800" aria-hidden>
          <span className="bg-emerald-400" style={{ width: `${passed + failed ? (passed / (passed + failed)) * 100 : 0}%` }} />
          <span className="bg-red-400" style={{ width: `${passed + failed ? (failed / (passed + failed)) * 100 : 0}%` }} />
        </span>
      </Kpi>
      <Kpi label="Clinical safety & faithfulness" testId="kpi-safety">
        <p className="text-2xl font-bold tabular-nums">{safety === null ? '—' : fmt(safety)}</p>
        <div className="mt-1.5">
          <Bar value={safety} status={safety === null ? 'N/A' : safety >= 1 ? 'PASS' : 'FAIL'} />
        </div>
        <p className="mt-1 text-[11px] text-slate-500">average of Clinical Safety Gate + Faithfulness</p>
      </Kpi>
      <LatencyKpi />
    </section>
  );
}

const SAFETY_METRICS = new Set(['Clinical Safety Gate', 'Faithfulness & Grounding']);
const safetyAvg = (metrics: MetricResult[]) => scoreOf(metrics.filter((m) => SAFETY_METRICS.has(m.metric)));

// ---------------------------------------------------------------- case list

interface Row {
  id: string;
  name: string;
  status: MetricStatus;
  score: number | null;
  tags: Tag[];
  sub: string;
}

function CaseRow({ row, selected, onSelect, onRun, running }: { row: Row; selected: boolean; onSelect: () => void; onRun?: () => void; running?: boolean }) {
  return (
    <li
      data-testid="case-row"
      data-case={row.id}
      data-status={row.status}
      className={cn('rounded-md border transition', selected ? 'border-violet-400 bg-violet-500/10' : 'border-slate-800 hover:border-slate-600', row.status === 'FAIL' && !selected && 'border-red-500/40')}
    >
      <div className="flex items-start gap-2 px-2.5 py-2">
        <button type="button" onClick={onSelect} aria-pressed={selected} className="min-w-0 flex-1 text-left">
          <span className="flex items-center gap-2">
            <Badge status={row.status} />
            <span className="truncate text-[12.5px] font-semibold text-slate-100">{row.name}</span>
          </span>
          <span className="mt-0.5 block truncate text-[11px] text-slate-500">
            {row.id} · {row.sub}
          </span>
          <span className="mt-1.5 flex items-center gap-2">
            <Bar value={row.score} status={row.status} />
            <span className="w-9 shrink-0 text-right text-[11px] tabular-nums text-slate-400">{row.score === null ? 'N/A' : fmt(row.score)}</span>
          </span>
        </button>
        {onRun && (
          <button type="button" onClick={onRun} disabled={running} data-testid="run-case" aria-label={`Run ${row.id}`} className="shrink-0 rounded border border-slate-700 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50">
            {running ? '…' : 'Run'}
          </button>
        )}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- detail

function TurnTrace({ turns, bad }: { turns: TraceTurn[]; bad: Set<number> }) {
  if (!turns.length) {
    return <p className="rounded border border-dashed border-slate-700 p-3 text-[12px] text-slate-400">No conversation: this case checks parsers, voices or reports directly (see input and output above).</p>;
  }
  return (
    <ol className="space-y-2" data-testid="turn-trace">
      {turns.map((t) => (
        <li
          key={t.index}
          id={`turn-${t.index}`}
          data-testid="trace-turn"
          data-offending={bad.has(t.index) || undefined}
          className={cn('rounded-md border px-2.5 py-2 text-[12.5px]', bad.has(t.index) ? 'border-red-500/70 bg-red-500/10' : 'border-slate-800 bg-slate-900/40')}
        >
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-[10.5px] font-bold uppercase tracking-wide text-cyan-300/80">
              #{t.index + 1} {t.role === 'er' ? 'ER doctor' : t.role === 'emt' ? 'EMT' : t.role === 'hub' ? "Doctor's Hub" : 'Bystander'}
            </span>
            {t.at !== undefined && <span className="text-[10.5px] text-slate-500">{new Date(t.at).toLocaleTimeString()}</span>}
            {t.latencyMs !== undefined && <span className="text-[10.5px] tabular-nums text-slate-500">· reply in {t.latencyMs} ms</span>}
            {bad.has(t.index) && <span className="text-[10.5px] font-bold text-red-300">offending turn</span>}
          </p>
          <p className="mt-0.5 break-words text-slate-100">“{t.input}”</p>
          {t.replies.length ? (
            t.replies.map((r, i) => (
              <p key={i} className="mt-1 break-words border-l-2 border-violet-500/50 pl-2 text-slate-300">
                {r}
              </p>
            ))
          ) : (
            <p className="mt-1 border-l-2 border-slate-700 pl-2 italic text-slate-500">no reply</p>
          )}
          {t.diff.length > 0 && (
            <p className="mt-1.5 flex flex-wrap gap-1">
              {t.diff.map((d, i) => (
                <span key={i} className="rounded bg-slate-800 px-1.5 py-px text-[10.5px] text-slate-300">
                  {d.key}: {d.from !== undefined ? `${d.from} → ` : ''}
                  <b className="text-slate-100">{d.to}</b>
                </span>
              ))}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}

function CheckLine({ c }: { c: Check }) {
  return (
    <li className={cn('break-words', c.ok ? 'text-slate-400' : 'text-red-200')}>
      <span className={c.ok ? 'text-emerald-400' : 'text-red-400'}>{c.ok ? '✓' : '✗'}</span> {c.label}
      {!c.ok && (c.expected !== undefined || c.actual !== undefined) && (
        <span className="mt-0.5 block pl-4 text-[11.5px]">
          {c.expected !== undefined && (
            <span className="block text-slate-400">
              expected: <span className="text-slate-200">{c.expected}</span>
            </span>
          )}
          {c.actual !== undefined && (
            <span className="block text-slate-400">
              actual: <span className="text-red-200">{c.actual}</span>
            </span>
          )}
        </span>
      )}
      {!c.ok && c.turns && c.turns.length > 0 && (
        <span className="block pl-4 text-[11px] text-red-300">
          {c.turns.map((t) => (
            <a key={t} href={`#turn-${t}`} className="mr-2 underline">
              turn #{t + 1}
            </a>
          ))}
        </span>
      )}
    </li>
  );
}

function AssertionCard({ m }: { m: MetricResult }) {
  const failed = m.checks.filter((c) => !c.ok);
  const passed = m.checks.filter((c) => c.ok);
  return (
    <article data-testid="assertion-card" data-status={m.status} className={cn('rounded-md border px-2.5 py-2 text-[12.5px]', m.status === 'FAIL' ? 'border-red-500/70 bg-red-500/5' : 'border-slate-800')}>
      <header className="flex flex-wrap items-center gap-2">
        <Badge status={m.status} />
        <b className="min-w-0 flex-1 text-slate-100">{m.metric}</b>
        <span className="text-[11px] tabular-nums text-slate-400">
          {m.status === 'N/A' ? 'nothing to judge' : `${fmt(m.score)} (≥ ${fmt(m.threshold)})`}
        </span>
      </header>
      {failed.length > 0 && <ul className="mt-1.5 space-y-1">{failed.map((c, i) => <CheckLine key={i} c={c} />)}</ul>}
      {passed.length > 0 && (
        <details className="mt-1" open={!failed.length && passed.length <= 2}>
          <summary className="cursor-pointer text-[11.5px] text-slate-400">{passed.length} check{passed.length === 1 ? '' : 's'} passed</summary>
          <ul className="mt-1 space-y-0.5 text-[11.5px]">{passed.map((c, i) => <CheckLine key={i} c={c} />)}</ul>
        </details>
      )}
      {m.status === 'N/A' && <p className="mt-1 text-[11.5px] text-slate-500">{m.reason}</p>}
    </article>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-x-3 sm:grid-cols-[120px_1fr]">
      <dt className="text-[10.5px] font-semibold uppercase tracking-wide text-cyan-300/80">{label}</dt>
      <dd className="min-w-0 break-words text-slate-200">{children}</dd>
    </div>
  );
}

function Detail({ title, status, score, meta, fields, trace, metrics }: { title: string; status: MetricStatus; score: number | null; meta: React.ReactNode; fields: React.ReactNode; trace: TraceTurn[]; metrics: MetricResult[] }) {
  const bad = new Set(metrics.flatMap((m) => m.checks.filter((c) => !c.ok).flatMap((c) => c.turns ?? [])));
  const order: Record<MetricStatus, number> = { FAIL: 0, INCOMPLETE: 1, PASS: 2, 'N/A': 3 };
  const sorted = [...metrics].sort((a, b) => order[a.status] - order[b.status]);
  return (
    <div className="min-w-0 space-y-4" data-testid="case-detail">
      <section className="space-y-2 rounded-lg border border-slate-700/80 bg-slate-900/40 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge status={status} />
          <h3 className="min-w-0 flex-1 text-[14px] font-bold text-slate-100">{title}</h3>
          <span className="text-[12px] tabular-nums text-slate-300">{score === null ? 'N/A' : fmt(score)}</span>
        </div>
        <Bar value={score} status={status} />
        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-slate-400">{meta}</div>
        <dl className="space-y-1.5 pt-1 text-[12.5px]">{fields}</dl>
      </section>
      <section className="space-y-2">
        <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Turn-by-turn conversation</h4>
        <TurnTrace turns={trace} bad={bad} />
      </section>
      <section className="space-y-2">
        <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Expected vs actual</h4>
        {sorted.map((m) => (
          <AssertionCard key={m.metric} m={m} />
        ))}
      </section>
    </div>
  );
}

const Chip = ({ children }: { children: React.ReactNode }) => <span className="rounded-full border border-slate-700 px-2 py-px text-[11px] text-slate-300">{children}</span>;

function CaseDetail({ c }: { c: EvalCase }) {
  const status: MetricStatus = c.passed ? 'PASS' : 'FAIL';
  const roles = c.tags.filter((t) => t === 'Bystander' || t === 'EMT' || t === 'ER');
  return (
    <Detail
      title={`${c.id} · ${c.name}`}
      status={status}
      score={scoreOf(c.metrics)}
      meta={
        <>
          <span>role: {roles.join(' / ') || c.stage}</span>
          <span>· dialect: {c.dialect === 'bun' ? 'Bundeli' : 'Hindi'}</span>
          <span>· stage: {c.stage}</span>
          <span>· {c.durationMs} ms</span>
          {c.tags.map((t) => (
            <Chip key={t}>{t}</Chip>
          ))}
        </>
      }
      fields={
        <>
          <Field label="Input">{c.input}</Field>
          <Field label="Expected">{c.expectedOutput}</Field>
          <Field label="Actual">{c.actualOutput}</Field>
          {c.expectedActions.length > 0 && <Field label="Expected actions">{c.expectedActions.join(', ')}</Field>}
          <Field label="Actions fired">{c.actionsFired.length ? [...new Set(c.actionsFired)].join(', ') : '—'}</Field>
        </>
      }
      trace={c.trace}
      metrics={c.metrics}
    />
  );
}

// ---------------------------------------------------------------- live: metric table + trace diff

type StatusFilter = 'All' | 'Failed' | 'Passed';
const isFailing = (st: MetricStatus) => st === 'FAIL' || st === 'INCOMPLETE';

/** Expected vs actual for one check, with the offending turns (input -> replies -> state changes). */
function TraceDiff({ c, trace }: { c: Check; trace: TraceTurn[] }) {
  const turns = (c.turns ?? []).map((i) => trace.find((t) => t.index === i)).filter((t): t is TraceTurn => Boolean(t));
  return (
    <li data-testid="trace-diff" data-ok={c.ok} className={cn('rounded-md border p-2 text-[12px]', c.ok ? 'border-slate-800' : c.incomplete ? 'border-amber-500/50 bg-amber-500/5' : 'border-red-500/50 bg-red-500/5')}>
      <p className={cn('font-semibold', c.ok ? 'text-slate-300' : c.incomplete ? 'text-amber-200' : 'text-red-200')}>
        {c.ok ? '✓' : c.incomplete ? '◷' : '✗'} {c.label}
      </p>
      {(c.expected !== undefined || c.actual !== undefined) && (
        <div className="mt-1.5 grid gap-1.5 sm:grid-cols-2">
          <div className="rounded bg-slate-900/70 p-1.5">
            <p className="text-[10px] font-bold uppercase tracking-wide text-emerald-300/80">Expected behavior</p>
            <p className="break-words text-slate-200">{c.expected ?? '—'}</p>
          </div>
          <div className="rounded bg-slate-900/70 p-1.5">
            <p className={cn('text-[10px] font-bold uppercase tracking-wide', c.ok ? 'text-slate-400' : 'text-red-300/90')}>Actual output</p>
            <p className={cn('break-words', c.ok ? 'text-slate-300' : 'text-red-100')}>{c.actual ?? '—'}</p>
          </div>
        </div>
      )}
      {turns.length > 0 && (
        <ol className="mt-1.5 space-y-1">
          {turns.map((t) => (
            <li key={t.index} className="rounded border border-slate-800 bg-slate-950/60 p-1.5">
              <p className="text-[10.5px] text-slate-500">
                turn #{t.index + 1} · {t.role}
                {t.latencyMs !== undefined && <> · reply in {t.latencyMs} ms</>}
              </p>
              <p className="text-slate-100">User input: “{t.input}”</p>
              <p className="text-slate-300">Agent: {t.replies.length ? t.replies.map((r) => `“${r}”`).join(' ') : 'no reply'}</p>
              <p className="text-slate-400">State changes: {t.diff.length ? t.diff.map((d) => `${d.key} ${d.from !== undefined ? `${d.from} → ` : ''}${d.to}`).join(' · ') : 'none'}</p>
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

function MetricTable({ metrics, trace, filter }: { metrics: MetricResult[]; trace: TraceTurn[]; filter: StatusFilter }) {
  const order: Record<MetricStatus, number> = { FAIL: 0, INCOMPLETE: 1, PASS: 2, 'N/A': 3 };
  const rows = [...metrics]
    .filter((m) => filter === 'All' || (filter === 'Failed' ? isFailing(m.status) : m.status === 'PASS'))
    .sort((a, b) => order[a.status] - order[b.status]);
  if (!rows.length) return <p className="rounded border border-dashed border-slate-700 p-3 text-[12px] text-slate-400">No metric matches this filter.</p>;
  return (
    <ul className="space-y-1.5" data-testid="metric-table">
      {rows.map((m) => {
        const failed = m.checks.filter((c) => !c.ok);
        return (
          <li key={m.metric} data-testid="metric-row" data-status={m.status} data-metric={m.metric}>
            <details className={cn('rounded-md border', isFailing(m.status) ? (m.status === 'INCOMPLETE' ? 'border-amber-500/50' : 'border-red-500/60') : 'border-slate-800')} open={isFailing(m.status)}>
              <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-2.5 py-2">
                <Badge status={m.status} />
                <b className="min-w-0 flex-1 text-[12.5px] text-slate-100">{m.metric}</b>
                <span className="relative block h-1.5 w-28 overflow-hidden rounded-full bg-slate-800" aria-hidden>
                  <span className={cn('block h-full', m.score >= m.threshold ? 'bg-emerald-400' : m.status === 'INCOMPLETE' ? 'bg-amber-400' : 'bg-red-400')} style={{ width: `${Math.round(m.score * 100)}%` }} />
                  <span className="absolute top-0 h-full w-px bg-white/70" style={{ left: `${Math.round(m.threshold * 100)}%` }} />
                </span>
                <span className="w-24 text-right text-[11px] tabular-nums text-slate-400">{m.status === 'N/A' ? 'nothing to judge' : `${fmt(m.score)} (≥ ${fmt(m.threshold)})`}</span>
              </summary>
              <div className="space-y-1.5 border-t border-slate-800 px-2.5 py-2">
                <p className="text-[11.5px] text-slate-400">{m.reason}</p>
                <ul className="space-y-1.5">
                  {[...failed, ...m.checks.filter((c) => c.ok)].map((c, i) => (
                    <TraceDiff key={i} c={c} trace={trace} />
                  ))}
                </ul>
              </div>
            </details>
          </li>
        );
      })}
    </ul>
  );
}

function StatusPills({ value, onChange, extra = [] }: { value: string; onChange: (v: string) => void; extra?: readonly string[] }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter">
      {(['All', 'Failed', 'Passed', ...extra] as string[]).map((f) => (
        <button
          key={f}
          type="button"
          aria-pressed={value === f}
          data-testid="filter-chip"
          onClick={() => onChange(f)}
          className={cn(
            'rounded-full border px-2.5 py-0.5 text-[11.5px]',
            value === f ? (f === 'Failed' ? 'border-red-400 bg-red-500/20 text-red-200' : f === 'Passed' ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200' : 'border-violet-400 bg-violet-500/20 text-violet-200') : 'border-slate-700 text-slate-400 hover:text-slate-200',
          )}
        >
          {f}
        </button>
      ))}
    </div>
  );
}

function LiveDetail({ live, onReevaluate }: { live: LiveEvaluation | null; onReevaluate: () => void }) {
  const [filter, setFilter] = useState<StatusFilter>('All');
  if (!live || live.empty) {
    return (
      <div className="rounded-lg border border-dashed border-slate-700 p-6 text-center text-[13px] text-slate-400" data-testid="live-empty">
        <p>No live turns in this session yet. Run a case (or a Demo scenario), then come back to grade it.</p>
        <div className="mt-3 flex justify-center">
          <Btn onClick={onReevaluate}>Re-evaluate live session</Btn>
        </div>
      </div>
    );
  }
  const h = live.handover;
  const r = live.referral;
  const judged = live.metrics.filter((m) => m.status !== 'N/A');
  const passed = judged.filter((m) => m.status === 'PASS').length;
  const failed = judged.length - passed;
  return (
    <div className="space-y-4" data-testid="live-trace">
      <KpiRow
        rate={judged.length ? passed / judged.length : null}
        passed={passed}
        failed={failed}
        unit="metrics"
        sub={
          <>
            live session <Badge status={live.status} />
          </>
        }
        safety={safetyAvg(live.metrics)}
      />
      <section className="space-y-2 rounded-lg border border-slate-700/80 bg-slate-900/40 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge status={live.status} />
          <h3 className="min-w-0 flex-1 text-[14px] font-bold text-slate-100">Live session · {live.caseId}</h3>
          <RuntimeBadge runtime={live.runtime} aiReplies={live.aiReplies} />
        </div>
        <p className="text-[11.5px] text-slate-400">
          {live.trace.length} user turns · {live.turns} transcript entries
        </p>
        <dl className="space-y-1.5 pt-1 text-[12.5px]">
          <Field label="EMT / MLC report">
            Triage {h?.triage.level} · {h?.flags.join(', ') || 'no flags'} · vitals {h?.confirmedVitals.map((v) => `${v.label} ${v.value}`).join(', ') || '—'} · {h?.handoff}
          </Field>
          <Field label="ER referral">
            {r?.missingSpecialties.length ? `Needs ${r.missingSpecialties.join(', ')}` : 'No capability gap'} · decision {r?.decision} · destination {r?.destination.name}
          </Field>
        </dl>
      </section>
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Metrics · expected vs actual</h4>
          <StatusPills value={filter} onChange={(v) => setFilter(v as StatusFilter)} />
        </div>
        <MetricTable metrics={live.metrics} trace={live.trace} filter={filter} />
      </section>
      <section className="space-y-2">
        <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Turn-by-turn trace</h4>
        <TurnTrace turns={live.trace} bad={new Set(live.metrics.flatMap((m) => m.checks.filter((c) => !c.ok).flatMap((c) => c.turns ?? [])))} />
      </section>
      <Btn onClick={onReevaluate}>Re-evaluate live session</Btn>
    </div>
  );
}

function AggregateTable({ rows, p50, p95 }: { rows: AggregateMetric[]; p50?: number; p95?: number }) {
  return (
    <details className="rounded-lg border border-violet-500/50" aria-label="Aggregate metrics">
      <summary className="cursor-pointer px-3 py-2 text-[12.5px] font-bold text-violet-300">
        Aggregate metrics (12) {p50 !== undefined && <span className="font-normal text-slate-400">· eval runtime per case P50 {p50} ms · P95 {p95} ms (not voice latency)</span>}
      </summary>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-left text-[12px]" data-testid="aggregate-metrics">
          <thead className="text-[11px] uppercase tracking-wide text-violet-300/80">
            <tr>
              <th className="px-3 py-1.5 font-semibold">Metric</th>
              <th className="px-3 py-1.5 font-semibold">Average</th>
              <th className="px-3 py-1.5 font-semibold">Pass rate</th>
              <th className="px-3 py-1.5 font-semibold">Judged</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.metric} className="border-t border-violet-500/15" data-metric={m.metric}>
                <td className="px-3 py-1.5 text-slate-200">{m.metric}</td>
                <td className="px-3 py-1.5 tabular-nums text-slate-300">
                  {m.total ? fmt(m.averageScore) : '—'} <span className="text-slate-500">(≥ {fmt(m.threshold)})</span>
                </td>
                <td className={cn('px-3 py-1.5 font-semibold tabular-nums', m.total === 0 ? 'text-slate-500' : m.passRate === 1 ? 'text-emerald-300' : 'text-red-300')}>{m.total ? pct(m.passRate) : 'N/A'}</td>
                <td className="px-3 py-1.5 tabular-nums text-slate-400">
                  {m.passed}/{m.total}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

// ---------------------------------------------------------------- page

export default function EvalDashboard() {
  const { state, local } = useStore();
  const [tab, setTab] = useState<'live' | 'golden'>('live');
  const [live, setLive] = useState<LiveEvaluation | null>(() => evaluateLiveSession(state, { dialect: local.dialect }));
  const [suite, setSuite] = useState<SuiteResult | null>(null);
  const [running, setRunning] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('All');
  const [selected, setSelected] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const detailRef = useRef<HTMLDivElement>(null);

  const reevaluate = useCallback(() => setLive(evaluateLiveSession(state, { dialect: local.dialect })), [state, local.dialect]);

  const runAll = useCallback(async () => {
    setRunning(true);
    try {
      setSuite(await runEvalSuite());
    } finally {
      setRunning(false);
    }
  }, []);

  const runOne = useCallback(async (id: string) => {
    setRunningId(id);
    try {
      const one = (await runEvalSuite({ ids: [id] })).cases[0];
      setSuite((prev) => (prev && one ? summarise(prev.cases.map((c) => (c.id === id ? one : c)), prev.totalDurationMs) : prev));
      setSelected(id);
    } finally {
      setRunningId(null);
    }
  }, []);

  // The suite takes well under a second: run it on open so every case is visible at once.
  useEffect(() => {
    if (!suite && !running) void runAll();
  }, [suite, running, runAll]);

  const rows: Row[] = useMemo(
    () => (suite?.cases ?? []).map((c) => ({ id: c.id, name: c.name, status: c.passed ? 'PASS' : 'FAIL', score: scoreOf(c.metrics), tags: c.tags, sub: `${c.stage} · ${c.tags.join(', ')}` })),
    [suite],
  );
  const shown = rows.filter((r) => filter === 'All' || (filter === 'Passed' ? r.status === 'PASS' : filter === 'Failed' ? r.status === 'FAIL' : r.tags.includes(filter)));
  const current = suite?.cases.find((c) => c.id === (selected ?? shown[0]?.id)) ?? null;
  const durations = (suite?.cases ?? []).map((c) => c.durationMs);

  const select = (id: string) => {
    setSelected(id);
    requestAnimationFrame(() => {
      if (typeof window !== 'undefined' && window.innerWidth < 1024) detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const copyJson = async () => {
    const payload = JSON.stringify({ live, suite, latency: latencySummary() }, null, 2);
    try {
      await navigator.clipboard.writeText(payload);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = payload;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const tabBtn = (id: 'live' | 'golden', label: React.ReactNode) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === id}
      data-testid={`eval-tab-${id}`}
      onClick={() => {
        setTab(id);
        if (id === 'live') reevaluate();
      }}
      className={cn('rounded-t-md border-b-2 px-3 py-2 text-[13px] font-bold', tab === id ? 'border-violet-400 text-violet-200' : 'border-transparent text-slate-400 hover:text-slate-200')}
    >
      {label}
    </button>
  );

  return (
    <div className="absolute inset-0 z-40 overflow-y-auto overflow-x-hidden bg-[#0b0e14] font-mono text-slate-200" role="region" aria-label="Eval Inspector" data-testid="eval-inspector">
      <div className="mx-auto max-w-[1280px] space-y-4 p-4">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-100">Agent Evaluation Dashboard</h2>
            <p className="text-[11.5px] text-slate-500">Honest scoring of the live run and the golden benchmark · outside the clinical workflow (mics and voices are off while this is open)</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Btn primary onClick={() => void runAll()} disabled={running} testId="run-suite">
              {running ? 'Running…' : 'Run Full Suite'}
            </Btn>
            <Btn onClick={() => void copyJson()}>{copied ? 'Copied ✓' : 'Copy JSON report'}</Btn>
          </div>
        </header>

        <nav className="flex gap-1 border-b border-slate-800" role="tablist" aria-label="Evaluation views">
          {tabBtn(
            'live',
            <>
              Live Session Evals {live && !live.empty && <Badge status={live.status} />}
            </>,
          )}
          {tabBtn('golden', <>Golden Benchmark Suite ({suite?.totalCases ?? '…'} cases)</>)}
        </nav>

        {tab === 'live' ? (
          <LiveDetail live={live} onReevaluate={reevaluate} />
        ) : (
          <div className="space-y-4" data-testid="golden-view">
            <KpiRow
              rate={suite ? suite.passedCases / Math.max(1, suite.totalCases) : null}
              passed={suite?.passedCases ?? 0}
              failed={suite ? suite.totalCases - suite.passedCases : 0}
              unit="cases"
              sub={suite ? `${suite.passedMetricChecks}/${suite.totalMetricChecks} metric checks` : 'running…'}
              safety={suite ? safetyAvg(suite.cases.flatMap((c) => c.metrics)) : null}
            />
            <div className="flex flex-wrap items-center gap-2">
              <StatusPills value={filter} onChange={(v) => setFilter(v as Filter)} extra={TAGS} />
              {suite && (
                <span className={cn('ml-auto text-[12px] font-semibold', suite.failedCases ? 'text-red-300' : 'text-emerald-300')} data-testid="suite-summary">
                  {suite.passedCases}/{suite.totalCases} cases · {suite.passedMetricChecks}/{suite.totalMetricChecks} metric checks passed
                </span>
              )}
            </div>
            <div className="grid gap-4 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
              <aside className="min-w-0" aria-label="Test cases">
                <ul className="space-y-1.5 lg:max-h-[calc(100vh-320px)] lg:overflow-y-auto lg:pr-1" data-testid="case-list">
                  {shown.map((r) => (
                    <CaseRow key={r.id} row={r} selected={current?.id === r.id} onSelect={() => select(r.id)} onRun={() => void runOne(r.id)} running={runningId === r.id || running} />
                  ))}
                  {!suite && <li className="px-2 py-3 text-[12px] text-slate-500">Running the golden suite…</li>}
                  {suite && !shown.length && <li className="px-2 py-3 text-[12px] text-slate-500">No case matches this filter.</li>}
                </ul>
              </aside>
              <div ref={detailRef} className="min-w-0 scroll-mt-4">
                {current ? <CaseDetail c={current} /> : null}
              </div>
            </div>
            {suite && <AggregateTable rows={aggregate(suite.cases.flatMap((c) => c.metrics))} p50={percentile(durations, 50)} p95={percentile(durations, 95)} />}
          </div>
        )}
      </div>
    </div>
  );
}
