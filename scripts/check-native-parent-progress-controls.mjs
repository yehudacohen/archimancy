import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
if (process.argv[2] !== '--run') throw new Error('Explicit --run in a clean owned checkout under the heavy-host claim required.');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const clean = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
if (clean.status !== 0 || clean.stdout.trim()) throw new Error('Clean checkout required.');
const bun = process.env.BUN_EXECUTABLE; if (!bun) throw new Error('Maintained BUN_EXECUTABLE required.');
const path = resolve(root, 'packages/server/src/local-native-claim-keeper-worker.ts'), original = readFileSync(path, 'utf8');
const anchor = 'if (parentProgressAgeMs >= maximumParentStallMs)';
if (original.split(anchor).length !== 2) throw new Error('Unique progress guard missing.');
const build = () => {
 const result = spawnSync(process.execPath, ['--max-old-space-size=8192', 'scripts/build-publishable-packages.mjs'], { cwd: root, encoding: 'utf8', timeout: 240000, maxBuffer: 1024 * 1024 });
 if (result.error || result.status !== 0) throw new Error(`Build failed: ${result.stdout} ${result.stderr}`);
};
let result;
try {
 writeFileSync(path, original.replace(anchor, 'if (false)')); build();
 result = spawnSync(bun, ['--no-env-file','run','vitest','run','--maxWorkers=1','packages/server/test/local-native-claim-keeper.vertical.test.ts','-t','progress watchdog.*blocked'], { cwd: root, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024 });
} finally { writeFileSync(path, original); build(); }
const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
if (result.error || result.status === 0 || !output.includes('1 failed') || !output.includes('AssertionError')) throw new Error(`Noncausal progress result: ${output}`);
if (readFileSync(path, 'utf8') !== original) throw new Error('Exact source not restored.');
console.log(JSON.stringify({ control:'parent-progress-guard', failedAsExpected:true, sourceRestored:true, canonicalBuildRestored:true }));
