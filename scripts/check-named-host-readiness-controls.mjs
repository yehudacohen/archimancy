import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
if (process.argv[2] !== '--run') throw new Error('Explicit --run under a current owner heavy-host claim required.');
const root = process.cwd(), bun = process.env.BUN_EXECUTABLE;
if (!bun || spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).stdout.trim()) throw new Error('Clean owned tree and maintained Bun required.');
const cases = [
  { name: 'named-parent-projection', file: 'packages/deployment-alchemy/src/application-process-resource.ts',
    anchor: 'observed.remoteDependencies = Object.freeze(dependencies);', replacement: '/* Control: discard named receivers. */',
    test: 'packages/deployment-alchemy/test/application-process-resource.vertical.test.ts', title: 'classifies actual owned failed readiness body privately.*host-(named|legacy)', failed: 2 },
  { name: 'emitted-target-status', file: 'packages/compiler/src/application-fetch-gateway/index.ts',
    anchor: 'return { name, targetNodeId, targetWorkloadId, ready: response.ok, lastHttpStatus: response.status, observedAtUnixMs: Date.now() };', replacement: 'return { name, ready: response.ok };',
    test: 'packages/compiler/test/application-host-local.vertical.test.ts', title: 'names the slow remote readiness receiver', failed: 1 },
  { name: 'declared-receiver-edge', file: 'packages/deployment-compiler/src/local-runtime-workload-contributions.ts',
    anchor: 'if (dependency !== nodeId) dependencyNodeIds.push(dependency);', replacement: '/* Control: omit receiver readiness edge. */',
    test: 'packages/deployment-alchemy/test/application-process-resource.vertical.test.ts', title: 'keeps a host outside four startup permits', failed: 1 },
];
const receipts = [];
for (const control of cases) {
  const path = resolve(root, control.file), original = readFileSync(path, 'utf8');
  if (original.split(control.anchor).length !== 2) throw new Error('Unique anchor missing: ' + control.name);
  let result;
  try {
    writeFileSync(path, original.replace(control.anchor, control.replacement));
    result = spawnSync(bun, ['--no-env-file','run','vitest','run','--maxWorkers=1',control.test,'-t',control.title],
      { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024 });
  } finally { writeFileSync(path, original); }
  const output = (result.stdout ?? '') + '\n' + (result.stderr ?? '');
  if (result.error || result.status === 0 || !output.includes(control.failed + ' failed') || !output.includes('AssertionError')) throw new Error('Noncausal control ' + control.name + '\n' + output);
  if (readFileSync(path, 'utf8') !== original) throw new Error('Exact source not restored');
  receipts.push({ control: control.name, failedAsExpected: true, failures: control.failed, sourceRestored: true });
}
console.log(JSON.stringify(receipts, null, 2));
