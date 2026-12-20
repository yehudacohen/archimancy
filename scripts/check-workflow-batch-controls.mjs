import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
if (process.argv[2] !== '--run') throw new Error('Explicit --run under the owned heavy-host claim required.');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const clean = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
if (clean.status !== 0 || clean.stdout.trim()) throw new Error('Clean checkout required.');
const bun = process.env.BUN_EXECUTABLE; if (!bun) throw new Error('Maintained BUN_EXECUTABLE required.');
const cases = [
  { name: 'bounded-batch', file: 'packages/compiler/src/application-workflows/emitter.ts',
    anchor: 'const maximumEntriesPerBuild = 2;', replacement: 'const maximumEntriesPerBuild = 1;',
    test: 'packages/compiler/test/workflow-batch-emission.vertical.test.ts' },
  { name: 'stream-runtime-batch', file: 'packages/compiler/src/application-reactive/index.ts',
    anchor: 'const maximumEntriesPerBuild = 2;', replacement: 'const maximumEntriesPerBuild = 1;',
    test: 'packages/compiler/test/reactive-batch-emission.vertical.test.ts' },
  { name: 'full-input-closure', file: 'packages/compiler/src/bundling/standalone-metafile.ts',
    anchor: 'for (const imported of input.imports) if (!imported.external) visit(imported.path);', replacement: '/* Control: omit transitive parsed inputs. */',
    test: 'packages/compiler/test/workflow-batch-metafile.vertical.test.ts' },
];
const receipts = [];
for (const control of cases) {
  const path = resolve(root, control.file), original = readFileSync(path, 'utf8');
  if (original.split(control.anchor).length !== 2) throw new Error('Unique source anchor missing.');
  let result;
  try {
    writeFileSync(path, original.replace(control.anchor, control.replacement));
    result = spawnSync(bun, ['--no-env-file', 'run', 'vitest', 'run', '--maxWorkers=1', control.test], { cwd: root, encoding: 'utf8', timeout: 90000, maxBuffer: 1024 * 1024 });
  } finally { writeFileSync(path, original); }
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  if (result.error || result.status === 0 || !output.includes('1 failed') || !output.includes('AssertionError')) throw new Error('Noncausal result: ' + control.name + '\n' + output);
  if (readFileSync(path, 'utf8') !== original) throw new Error('Source not restored.');
  receipts.push({ name: control.name, failedAsExpected: true, sourceRestored: true });
}
console.log(JSON.stringify(receipts));
