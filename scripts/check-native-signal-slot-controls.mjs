import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
if (process.argv[2] !== '--run') throw new Error('Explicit --run in a clean owned checkout under the heavy-host claim required.');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const clean = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding:'utf8' });
if (clean.status !== 0 || clean.stdout.trim()) throw new Error('Clean checkout required.');
const bun = process.env.BUN_EXECUTABLE; if (!bun) throw new Error('Maintained BUN_EXECUTABLE required.');
const path = resolve(root, 'packages/deployment-compiler/src/local-runtime-workload-contributions.ts'), original = readFileSync(path, 'utf8');
const anchor = "if (!existing) connections.push({ ...selected, connectionEnvName: 'ARCHIMANCY_SIGNAL_DATABASE_URL' });";
if (original.split(anchor).length !== 2) throw new Error('Unique alias anchor missing.');
let result;
try {
 writeFileSync(path, original.replace(anchor, '/* Control: reserved SignalStore alias omitted. */'));
 result = spawnSync(bun, ['--no-env-file','run','vitest','run','--maxWorkers=1','packages/compiler/test/native-local-signal-environment.vertical.test.ts'], { cwd:root, encoding:'utf8', timeout:90000, maxBuffer:1024*1024 });
} finally { writeFileSync(path, original); }
const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
if (result.error || result.status === 0 || !output.includes('1 failed') || !output.includes('AssertionError')) throw new Error(`Noncausal result: ${output}`);
if (readFileSync(path,'utf8') !== original) throw new Error('Exact source not restored.');
console.log(JSON.stringify({ control:'native-signal-database-slot', failedAsExpected:true, realEmitter:true, sourceRestored:true }));
