import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
if (process.argv[2] !== '--run') throw new Error('Explicit --run under owned heavy-host claim required.');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const clean = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
if (clean.status !== 0 || clean.stdout.trim()) throw new Error('Clean checkout required.');
const bun = process.env.BUN_EXECUTABLE; if (!bun) throw new Error('Maintained BUN_EXECUTABLE required.');
const path = resolve(root, 'packages/compiler/src/application-workflows/emitter.ts'), original = readFileSync(path, 'utf8');
const anchor = "...(executionTarget === 'local' && contract.actorEffects ? [{ nodeId: contract.actorEffects.applicationHostNodeId,";
if (original.split(anchor).length !== 2) throw new Error('Unique actor endpoint anchor missing.');
let result;
try {
  writeFileSync(path, original.replace(anchor, "...(false && contract.actorEffects ? [{ nodeId: contract.actorEffects.applicationHostNodeId,"));
  result = spawnSync(bun, ['--no-env-file', 'run', 'vitest', 'run', '--maxWorkers=1', 'packages/compiler/test/application-workflows.vertical.test.ts', '-t', 'hydrates direct actor calls'], { cwd: root, encoding: 'utf8', timeout: 90000, maxBuffer: 1024 * 1024 });
} finally { writeFileSync(path, original); }
const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
if (result.error || result.status === 0 || !output.includes('1 failed') || !output.includes('AssertionError')) throw new Error('Noncausal actor endpoint result: '+output);
if (readFileSync(path, 'utf8') !== original) throw new Error('Exact source not restored.');
console.log(JSON.stringify({ control: 'native-actor-endpoint', failedAsExpected: true, sourceRestored: true }));
