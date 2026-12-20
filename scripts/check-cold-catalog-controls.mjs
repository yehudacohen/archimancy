// Explicit source mutation in a clean owned checkout under the heavy-host claim.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
if (process.argv[2] !== '--run') throw new Error('Explicit --run and an owned heavy-host claim are required.');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const clean = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
if (clean.status !== 0 || clean.stdout.trim()) throw new Error('Clean checkout required.');
const bun = process.env.BUN_EXECUTABLE; if (!bun) throw new Error('Maintained BUN_EXECUTABLE required.');
const path = resolve(root, 'packages/operations/src/postgres.ts'), original = readFileSync(path, 'utf8');
const start = original.indexOf('  async preparationTransaction<T>(');
const body = original.indexOf('): Promise<T> {', start) + '): Promise<T> {'.length;
const end = original.indexOf('  async transaction<T>(application:', body);
if (start < 0 || body < start || end < body) throw new Error('Control anchors missing.');
const changed = original.slice(0, body) + '\n    return this.transaction(application, work);\n  }\n\n' + original.slice(end);
const live = process.argv.includes('--live');
const build = () => {
 const result = spawnSync(process.execPath, ['--max-old-space-size=8192', 'scripts/build-publishable-packages.mjs'],
  { cwd: root, encoding: 'utf8', timeout: 240000, maxBuffer: 1024 * 1024 });
 if (result.error || result.status !== 0) throw new Error(`Control build failed: ${result.stdout} ${result.stderr}`);
};
let result;
try {
 writeFileSync(path, changed);
 if (live) build();
 const args = live ? ['--no-env-file', 'run', 'vitest', 'run', '--config', 'vitest.e2e.config.ts', '--maxWorkers=1',
  'packages/server/test/local-native-application-lifetime.e2e.test.ts']
  : ['--no-env-file', 'run', 'vitest', 'run', '--maxWorkers=1', 'packages/operations/test/catalog-cold-preparation.vertical.test.ts', '-t', 'one cold writer'];
 const env = { ...process.env, ...(live ? { ARCHIMANCY_LOCAL_NATIVE_APPLICATION_LIVE: '1', ARCHIMANCY_LOCAL_NATIVE_CATALOG_WAIT_LIVE: '1' } : {}) };
 result = spawnSync(bun, args, { cwd: root, env, encoding: 'utf8', timeout: 210000, maxBuffer: 2 * 1024 * 1024 });
} finally { writeFileSync(path, original); if (live) build(); }
if (readFileSync(path, 'utf8') !== original) throw new Error('Source not restored.');
const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
const expected = live ? 'CATALOG_COLD_LATENCY_DEADLINE' : 'BLOCKING_LOCK_MUST_NOT_QUEUE';
if (result.error || result.status === 0 || !output.includes('1 failed') || !output.includes(expected)) {
 throw new Error(`Noncausal control result: ${output}`);
}
console.log(JSON.stringify({ control: 'blocking-cold-preparation', live, failedAsExpected: true,
 expectedFailure: expected, sourceRestored: true, canonicalBuildRestored: live }));
