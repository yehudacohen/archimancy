#!/usr/bin/env node
// Runs every scripts/*.test.{mjs,ts} with the runner it was written for:
// bun:test files with `bun test`, Vitest files with vitest.scripts.config.ts,
// and the rest (node:test or plain assertion scripts) with `node --test`.
// A new script test is picked up without being listed anywhere.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const files = readdirSync(join(root, 'scripts')).filter(name => /\.test\.(?:mjs|ts)$/u.test(name)).sort().map(name => join('scripts', name));
if (files.length === 0) { console.error('run-script-tests: no scripts/*.test.* files'); process.exit(2); }
const groups = { bun: [], vitest: [], node: [] };
for (const file of files) {
  const source = readFileSync(join(root, file), 'utf8');
  if (/from ['"]bun:test['"]/u.test(source)) groups.bun.push(file);
  else if (/from ['"]vitest['"]/u.test(source)) groups.vitest.push(file);
  else if (file.endsWith('.mjs')) groups.node.push(file);
  else { console.error(`run-script-tests: ${file} imports no known test runner`); process.exit(2); }
}
const bun = process.env.BUN_EXECUTABLE ?? 'bun';
const runs = [
  ['node', [process.execPath, ['--test', ...groups.node]]],
  ['bun', [bun, ['test', ...groups.bun.map(file => `./${file}`)]]],
  ['vitest', [join(root, 'node_modules/.bin/vitest'), ['run', '--config', 'vitest.scripts.config.ts', ...groups.vitest]]],
];
let failed = false;
for (const [label, [command, args]] of runs) {
  if (args.length <= (label === 'vitest' ? 3 : 1)) continue;
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  const ok = result.status === 0;
  console.log(`run-script-tests: ${label} ${ok ? 'passed' : `failed (${result.status ?? result.signal ?? result.error?.message})`}`);
  failed ||= !ok;
}
process.exit(failed ? 1 : 0);
