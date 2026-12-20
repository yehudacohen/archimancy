// Explicit mutation control for an owned clean checkout under the heavy-host claim.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
if (process.argv[2] !== '--run') throw new Error('Explicit --run and the owned heavy-host claim are required.');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const clean = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
if (clean.status !== 0 || clean.stdout.trim()) throw new Error('A clean checkout is required.');
const bun = process.env.BUN_EXECUTABLE;
if (!bun) throw new Error('BUN_EXECUTABLE must name the maintained Bun runtime.');
const path = resolve(root, 'packages/server/src/local-native-claim-keeper-worker.ts');
const original = readFileSync(path, 'utf8');
const anchor = 'void renew().catch(() => {});';
if (original.split(anchor).length !== 2) throw new Error('The independent timer anchor must occur exactly once.');
const build = () => {
 const result = spawnSync(process.execPath, ['--max-old-space-size=8192', 'scripts/build-publishable-packages.mjs'],
  { cwd: root, encoding: 'utf8', timeout: 240000, maxBuffer: 1024 * 1024 });
 if (result.error || result.status !== 0) throw new Error(`Control build failed: ${result.stdout} ${result.stderr}`);
};
let result;
try {
 writeFileSync(path, original.replace(anchor, '/* Control: independent timer renewal removed. */'));
 build();
 result = spawnSync(bun, ['--no-env-file', 'run', 'vitest', 'run', '--maxWorkers=1',
  'packages/server/test/local-native-claim-keeper.vertical.test.ts', '-t', '35-second blocked parent'],
  { cwd: root, encoding: 'utf8', timeout: 100000, maxBuffer: 1024 * 1024 });
} finally { writeFileSync(path, original); build(); }
if (readFileSync(path, 'utf8') !== original) throw new Error('Control source was not restored.');
const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
if (result.error || result.status === 0 || !output.includes('1 failed') || !output.includes('LOCAL_NATIVE_OPERATION_CLAIM_LOST')) {
 throw new Error(`Noncausal control result: ${output}`);
}
console.log(JSON.stringify({ control: 'independent-timer-renewal', failedAsExpected: true,
 reason: 'LOCAL_NATIVE_OPERATION_CLAIM_LOST after 35-second blocked parent', sourceRestored: true, canonicalBuildRestored: true }));
