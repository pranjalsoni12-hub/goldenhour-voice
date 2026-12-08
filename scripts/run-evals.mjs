#!/usr/bin/env node
/**
 * Zero-key evaluation scorecard:   npm run evals   [-- --verbose] [-- --stage=ER] [-- --json]
 *
 * Runs the 34-case golden suite in-process against the real engines (no keys, no network,
 * no audio) and prints a terminal scorecard: a compact green bar per passing case, a full
 * bordered trace card for failures (or every case with --verbose), and a purple Aggregate
 * Metrics table. Exit code 1 if any metric fails.
 */
import { runEvalSuite } from '../src/evals/runner.ts';

const args = process.argv.slice(2);
const verbose = args.includes('--verbose') || args.includes('-v');
const asJson = args.includes('--json');
const stage = args.find((a) => a.startsWith('--stage='))?.split('=')[1];

const color = !process.env.NO_COLOR && process.stdout.isTTY !== false;
const paint = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const green = paint('32');
const red = paint('31');
const purple = paint('35');
const dim = paint('2');
const bold = paint('1');
const cyan = paint('36');

/** Display width: combining marks (Devanagari matras, viramas) take no column. */
const width = (s) => [...s.replace(/\p{M}/gu, '').replace(/\x1b\[[0-9;]*m/g, '')].length;
const pad = (s, n) => s + ' '.repeat(Math.max(0, n - width(s)));
const COLS = Math.min(Math.max(process.stdout.columns || 110, 90), 140);

/** Word-wrap to a display width. */
function wrap(text, n) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      if (!word) continue;
      if (width(line) + width(word) + (line ? 1 : 0) > n) {
        if (line) out.push(line);
        line = word;
        while (width(line) > n) {
          out.push(line.slice(0, n));
          line = line.slice(n);
        }
      } else line = line ? `${line} ${word}` : word;
    }
    out.push(line);
  }
  return out;
}

function box(lines, paintBorder, title = '') {
  const inner = COLS - 4;
  const top = title ? `╭─ ${title} ${'─'.repeat(Math.max(0, inner - width(title) - 1))}╮` : `╭${'─'.repeat(inner + 2)}╮`;
  const rows = lines.map((l) => `${paintBorder('│')} ${pad(l, inner)} ${paintBorder('│')}`);
  return [paintBorder(top), ...rows, paintBorder(`╰${'─'.repeat(inner + 2)}╯`)].join('\n');
}

/** Simple bordered table; the last column wraps. */
function table(headers, rows, widths, paintBorder = (s) => s) {
  const line = (l, m, r) => paintBorder(l + widths.map((w) => '─'.repeat(w + 2)).join(m) + r);
  const out = [line('┌', '┬', '┐')];
  const emit = (cells, head = false) => {
    const wrapped = cells.map((c, i) => wrap(c, widths[i]));
    const h = Math.max(...wrapped.map((w) => w.length));
    for (let k = 0; k < h; k++) {
      out.push(
        paintBorder('│') +
          wrapped.map((w, i) => ` ${pad(head ? bold(w[k] ?? '') : (w[k] ?? ''), widths[i])} `).join(paintBorder('│')) +
          paintBorder('│'),
      );
    }
  };
  emit(headers, true);
  out.push(line('├', '┼', '┤'));
  rows.forEach((r) => emit(r));
  out.push(line('└', '┴', '┘'));
  return out;
}

const fmt = (n) => n.toFixed(2);

const result = await runEvalSuite({ stage });

if (asJson) {
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.failedCases ? 1 : 0);
}

console.log(bold(`\nGoldenHour Voice · zero-key evaluation · ${result.totalCases} cases · ${result.totalMetricChecks} metric checks\n`));

for (const c of result.cases) {
  const failed = !c.passed;
  if (!failed && !verbose) {
    console.log(box([`${green('■')} ${bold(c.id)} · ${c.name} ${dim(`(Passed ${c.metrics.length} metrics · ${c.stage} · ${c.durationMs} ms)`)}`], green));
    continue;
  }
  const paintB = failed ? red : green;
  const inner = COLS - 4;
  const field = (label, value) => wrap(value, inner - 18).map((l, i) => `${i === 0 ? cyan(pad(label, 17)) : ' '.repeat(17)} ${l}`);
  const reasonW = Math.max(24, inner - (6 + 34 + 5 + 9) - 16); // 5 columns: 3 chars of padding + border each, +1
  const metricTable = table(
    ['Status', 'Metric', 'Score', 'Threshold', 'Reason'],
    c.metrics.map((m) => [m.status === 'PASS' ? green('PASS') : red('FAIL'), m.metric, fmt(m.score), fmt(m.threshold), m.reason]),
    [6, 34, 5, 9, reasonW],
    paintB,
  );
  console.log(
    box(
      [
        ...field('Input:', c.input),
        ...field('Actual Output:', c.actualOutput),
        ...field('Expected Output:', c.expectedOutput),
        ...field('Actions fired:', c.actionsFired.join(', ') || '—'),
        '',
        ...metricTable,
      ],
      paintB,
      `${failed ? red('✗') : green('■')} ${c.id} · ${c.name} · ${c.stage} · ${c.durationMs} ms`,
    ),
  );
}

console.log('');
const agg = table(
  ['Metric', 'Average Score', 'Pass Rate', 'Total'],
  result.aggregateMetrics.map((m) => [
    m.metric,
    `${fmt(m.averageScore)} (≥ ${fmt(m.threshold)})`,
    m.passRate === 1 ? green(`${(m.passRate * 100).toFixed(0)}%`) : red(`${(m.passRate * 100).toFixed(1)}%`),
    `${m.passed}/${m.total}`,
  ]),
  [52, 16, 10, 7],
  purple,
);
console.log(purple(bold('Aggregate Metrics')));
console.log(agg.join('\n'));
console.log(
  `${result.failedCases ? red('✗') : green('✓')} ${result.passedCases}/${result.totalCases} cases · ${result.passedMetricChecks}/${result.totalMetricChecks} metric checks passed · ` +
    `P50 ${result.p50Ms} ms · P95 ${result.p95Ms} ms · total ${result.totalDurationMs} ms\n`,
);
process.exit(result.failedCases ? 1 : 0);
