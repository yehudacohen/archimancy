import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';

describe('archimancy build installation input', () => {
  it('exposes an authored instance manifest for profile materialization', async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = await runCli(['build', '--help'], {
      cwd: '/directory-that-must-not-be-read',
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    });

    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);
    expect(stdout.join('\n')).toContain('--instance <path>');
  });
});
