import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
if (process.argv[2] !== '--run') throw new Error('Explicit --run in the clean owned worktree under its heavy claim required.');
const root = process.cwd(), bun = process.env.BUN_EXECUTABLE;
if (!bun || spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).stdout.trim()) throw new Error('Clean checkout and maintained Bun required.');
const cases = [
 { name: 'host-emitted-readiness-flags', path: 'packages/compiler/src/application-fetch-gateway/index.ts',
   anchor: 'ready, localReady, objectStorageReady,', replacement: 'ready,',
   test: 'packages/compiler/test/application-host-local.vertical.test.ts', title: 'bundles an API host' },
 { name: 'host-parent-numeric-cause', path: 'packages/deployment-alchemy/src/application-process-resource.ts',
   anchor: ", 'remoteDependencyCount', 'pendingRemoteDependencyCount', 'firstPendingDependencyIndex'", replacement: '',
   test: 'packages/deployment-alchemy/test/application-process-resource.vertical.test.ts', title: 'classifies actual owned failed readiness body privately.*host-remote' },
];
const receipts = [];
for (const control of cases) {
 const path = resolve(root, control.path), original = readFileSync(path, 'utf8');
 if (original.split(control.anchor).length !== 2) throw new Error('Unique source anchor missing: ' + control.name);
 let result;
 try {
  writeFileSync(path, original.replace(control.anchor, control.replacement));
  result = spawnSync(bun, ['--no-env-file', 'run', 'vitest', 'run', '--maxWorkers=1', control.test, '-t', control.title],
   { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024 });
 } finally { writeFileSync(path, original); }
 const output = (result.stdout ?? '') + '\n' + (result.stderr ?? '');
 if (result.error || result.status === 0 || !output.includes('1 failed') || !output.includes('AssertionError')) throw new Error('Noncausal control: ' + control.name + '\n' + output);
 if (readFileSync(path, 'utf8') !== original) throw new Error('Source not restored');
 receipts.push({ control: control.name, failedAsExpected: true, exactSourceRestored: true });
}
console.log(JSON.stringify(receipts, null, 2));
