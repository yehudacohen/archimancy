import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
if (process.argv[2] !== '--run') throw new Error('Explicit --run in a clean owned checkout required.');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const clean = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
if (clean.status !== 0 || clean.stdout.trim()) throw new Error('Clean checkout required.');
const bun = process.env.BUN_EXECUTABLE; if (!bun) throw new Error('Maintained BUN_EXECUTABLE required.');
const path = resolve(root, 'packages/compiler/src/generated-compressed-json.ts'), original = readFileSync(path, 'utf8');
const anchor = 'if (found) { entries.delete(key);';
if (original.split(anchor).length !== 2) throw new Error('Unique memo-hit anchor missing.');
let result;
try {
 writeFileSync(path, original.replace(anchor, 'if (false) { entries.delete(key);'));
 result = spawnSync(bun, ['--no-env-file','run','vitest','run','--maxWorkers=1','packages/compiler/test/generated-json-render-memo.vertical.test.ts','-t','reuses the exact emitted bytes'], { cwd: root, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024 });
} finally { writeFileSync(path, original); }
const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
if (result.error || result.status === 0 || !output.includes('1 failed') || !output.includes('AssertionError')) throw new Error(`Noncausal memo result: ${output}`);
if (readFileSync(path, 'utf8') !== original) throw new Error('Source not restored.');
console.log(JSON.stringify({ control:'exact-json-memo-hit', failedAsExpected:true, sourceRestored:true }));
