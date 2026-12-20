#!/usr/bin/env node
// Code-health guardrail. Fails when a source file gains an UNSELECTED header
// (an unwired module) or when knip finds an unused file, unless the file is in
// scripts/code-health-baseline.json. The baseline only shrinks: an entry whose
// file is wired, deleted or no longer flagged fails too, so remove it then.
//   node scripts/check-code-health.mjs              both checks (needs knip)
//   node scripts/check-code-health.mjs --unselected  the header check only
//   node scripts/check-code-health.mjs --write-baseline  record the current sets
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const baselinePath = join(root, 'scripts/code-health-baseline.json');
const args = new Set(process.argv.slice(2));
if ([...args].some(arg => !['--unselected', '--write-baseline'].includes(arg))) {
  console.error('check-code-health: unknown argument'); process.exit(2);
}

// An UNSELECTED header is the word on its own (not inside a code such as
// LOCAL_..._UNSELECTED) or the "Unselected first-party draft" phrase.
function unselectedFiles() {
  const output = execFileSync('git', ['grep', '-lP', '(?<![A-Z_])UNSELECTED(?![A-Z_])|Unselected first-party draft', '--',
    'packages/*/src/**', 'packages/*/internal/**', 'scripts/**', ':!**/test/**', ':!**/*.test.*', ':!scripts/check-code-health.mjs'],
  { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();
  return output ? output.split('\n').sort() : [];
}

function unusedFiles() {
  const knip = join(root, 'node_modules/.bin/knip');
  if (!existsSync(knip)) {
    console.error('check-code-health: knip is not installed; add the knip devDependency or run with --unselected.');
    process.exit(2);
  }
  const result = spawnSync(knip, ['--include', 'files', '--reporter', 'json', '--no-progress', '--no-exit-code'],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) { console.error(result.stderr); process.exit(2); }
  const report = JSON.parse(result.stdout);
  return [...new Set((report.files ?? []).map(String))].sort();
}

const current = { unselected: unselectedFiles(), ...(args.has('--unselected') ? {} : { unusedFiles: unusedFiles() }) };
if (args.has('--write-baseline')) {
  const previous = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {};
  writeFileSync(baselinePath, `${JSON.stringify({ ...previous, ...current }, null, 2)}\n`);
  console.log(`check-code-health: wrote ${Object.entries(current).map(([key, value]) => `${value.length} ${key}`).join(', ')}`);
  process.exit(0);
}
const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
let failed = false;
for (const [kind, files] of Object.entries(current)) {
  const known = new Set(baseline[kind] ?? []), seen = new Set(files);
  for (const file of files) if (!known.has(file)) { failed = true; console.error(`check-code-health: new ${kind} file ${file}: wire it in or delete it`); }
  for (const file of known) if (!seen.has(file)) { failed = true; console.error(`check-code-health: ${file} is no longer ${kind}; remove it from the baseline`); }
}
console.log(`check-code-health: ${Object.entries(current).map(([key, value]) => `${value.length} ${key} (baseline)`).join(', ')}${failed ? ', FAILED' : ''}`);
process.exit(failed ? 1 : 0);
