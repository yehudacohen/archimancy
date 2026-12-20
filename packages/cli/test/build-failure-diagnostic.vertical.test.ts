// typecast-file-boundary: the test supplies a recording CLI io.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { runCli } from '../src/cli-implementation.js';

const directories: string[] = [];

describe('build failure diagnostics', () => {
  afterAll(async () => {
    await Promise.all(directories.map((path) => rm(path, { recursive: true, force: true })));
  });

  test('prints the compiler diagnostic code and message on their own line', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-build-failure-'));
    directories.push(directory);
    await writeFile(join(directory, 'entrypoint.ts'), 'export const nothing = 1;\n');
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = await runCli(['build', join(directory, 'entrypoint.ts'), '--out-dir', join(directory, 'out')], {
      cwd: directory,
      stdout: (line: string) => stdout.push(line),
      stderr: (line: string) => stderr.push(line),
    } as never);
    expect(exitCode).toBe(1);
    // The diagnostic leads its own line; the runner's command line, which carries the whole request, never appears.
    expect(stderr.some((line) => /^[A-Z][A-Z0-9_]*[A-Z0-9]: Entrypoint does not export an operator\.$/u.test(line))).toBe(true);
    expect(stderr.filter((line) => line.includes('node-build-runner'))).toEqual([]);
  }, 120_000);
});
