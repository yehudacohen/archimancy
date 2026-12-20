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
  { name: 'signal-free-scope', source: 'packages/deployment-compiler/src/local-runtime-workload-contributions.ts',
    anchor: 'if (signalSlot === undefined) continue;', replacement: "if (signalSlot === undefined) throw new Error('LOCAL_RUNTIME_SIGNAL_DATABASE_AUTHORITY_AMBIGUOUS');",
    test: 'packages/deployment-compiler/test/local-runtime-workload-contributions.vertical.test.ts', title: 'signal-free.*two genuine', failures: 2 },
  { name: 'declared-signal-selection', source: 'packages/deployment-compiler/src/local-runtime-workload-contributions.ts',
    anchor: 'const candidates = scoped.filter(connection => connection.connectionEnvName === signalSlot);', replacement: 'const candidates = scoped;',
    test: 'packages/deployment-compiler/test/local-runtime-workload-contributions.vertical.test.ts', title: 'uses only the declared signal connection', failures: 1 },
  { name: 'inventory-signal-transport', source: 'packages/compiler/src/pipeline/runtime-artifact-inventory.ts',
    anchor: '...(entry.signalDatabaseConnectionEnvName !== undefined ? { signalDatabaseConnectionEnvName: entry.signalDatabaseConnectionEnvName } : {}),', replacement: '/* Control: drop the declared signal slot at inventory boundary. */',
    test: 'packages/compiler/test/runtime-artifact-inventory.vertical.test.ts', title: 'round-trips the declared workflow signal slot', failures: 1 },
  { name: 'emitter-signal-declaration', source: 'packages/compiler/src/application-workflows/emitter.ts',
    anchor: '...(contract.signalEffects ? { signalDatabaseConnectionEnvName: contract.signalEffects.database.connectionEnvName } : {}),', replacement: '/* Control: omit the actual emitted signal declaration. */',
    test: 'packages/compiler/test/native-local-signal-environment.vertical.test.ts', title: 'real native signal emitter', failures: 1 },
];
const receipts = [];
for (const control of cases) {
  const path = resolve(root, control.source), original = readFileSync(path, 'utf8');
  if (original.split(control.anchor).length !== 2) throw new Error('Unique source anchor missing: ' + control.name);
  let result;
  try {
    writeFileSync(path, original.replace(control.anchor, control.replacement));
    result = spawnSync(bun, ['--no-env-file', 'run', 'vitest', 'run', '--maxWorkers=1', control.test, '-t', control.title], { cwd: root, encoding: 'utf8', timeout: 90000, maxBuffer: 1024 * 1024 });
  } finally { writeFileSync(path, original); }
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  if (result.error || result.status === 0 || !output.includes(`${control.failures} failed`) || !output.includes('AssertionError')) throw new Error('Noncausal result: ' + control.name + '\n' + output);
  if (readFileSync(path, 'utf8') !== original) throw new Error('Source not restored: ' + control.name);
  receipts.push({ name: control.name, failedAsExpected: true, sourceRestored: true });
}
console.log(JSON.stringify(receipts));
