import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
if (process.argv[2] !== '--run') throw new Error('Explicit --run under the owned heavy-host claim required.');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const clean = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
if (clean.status !== 0 || clean.stdout.trim()) throw new Error('Clean checkout required.');
const bun = process.env.BUN_EXECUTABLE; if (!bun) throw new Error('Maintained BUN_EXECUTABLE required.');
const path = resolve(root, 'packages/compiler/src/application-workflows/source.ts'), original = readFileSync(path, 'utf8');
const receipts = [];
for (const capability of ['AI', 'StructuredGeneration']) {
  const anchor = `throw new Error('LOCAL_WORKFLOW_CAPABILITY_SELECTION_UNRESOLVED: capability=${capability}');`;
  if (original.split(anchor).length !== 2) throw new Error('Unique refusal missing: ' + capability);
  let result;
  try {
    writeFileSync(path, original.replace(anchor, '/* Control: unresolved selector reaches runtime emission. */'));
    result = spawnSync(bun, ['--no-env-file', 'run', 'vitest', 'run', '--maxWorkers=1', 'packages/compiler/test/native-local-signal-environment.vertical.test.ts'], { cwd: root, encoding: 'utf8', timeout: 90000, maxBuffer: 1024 * 1024 });
  } finally { writeFileSync(path, original); }
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  if (result.error || result.status === 0 || !output.includes('1 failed') || !output.includes('AssertionError')) throw new Error('Noncausal result: ' + capability + '\n' + output);
  if (readFileSync(path, 'utf8') !== original) throw new Error('Source not restored.');
  receipts.push({ capability, failedAsExpected: true, sourceRestored: true });
}
console.log(JSON.stringify(receipts));
