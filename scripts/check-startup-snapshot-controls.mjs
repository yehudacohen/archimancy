// Run only in an owned, clean checkout under the shared heavy-host claim.
// This temporarily mutates source and always restores its exact bytes.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

if (process.argv[2] !== '--run') throw new Error('Explicit --run is required under an owned heavy-host claim.');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const status = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
if (status.status !== 0 || status.stdout.trim()) throw new Error('A clean checkout is required.');
const bun = process.env.BUN_EXECUTABLE;
if (!bun) throw new Error('BUN_EXECUTABLE must name the maintained Bun runtime.');
const test = 'packages/deployment-alchemy/test/local-postgres-startup-wait-snapshot.vertical.test.ts';
const controls = [
  { name: 'aggregate-deadline', file: 'packages/deployment-alchemy/src/local-postgres-startup-wait-snapshot.ts',
    before: 'setTimeout(() => finish(true), startupWaitSnapshotBudgetMs)',
    after: 'setTimeout(() => {}, startupWaitSnapshotBudgetMs)',
    testName: 'bounds the whole snapshot' },
  { name: 'late-frontier', file: 'packages/deployment-alchemy/src/local-postgres-connection.ts',
    before: '    signal?.throwIfAborted();', after: '', all: true,
    testName: 'bounds the whole snapshot' },
  { name: 'diagnostic-close', file: 'packages/deployment-alchemy/src/local-postgres-connection.ts',
    before: "    signal?.addEventListener('abort', abort, { once: true });", after: '',
    testName: 'closes only the diagnostic SQL connection' },
];
for (const control of controls) {
  const path = resolve(root, control.file);
  const original = readFileSync(path, 'utf8');
  if (!original.includes(control.before)) throw new Error(`Control anchor missing: ${control.name}`);
  const changed = control.all ? original.split(control.before).join(control.after) : original.replace(control.before, control.after);
  let result;
  try {
    writeFileSync(path, changed);
    result = spawnSync(bun, ['--no-env-file', 'run', 'vitest', 'run', '--maxWorkers=1', '--testTimeout=1000',
      test, '-t', control.testName], { cwd: root, encoding: 'utf8', timeout: 15000, maxBuffer: 1024 * 1024 });
  } finally { writeFileSync(path, original); }
  if (readFileSync(path, 'utf8') !== original) throw new Error(`Source not restored: ${control.name}`);
  // Startup/import/runner failures are not causal evidence: require the selected
  // assertion (or deliberately unresolved deadline) to fail inside the test.
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  if (result.error || result.status === 0 || !output.includes('1 failed')
    || !/AssertionError|Test timed out/u.test(output)) throw new Error(`Noncausal control result: ${control.name}\n${output}`);
  console.log(JSON.stringify({ control: control.name, exitCode: result.status, failedAsExpected: true, restored: true }));
}
