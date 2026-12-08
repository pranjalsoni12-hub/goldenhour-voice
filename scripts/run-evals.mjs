#!/usr/bin/env node
/**
 * Zero-key evaluation dashboard:
 *   npm run evals                         summary box, category bars, every case
 *   npm run evals -- --failed             only the failing cases
 *   npm run evals -- --case test_case_35  one case with its full turn-by-turn trace
 *   npm run evals -- --stage=ER           one stage      npm run evals -- --json   raw JSON
 *
 * Runs the golden suite in-process against the real engines (no keys, no network, no audio).
 * Colours are off with NO_COLOR or when the output is not a terminal. Exit code 1 if any case fails.
 */
import { runEvalSuite } from '../src/evals/runner.ts';
import { TAGS } from '../src/evals/types.ts';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const valueOf = (name) => {
  const eq = args.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const asJson = flag('--json');
const onlyFailed = flag('--failed');
const verbose = flag('--verbose') || flag('-v');
const stage = valueOf('--stage');
const caseId = valueOf('--case');

// Colour only on a real terminal (or FORCE_COLOR), never with NO_COLOR or when piped to a file.
const color = !process.env.NO_COLOR && (process.stdout.isTTY === true || Boolean(process.env.FORCE_COLOR));
const paint = (code) => (s) => (color && String(s) ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const green = paint('32');
const red = paint('31');
const yellow = paint('33');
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
const pct = (n) => `${Math.round(n * 100)}%`;
const BAR = 20;
const bar = (ratio, ok) => (ok ? green : ratio >= 0.8 ? yellow : red)('█'.repeat(Math.round(ratio * BAR))) + dim('░'.repeat(BAR - Math.round(ratio * BAR)));
const judged = (c) => c.metrics.filter((m) => m.status !== 'N/A');
const caseScore = (c) => (judged(c).length ? judged(c).reduce((a, m) => a + m.score, 0) / judged(c).length : 0);
const statusTag = (st) => (st === 'PASS' ? green('[PASS]') : st === 'FAIL' ? red('[FAIL]') : dim('[N/A] '));

const result = await runEvalSuite({ stage, ids: caseId ? [caseId] : undefined });

if (asJson) {
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.failedCases ? 1 : 0);
}
if (caseId && !result.cases.length) {
  console.error(red(`No case "${caseId}". Cases are test_case_1 … test_case_${(await runEvalSuite()).totalCases}.`));
  process.exit(2);
}

/** Failing checks of a case, each "Metric: label - expected / actual". */
function failureLines(c, n) {
  const out = [];
  for (const m of c.metrics.filter((x) => x.status !== 'PASS')) {
    const bad = m.checks.filter((k) => !k.ok);
    if (!bad.length) out.push(...wrap(`${red('✗')} ${m.metric}: ${m.status === 'N/A' ? 'no evidence recorded (a golden case must judge every metric it claims)' : m.reason}`, n));
    for (const k of bad) {
      out.push(...wrap(`${red('✗')} ${bold(m.metric)}: ${k.label}`, n));
      if (k.expected !== undefined) out.push(...wrap(`${dim('expected')} ${k.expected}`, n - 4).map((l) => `    ${l}`));
      if (k.actual !== undefined) out.push(...wrap(`${dim('actual  ')} ${red(k.actual)}`, n - 4).map((l) => `    ${l}`));
      if (k.turns?.length) out.push(`    ${dim('turns')} ${k.turns.map((t) => `#${t + 1}`).join(', ')}`);
    }
  }
  return out;
}

/** Full card for one case: fields, turn-by-turn trace, every assertion. */
function caseCard(c) {
  const inner = COLS - 4;
  const field = (label, value) => wrap(value, inner - 18).map((l, i) => `${i === 0 ? cyan(pad(label, 17)) : ' '.repeat(17)} ${l}`);
  const bad = new Set(c.metrics.flatMap((m) => m.checks.filter((k) => !k.ok).flatMap((k) => k.turns ?? [])));
  const indent = (text, n, pre) => wrap(text, inner - n).map((l) => `${' '.repeat(n)}${pre ?? ''}${l}`);
  const trace = c.trace.length
    ? c.trace.flatMap((t) => [
        ...wrap(`${bad.has(t.index) ? red(`#${t.index + 1}`) : bold(`#${t.index + 1}`)} ${cyan(t.role === 'er' ? 'ER doctor' : t.role === 'emt' ? 'EMT' : 'Bystander')}: “${t.input}”`, inner),
        ...(t.replies.length ? t.replies : [dim('(no reply)')]).flatMap((r) => indent(`→ ${r}`, 3)),
        ...(t.diff.length ? indent(dim(t.diff.map((d) => `${d.key}: ${d.from !== undefined ? `${d.from} → ` : ''}${d.to}`).join(' · ')), 3) : []),
      ])
    : [dim('No conversation: this case checks parsers, voices or reports directly.')];
  const assertions = c.metrics.flatMap((m) => [
    `${statusTag(m.status)} ${bold(m.metric)} ${dim(m.status === 'N/A' ? 'nothing to judge' : `${fmt(m.score)} (≥ ${fmt(m.threshold)})`)}`,
    ...m.checks.flatMap((k) => [
      ...indent(`${k.ok ? green('✓') : red('✗')} ${k.label}`, 3),
      ...(!k.ok && k.expected !== undefined ? indent(`${dim('expected')} ${k.expected}`, 7) : []),
      ...(!k.ok && k.actual !== undefined ? indent(`${dim('actual  ')} ${red(k.actual)}`, 7) : []),
    ]),
  ]);
  return box(
    [
      ...field('Category:', `${c.stage} · ${c.tags.join(', ')} · dialect ${c.dialect === 'bun' ? 'Bundeli' : 'Hindi'}`),
      ...field('Input:', c.input),
      ...field('Expected:', c.expectedOutput),
      ...field('Actual:', c.actualOutput),
      ...field('Actions fired:', [...new Set(c.actionsFired)].join(', ') || '—'),
      '',
      bold('Turn-by-turn'),
      ...trace,
      '',
      bold('Expected vs actual'),
      ...assertions,
    ],
    c.passed ? green : red,
    `${c.passed ? green('PASS') : red('FAIL')} ${c.id} · ${c.name} · score ${fmt(caseScore(c))} · ${c.durationMs} ms`,
  );
}

if (caseId) {
  console.log(`\n${caseCard(result.cases[0])}\n`);
  process.exit(result.failedCases ? 1 : 0);
}

// ------------------------------------------------------------------ summary box
const safety = result.cases.flatMap((c) => c.metrics).filter((m) => m.metric === 'Clinical Safety Gate' && m.status !== 'N/A');
const safetyOk = safety.every((m) => m.status === 'PASS');
const rate = result.totalCases ? result.passedCases / result.totalCases : 0;
console.log('');
console.log(
  box(
    [
      `${bold('Total cases')} ${result.totalCases}   ${green(bold('Passed'))} ${result.passedCases}   ${result.failedCases ? red(bold('Failed')) : bold('Failed')} ${result.failedCases}   ${bold('Pass rate')} ${pct(rate)}`,
      `${bold('Safety gate')} ${safetyOk ? green('PASS') : red('FAIL')} ${dim(`(${safety.length} results)`)}   ${bold('Metric checks')} ${result.passedMetricChecks}/${result.totalMetricChecks}   ${bold('Duration')} ${result.totalDurationMs} ms ${dim(`(P50 ${result.p50Ms} · P95 ${result.p95Ms} ms)`)}`,
      `${bar(rate, rate === 1)} ${pct(rate)}`,
    ],
    result.failedCases ? red : purple,
    bold('GoldenHour Voice · Eval Dashboard · zero keys'),
  ),
);

// ------------------------------------------------------------------ categories
console.log(`\n${purple(bold('By category'))}`);
const groups = [...TAGS.map((t) => [t, result.cases.filter((c) => c.tags.includes(t))]), ...[...new Set(result.cases.map((c) => c.stage))].map((st) => [`stage: ${st}`, result.cases.filter((c) => c.stage === st)])];
for (const [name, list] of groups) {
  if (!list.length) continue;
  const ok = list.filter((c) => c.passed).length;
  console.log(`  ${pad(name, 20)} ${bar(ok / list.length, ok === list.length)} ${pad(pct(ok / list.length), 5)} ${dim(`${ok}/${list.length}`)}`);
}

console.log(`\n${purple(bold('By metric'))}`);
for (const m of result.aggregateMetrics) {
  const ok = m.total > 0 && m.passRate === 1;
  console.log(`  ${pad(m.metric, 52)} ${m.total ? bar(m.passRate, ok) : dim('░'.repeat(BAR))} ${m.total ? pad(pct(m.passRate), 5) : dim('N/A  ')} ${dim(`avg ${fmt(m.averageScore)} · ${m.passed}/${m.total}`)}`);
}

// ------------------------------------------------------------------ cases
const shown = onlyFailed ? result.cases.filter((c) => !c.passed) : result.cases;
console.log(`\n${purple(bold(onlyFailed ? `Failing cases (${shown.length})` : `Cases (${shown.length})`))}`);
const nameW = Math.max(24, COLS - 6 - 13 - 22 - 6 - 8);
console.log(dim(`  ${pad('', 6)} ${pad('Case', 13)} ${pad('Title', nameW)} ${pad('Category', 22)} Score`));
for (const c of shown) {
  const title = c.name.length > nameW ? `${c.name.slice(0, nameW - 1)}…` : c.name;
  const extra = c.tags.filter((t) => t !== c.stage);
  const cat = `${c.stage}${extra.length ? ` · ${extra.join(', ')}` : ''}`;
  console.log(`  ${statusTag(c.passed ? 'PASS' : 'FAIL')} ${pad(c.id, 13)} ${pad(title, nameW)} ${pad(cat.length > 22 ? `${cat.slice(0, 21)}…` : cat, 22)} ${fmt(caseScore(c))}`);
  if (!c.passed) for (const l of failureLines(c, COLS - 12)) console.log(`         ${l}`);
}
if (!shown.length) console.log(green('  No failing cases.'));
if (verbose) for (const c of shown) console.log(`\n${caseCard(c)}`);

console.log(
  `\n${result.failedCases ? red('✗') : green('✓')} ${result.passedCases}/${result.totalCases} cases · ${result.passedMetricChecks}/${result.totalMetricChecks} metric checks passed · ` +
    `P50 ${result.p50Ms} ms · P95 ${result.p95Ms} ms · total ${result.totalDurationMs} ms`,
);
console.log(dim('  Inspect one case: npm run evals -- --case <id> · failures only: npm run evals -- --failed\n'));
process.exit(result.failedCases ? 1 : 0);
