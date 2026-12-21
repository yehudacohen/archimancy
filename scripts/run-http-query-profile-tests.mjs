import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Full compiler graphs retain ESM modules. Bound every matrix case to one process.
const cases = [
  { name: 'private-default', pattern: 'private.*default' },
  { name: 'public-default', pattern: 'public.*default' },
  { name: 'private-explicit', pattern: 'private.*explicit' },
  { name: 'public-explicit', pattern: 'public.*explicit' },
  { name: 'callback-receiver', pattern: 'preserves an exported function-native callback query on its hosted inferred receiver' },
];
const output = await mkdtemp(join(tmpdir(), 'http-query-profile-checks-'));
try {
  for (const { name, pattern } of cases) {
    const report = join(output, `${name}.json`);
    const code = await new Promise((resolveCode, reject) => {
      const child = spawn(process.execPath, [resolve('node_modules/vitest/vitest.mjs'), 'run',
        'packages/compiler/test/application-http-query-profile.vertical.test.ts', '--maxWorkers=1',
        '--testNamePattern', pattern, '--reporter=json', `--outputFile=${report}`,
      ], { cwd: process.cwd(), env: { ...process.env, TYPEKRO_LOG_LEVEL: 'fatal' }, stdio: 'inherit' });
      child.once('error', reject);
      child.once('exit', (status, signal) => signal ? reject(new Error(`Profile test ${name} terminated by ${signal}`)) : resolveCode(status ?? 1));
    });
    if (code !== 0) throw new Error(`Profile test ${name} failed with exit ${code}`);
    const result = JSON.parse(await readFile(report, 'utf8'));
    if (result.numPassedTests !== 1 || result.numTotalTests !== cases.length) {
      throw new Error(`Profile test ${name} selected unexpected test counts; update the matrix runner with the test matrix.`);
    }
    console.log(`HTTP query profile ${name}: passed`);
  }
} finally { await rm(output, { recursive: true, force: true }); }
