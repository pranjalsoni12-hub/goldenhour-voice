#!/usr/bin/env node
/**
 * Serverless load check:   npm run check:api
 *
 * Vercel runs each api/*.ts file as a Node ES module ("type": "module"). Node never guesses
 * file extensions there, so a relative import without ".js" crashes the whole function at load
 * time (HTTP 500 on every request) while Vite, Vitest and tsc are all happy with it.
 *
 * This compiles every function with tsc into a temp folder, then imports each one with plain
 * Node, exactly as the platform would. Exit code 1 if any function fails to load.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const functions = [];
(function collect(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== '__tests__') collect(p);
    } else if (name.endsWith('.ts') && !name.endsWith('.d.ts')) functions.push(relative(root, p));
  }
})(join(root, 'api'));

const out = realpathSync(mkdtempSync(join(tmpdir(), 'goldenhour-api-check-')));
let failed = 0;
try {
  const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  execFileSync(
    process.execPath,
    [tsc, ...functions, '--outDir', out, '--rootDir', root, '--module', 'esnext', '--target', 'es2020', '--moduleResolution', 'bundler', '--skipLibCheck', '--noEmitOnError', 'false', '--types', 'node'],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
} catch {
  // Type errors are the build's job (npm run build); only the emitted JS matters here.
}
writeFileSync(join(out, 'package.json'), JSON.stringify({ type: 'module' }));

for (const fn of functions) {
  const js = join(out, fn.replace(/\.ts$/, '.js'));
  try {
    await import(pathToFileURL(js).href);
    console.log(`  ok    ${fn}`);
  } catch (err) {
    failed += 1;
    const msg = err instanceof Error ? err.message.split(out).join('<build>') : String(err);
    console.log(`  FAIL  ${fn}\n        ${err?.code ?? ''} ${msg.split('\n')[0]}`);
  }
}
rmSync(out, { recursive: true, force: true });
console.log(failed ? `\n${failed} of ${functions.length} serverless functions fail to load.` : `\nAll ${functions.length} serverless functions load as Node ES modules.`);
process.exit(failed ? 1 : 0);
