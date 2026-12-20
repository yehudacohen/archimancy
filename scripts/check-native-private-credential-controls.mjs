import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
if (process.argv[2] !== '--run') throw new Error('Explicit --run in clean owned worktree under heavy claim required.');
const root = process.cwd(), bun = process.env.BUN_EXECUTABLE;
if (!bun || spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).stdout.trim()) throw new Error('Clean checkout and maintained Bun required.');
const cases = [
  { name: 'typed-materialized-configuration', file: 'packages/deployment-compiler/src/selected-implementation-execution.ts',
    before: 'const expectedConfiguration = input.configuration && implementation',
    after: 'const expectedConfiguration = false',
    test: 'packages/deployment-compiler/test/local-private-credentials.vertical.test.ts', filter: 'binds a typed materialized graph' },
  { name: 'private-redaction-before-spawn', file: 'packages/deployment-alchemy/src/application-process-resource.ts',
    mutate(source) {
      const begin = source.indexOf("          // Reuse Alchemy's streaming redactor");
      const end = source.indexOf('          const owned =', begin);
      if (begin < 0 || end < begin || source.indexOf("          // Reuse Alchemy's streaming redactor", begin + 1) >= 0) throw new Error('Unique pre-spawn redactor required');
      const block = source.slice(begin, end);
      const without = source.slice(0, begin) + source.slice(end);
      const insertion = without.indexOf('          const startupDiagnostic:', begin);
      if (insertion < 0) throw new Error('Post-spawn diagnostic anchor required');
      return without.slice(0, insertion) + block + without.slice(insertion);
    },
    test: 'packages/deployment-alchemy/test/application-process-resource.vertical.test.ts', filter: 'refuses a private redactor failure' },
  { name: 'exact-runtime-graph-binding', file: 'packages/deployment-compiler/src/local-runtime-workload-contributions.ts',
    before: '|| credentialSelection.graphDigest !== digestApplicationDeploymentValue(graph)', after: '|| false',
    test: 'packages/deployment-compiler/test/local-private-credentials.vertical.test.ts', filter: 'binds only the reached process' },
  { name: 'credential-projection-refusal', file: 'packages/deployment-compiler/src/local-runtime-workload-contributions.ts',
    before: '|| (runtime.credentials.length > 0 && !privateCredentials.has(implementationId))', after: '|| false',
    test: 'packages/deployment-compiler/test/local-private-credentials.vertical.test.ts', filter: 'binds only the reached process' },
  { name: 'per-artifact-emission-membership', file: 'packages/compiler/src/pipeline/native-private-credential-references.ts',
    before: "if (digestApplicationDeploymentValue(emitted) !== digestApplicationDeploymentValue(expected)) fail('EMISSION_MEMBERSHIP_MISMATCH');",
    after: "if (false) fail('EMISSION_MEMBERSHIP_MISMATCH');",
    test: 'packages/deployment-compiler/test/local-private-credentials.vertical.test.ts', filter: 'binds only the reached process' },
  { name: 'native-emitted-credential-read', file: 'packages/compiler/src/application-workflows/source.ts',
    before: 'const native = nativePrivateCredentialReference(provider.implementationId, credentialRuntime, credential.alias, artifact);',
    after: 'const native = undefined;', test: 'packages/compiler/test/native-private-credential-hydration.vertical.test.ts',
    filter: 'hydrates' },
];
const results = [];
for (const control of cases) {
  const file = resolve(root, control.file), original = readFileSync(file, 'utf8');
  if (!control.mutate && original.split(control.before).length !== 2) throw new Error('Unique control anchor required: ' + control.name);
  let result;
  try {
    writeFileSync(file, control.mutate ? control.mutate(original) : original.replace(control.before, control.after));
    result = spawnSync(bun, ['--no-env-file', 'run', 'vitest', 'run', '--maxWorkers=1', control.test, '-t', control.filter],
      { cwd: root, encoding: 'utf8', timeout: 180000, maxBuffer: 1024 * 1024 });
  } finally { writeFileSync(file, original); }
  const output = (result.stdout ?? '') + '\n' + (result.stderr ?? '');
  if (result.error || result.status === 0 || !/\b1 failed\b/u.test(output) || !/FAIL|AssertionError/u.test(output)) throw new Error('Noncausal control ' + control.name + ':\n' + output);
  if (readFileSync(file, 'utf8') !== original) throw new Error('Exact source not restored');
  results.push({ control: control.name, failedTests: 1, failedAsExpected: true, sourceRestored: true });
}
console.log(JSON.stringify(results, null, 2));
