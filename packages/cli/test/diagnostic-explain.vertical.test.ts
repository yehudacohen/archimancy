import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';

describe('archimancy explain diagnostic registry', () => {
  it('explains closed Local cache decisions from the admission observer', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'archimancy-explain-local-'));
    try {
      await writeFile(join(cwd, 'latest.json'), JSON.stringify({
        apiVersion: 'archimancy.localNativeAdmissionObservation/v1alpha1', sequence: 1,
        observation: { elapsedMs: 1290, phases: [
          { phase: 'compile-cache-hit' },
          { phase: 'LOCAL_COMPILE_CACHE_SOURCE_CHANGED' },
          { phase: 'ignored-private-data' },
        ] },
      }), { flag: 'wx', mode: 0o600 });
      const stdout: string[] = [];
      const stderr: string[] = [];
      const status = await runCli(['explain', 'local-compile', '--out-dir', '.', '--json'], {
        cwd, stdout: line => stdout.push(line), stderr: line => stderr.push(line),
      });
      expect(status).toBe(0);
      expect(stderr).toEqual([]);
      expect(JSON.parse(stdout.join(''))).toEqual({ elapsedMs: 1290,
        compileCache: ['compile-cache-hit', 'LOCAL_COMPILE_CACHE_SOURCE_CHANGED'] });
    } finally { await rm(cwd, { recursive: true, force: true }); }
  });

  it('says plainly that a cataloged code has no guidance instead of inventing some', async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = await runCli(
      ['explain', 'RESEARCH_QUERY_INVALID', '--skip-app-build'],
      {
        cwd: '/directory-that-must-not-be-read',
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
      },
    );

    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);
    expect(stdout).toEqual([
      'RESEARCH_QUERY_INVALID has no written guidance yet.',
      'Owner: package:@archimancy/research',
      'Documentation: https://archimancy.com/reference/diagnostics/research/#diagnostic-research-query-invalid',
    ]);
  });

  it('prints authored guidance with its public reference page and no repository paths', async () => {
    const stdout: string[] = [];
    const exitCode = await runCli(['explain', 'SCHEMA_UNSUPPORTED'], {
      cwd: '/directory-that-must-not-be-read',
      stdout: (line) => stdout.push(line),
      stderr: (line) => stdout.push(line),
    });

    expect(exitCode).toBe(0);
    const output = stdout.join('\n');
    expect(output).toContain('How to fix: ');
    expect(output).toContain('Documentation: https://archimancy.com/reference/diagnostics/cross-package/#diagnostic-schema-unsupported');
    expect(output).not.toMatch(/packages\/|docs-site\//u);
  });

  it.each([
    'LOCAL_DEVELOPMENT_WATCH_POLICY_UNSUPPORTED',
    'LOCAL_DEVELOPMENT_WATCHER_RETIRED',
  ])('explains watcher refusal %s', async (code) => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = await runCli(['explain', code, '--skip-app-build'], {
      cwd: '/directory-that-must-not-be-read',
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    });
    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);
    expect(stdout.join('\n')).toContain(code);
    expect(stdout.join('\n')).toContain('package:@archimancy/cli');
    expect(stdout.join('\n')).toContain(
      '#diagnostic-' + code.toLowerCase().replaceAll('_', '-'),
    );
  });

  it('fails unknown diagnostic-looking identifiers without treating them as operations', async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = await runCli(['explain', 'UNKNOWN_RELEASE_DIAGNOSTIC'], {
      cwd: '/directory-that-must-not-be-read',
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    });

    expect(exitCode).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([
      expect.stringContaining('Unknown diagnostic code'),
    ]);
  });
});
