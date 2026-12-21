import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Full HTTP compiler graphs retain ESM modules; isolate the two largest cases.
const groups = [
  { name: 'http-core', pattern: '^(?!.*(?:compiles an injected provider operation|hydrates a direct ML)).*$', count: 10 },
  { name: 'provider-operation', pattern: 'compiles an injected provider operation without application runtime glue', count: 1 },
  { name: 'managed-model', pattern: 'hydrates a direct ML.model call through the qualified managed-worker provider', count: 1 },
];
const expectedCount = groups.reduce((sum, group) => sum + group.count, 0);
const output = await mkdtemp(join(tmpdir(), 'http-compiler-checks-'));
const covered = new Set();
try {
  for (const group of groups) {
    const report = join(output, `${group.name}.json`);
    const code = await new Promise((resolveCode, reject) => {
      const child = spawn(process.execPath, [resolve('node_modules/vitest/vitest.mjs'), 'run',
        'packages/compiler/test/application-http.vertical.test.ts', '--maxWorkers=1',
        '--testNamePattern', group.pattern, '--reporter=json', `--outputFile=${report}`,
      ], { cwd: process.cwd(), env: { ...process.env, TYPEKRO_LOG_LEVEL: 'fatal' }, stdio: 'inherit' });
      child.once('error', reject);
      child.once('exit', (status, signal) => signal
        ? reject(new Error(`HTTP compiler group ${group.name} terminated by ${signal}`))
        : resolveCode(status ?? 1));
    });
    assert.equal(code, 0, `HTTP compiler group ${group.name} failed`);
    const result = JSON.parse(await readFile(report, 'utf8'));
    assert.equal(result.numTotalTests, expectedCount, 'Update bounded groups when the HTTP suite changes');
    assert.equal(result.numPassedTests, group.count);
    for (const test of result.testResults.flatMap(file => file.assertionResults)) {
      if (test.status !== 'passed') continue;
      assert(!covered.has(test.fullName), `Overlapping HTTP test groups: ${test.fullName}`);
      covered.add(test.fullName);
    }
    console.log(`HTTP compiler ${group.name}: ${group.count} passed`);
  }
  assert.equal(covered.size, expectedCount, 'Every HTTP compiler case must pass exactly once');
} finally { await rm(output, { recursive: true, force: true }); }
