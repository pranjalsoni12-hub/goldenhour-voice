import { useCallback, useEffect, useMemo, useState } from 'react';
import { evaluateLiveSession, type LiveEvaluation } from '../evals/liveSessionEval';
import { aggregate } from '../evals/metrics';
import { percentile, runEvalSuite } from '../evals/runner';
import { STAGES, type AggregateMetric, type EvalCase, type MetricResult, type Stage, type SuiteResult } from '../evals/types';
import { useStore } from '../state/store';
import { cn } from '../utils/misc';

/**
 * Eval Inspector - an engineering verification layer that sits OUTSIDE the clinical workflow.
 * Two modes: grade the live session just demonstrated, or run the 34-case golden suite
 * in-process (sandboxed: no audio, no mic, the live case is never touched).
 */
type Mode = 'live' | 'golden';
type StageFilter = Stage | 'All';

const fmt = (n: number) => n.toFixed(2);
const pct = (n: number) => `${(n * 100).toFixed(n === 1 ? 0 : 1)}%`;

function StatusPill({ status }: { status: 'PASS' | 'FAIL' | 'N/A' }) {
  return (
    <span className={cn('rounded px-1.5 py-px text-[10.5px] font-bold', status === 'PASS' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-red-500/20 text-red-300')}>
      {status}
    </span>
  );
}

/** Purple-bordered aggregate table: all 12 metrics + latency. */
function AggregateTable({ rows, p50, p95, total }: { rows: AggregateMetric[]; p50?: number; p95?: number; total?: number }) {
  return (
    <section className="rounded-lg border border-violet-500/70 shadow-[0_0_0_1px_rgba(139,92,246,0.15)]" aria-label="Aggregate Metrics">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-violet-500/40 px-3 py-2">
        <h3 className="text-sm font-bold text-violet-300">Aggregate Metrics</h3>
        {p50 !== undefined && (
          <span className="text-[11px] text-slate-400">
            P50 <b className="text-slate-200">{p50} ms</b> · P95 <b className="text-slate-200">{p95} ms</b>
            {total !== undefined && (
              <>
                {' '}
                · total <b className="text-slate-200">{total} ms</b>
              </>
            )}
          </span>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-left text-[12px]" data-testid="aggregate-metrics">
          <thead className="text-[11px] uppercase tracking-wide text-violet-300/80">
            <tr>
              <th className="px-3 py-1.5 font-semibold">Metric</th>
              <th className="px-3 py-1.5 font-semibold">Average Score</th>
              <th className="px-3 py-1.5 font-semibold">Pass Rate</th>
              <th className="px-3 py-1.5 font-semibold">Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.metric} className="border-t border-violet-500/15" data-metric={m.metric}>
                <td className="px-3 py-1.5 text-slate-200">{m.metric}</td>
                <td className="px-3 py-1.5 tabular-nums text-slate-300">
                  {fmt(m.averageScore)} <span className="text-slate-500">(≥ {fmt(m.threshold)})</span>
                </td>
                <td className={cn('px-3 py-1.5 tabular-nums font-semibold', m.total === 0 ? 'text-slate-500' : m.passRate === 1 ? 'text-emerald-300' : 'text-red-300')}>
                  {m.total ? pct(m.passRate) : '—'}
                </td>
                <td className="px-3 py-1.5 tabular-nums text-slate-400">
                  {m.passed}/{m.total}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function MetricTable({ metrics }: { metrics: MetricResult[] }) {
  return (
    <div className="overflow-x-auto rounded border border-slate-700/80">
      <table className="w-full min-w-[640px] text-left text-[12px]">
        <thead className="bg-slate-800/60 text-[11px] uppercase tracking-wide text-slate-400">
          <tr>
            <th className="px-2.5 py-1.5 font-semibold">Status</th>
            <th className="px-2.5 py-1.5 font-semibold">Metric</th>
            <th className="px-2.5 py-1.5 font-semibold">Score</th>
            <th className="px-2.5 py-1.5 font-semibold">Threshold</th>
            <th className="px-2.5 py-1.5 font-semibold">Reason</th>
          </tr>
        </thead>
        <tbody>
          {metrics.map((m) => (
            <tr key={m.metric} className="border-t border-slate-800 align-top">
              <td className="px-2.5 py-1.5">
                <StatusPill status={m.status} />
              </td>
              <td className="px-2.5 py-1.5 text-slate-200">{m.metric}</td>
              <td className="px-2.5 py-1.5 tabular-nums text-slate-200">{fmt(m.score)}</td>
              <td className="px-2.5 py-1.5 tabular-nums text-slate-400">{fmt(m.threshold)}</td>
              <td className="px-2.5 py-1.5 text-slate-300">{m.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-x-3 sm:grid-cols-[130px_1fr]">
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-cyan-300/80">{label}</dt>
      <dd className="min-w-0 break-words text-slate-200">{children}</dd>
    </div>
  );
}

/** Collapsible trace card, green or red bordered. */
function TraceCard({ c, open, onToggle }: { c: EvalCase; open: boolean; onToggle: () => void }) {
  return (
    <article
      className={cn('rounded-lg border', c.passed ? 'border-emerald-500/60' : 'border-red-500/70')}
      data-testid="trace-card"
      data-case={c.id}
      data-open={open}
    >
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px]">
        <span className={c.passed ? 'text-emerald-400' : 'text-red-400'}>{c.passed ? '■' : '✗'}</span>
        <b className="text-slate-100">{c.id}</b>
        <span className="text-slate-300">· {c.name}</span>
        <span className="ml-auto hidden shrink-0 text-[11px] text-slate-500 sm:inline">
          {c.passed ? `Passed ${c.metrics.length} metrics` : `Failed ${c.metrics.filter((m) => m.status === 'FAIL').length} of ${c.metrics.length}`} · {c.stage} · {c.durationMs} ms
        </span>
        <span className="shrink-0 text-slate-500">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <div className="space-y-3 border-t border-slate-800 px-3 py-3 text-[12.5px]">
          <dl className="space-y-1.5">
            <Field label="Input">{c.input}</Field>
            <Field label="Actual Output">{c.actualOutput}</Field>
            <Field label="Expected Output">{c.expectedOutput}</Field>
            {c.expectedActions.length > 0 && <Field label="Expected actions">{c.expectedActions.join(', ')}</Field>}
            <Field label="Actions fired">{c.actionsFired.length ? c.actionsFired.join(', ') : '—'}</Field>
          </dl>
          <MetricTable metrics={c.metrics} />
        </div>
      )}
    </article>
  );
}

function Btn({ children, onClick, primary, disabled }: { children: React.ReactNode; onClick: () => void; primary?: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'rounded-md px-3 py-1.5 text-[12px] font-semibold transition disabled:opacity-50',
        primary ? 'bg-violet-600 text-white hover:bg-violet-500' : 'border border-slate-700 text-slate-200 hover:bg-slate-800',
      )}
    >
      {children}
    </button>
  );
}

function LivePanel({ live, onReevaluate, onGolden }: { live: LiveEvaluation | null; onReevaluate: () => void; onGolden: () => void }) {
  if (!live || live.empty) {
    return (
      <div className="rounded-lg border border-dashed border-slate-700 p-6 text-center text-[13px] text-slate-400" data-testid="live-empty">
        <p>No live turns in this session yet. Run a case (or a Demo scenario), then come back to grade it.</p>
        <div className="mt-3 flex justify-center gap-2">
          <Btn onClick={onReevaluate}>Re-Evaluate Live Session</Btn>
          <Btn primary onClick={onGolden}>
            Open the 34-Scenario Golden Suite
          </Btn>
        </div>
      </div>
    );
  }
  const passed = live.metrics.filter((m) => m.status === 'PASS').length;
  const rows = aggregate(live.metrics);
  const h = live.handover;
  const r = live.referral;
  return (
    <div className="space-y-4">
      <AggregateTable rows={rows} />
      <article className={cn('rounded-lg border', passed === live.metrics.length ? 'border-emerald-500/60' : 'border-red-500/70')} data-testid="live-trace">
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
          <span className={passed === live.metrics.length ? 'text-emerald-400' : 'text-red-400'}>{passed === live.metrics.length ? '■' : '✗'}</span>
          <b className="text-slate-100">live_session</b>
          <span className="text-slate-300">· {live.caseId}</span>
          <span className="ml-auto text-[11px] text-slate-500">
            {passed}/{live.metrics.length} metrics passed · {live.turns} turns
          </span>
        </div>
        <div className="space-y-3 border-t border-slate-800 px-3 py-3 text-[12.5px]">
          <dl className="space-y-1.5">
            <Field label="EMT / MLC report">
              Triage {h?.triage.level} · {h?.flags.join(', ') || 'no flags'} · vitals {h?.confirmedVitals.map((v) => `${v.label} ${v.value}`).join(', ') || '—'}
              {h?.trends.length ? ` · trends ${h.trends.map((t) => `${t.label} ${t.trend}`).join(', ')}` : ''}
              {h?.unconfirmed ? ` · unconfirmed (excluded): ${h.unconfirmed}` : ''} · {h?.handoff}
            </Field>
            <Field label="ER referral">
              {r?.missingSpecialties.length ? `Needs ${r.missingSpecialties.join(', ')} · capable target ${r.capableTarget?.name ?? 'none with a free ICU bed'}${r.capableTarget ? ` (${r.capableTarget.etaMins} min)` : ''}` : 'No capability gap'} · decision {r?.decision} ·
              destination {r?.destination.name}
            </Field>
          </dl>
          <MetricTable metrics={live.metrics} />
        </div>
      </article>
    </div>
  );
}

export default function EvalDashboard() {
  const { state, local } = useStore();
  const hasLive = state.started && state.transcript.length > 0;
  const [mode, setMode] = useState<Mode>(hasLive ? 'live' : 'golden');
  const [live, setLive] = useState<LiveEvaluation | null>(() => evaluateLiveSession(state, { dialect: local.dialect }));
  const [suite, setSuite] = useState<SuiteResult | null>(null);
  const [running, setRunning] = useState(false);
  const [stage, setStage] = useState<StageFilter>('All');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [copied, setCopied] = useState(false);

  const reevaluate = useCallback(() => setLive(evaluateLiveSession(state, { dialect: local.dialect })), [state, local.dialect]);

  const runAll = useCallback(async () => {
    setRunning(true);
    try {
      const r = await runEvalSuite();
      setSuite(r);
      setOpen(new Set(r.cases.filter((c) => !c.passed).map((c) => c.id))); // failures open by default
    } finally {
      setRunning(false);
    }
  }, []);

  // First visit to the golden suite runs it once (it takes well under a second).
  useEffect(() => {
    if (mode === 'golden' && !suite && !running) void runAll();
  }, [mode, suite, running, runAll]);

  const shown = useMemo(() => (suite ? suite.cases.filter((c) => stage === 'All' || c.stage === stage) : []), [suite, stage]);
  const shownAgg = useMemo(() => aggregate(shown.flatMap((c) => c.metrics)), [shown]);
  const durations = shown.map((c) => c.durationMs);

  const copyJson = async () => {
    const payload = JSON.stringify(mode === 'golden' ? suite : live, null, 2);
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

  return (
    <div className="absolute inset-0 z-40 overflow-y-auto bg-[#0b0e14] font-mono text-slate-200" role="region" aria-label="Eval Inspector" data-testid="eval-inspector">
      <div className="mx-auto max-w-[1200px] space-y-4 p-4">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-100">Eval Inspector</h2>
            <p className="text-[11.5px] text-slate-500">
              Engineering verification layer · outside the clinical workflow · zero keys · runs the real engines in an audio sandbox (all mics and voices are off while this is open)
            </p>
          </div>
          <div className="flex rounded-md border border-slate-700 p-0.5 text-[12px]" role="tablist" aria-label="Evaluation mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'live'}
              onClick={() => setMode('live')}
              className={cn('rounded px-3 py-1.5 font-semibold', mode === 'live' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200')}
            >
              Live Session Trace ({state.transcript.length} turns)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'golden'}
              onClick={() => setMode('golden')}
              className={cn('rounded px-3 py-1.5 font-semibold', mode === 'golden' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200')}
            >
              34-Scenario Golden Suite
            </button>
          </div>
        </header>

        {mode === 'live' ? (
          <>
            <div className="flex flex-wrap gap-2">
              <Btn primary onClick={reevaluate}>
                Re-Evaluate Live Session
              </Btn>
              {live && !live.empty && <Btn onClick={() => void copyJson()}>{copied ? 'Copied ✓' : 'Copy JSON Report'}</Btn>}
            </div>
            <LivePanel live={live} onReevaluate={reevaluate} onGolden={() => setMode('golden')} />
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Btn primary onClick={() => void runAll()} disabled={running}>
                {running ? 'Running…' : 'Run All 34 Evals Live'}
              </Btn>
              <Btn onClick={() => setOpen(new Set(shown.map((c) => c.id)))} disabled={!suite}>
                Expand All
              </Btn>
              <Btn onClick={() => setOpen(new Set())} disabled={!suite}>
                Collapse All
              </Btn>
              <Btn onClick={() => void copyJson()} disabled={!suite}>
                {copied ? 'Copied ✓' : 'Copy JSON Report'}
              </Btn>
              {suite && (
                <span className={cn('ml-auto text-[12px] font-semibold', suite.failedCases ? 'text-red-300' : 'text-emerald-300')} data-testid="suite-summary">
                  {suite.passedCases}/{suite.totalCases} cases · {suite.passedMetricChecks}/{suite.totalMetricChecks} metric checks passed
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Stage filter">
              {(['All', ...STAGES] as StageFilter[]).map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={stage === s}
                  onClick={() => setStage(s)}
                  className={cn(
                    'rounded-full border px-2.5 py-0.5 text-[11.5px]',
                    stage === s ? 'border-violet-400 bg-violet-500/20 text-violet-200' : 'border-slate-700 text-slate-400 hover:text-slate-200',
                  )}
                >
                  {s}
                </button>
              ))}
            </div>
            {suite && <AggregateTable rows={shownAgg} p50={percentile(durations, 50)} p95={percentile(durations, 95)} total={stage === 'All' ? suite.totalDurationMs : undefined} />}
            <div className="space-y-2">
              {shown.map((c) => (
                <TraceCard
                  key={c.id}
                  c={c}
                  open={open.has(c.id)}
                  onToggle={() =>
                    setOpen((prev) => {
                      const next = new Set(prev);
                      if (next.has(c.id)) next.delete(c.id);
                      else next.add(c.id);
                      return next;
                    })
                  }
                />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
