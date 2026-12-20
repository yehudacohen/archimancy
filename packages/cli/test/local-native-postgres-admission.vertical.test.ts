import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';

test('public selected native PostgreSQL without an execution binding fails before zero-resource readiness', async () => {
  const cwd = process.cwd();
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-native-postgres-admission-'));
  try {
    const run = spawnSync(process.env.BUN_EXECUTABLE ?? 'bun', [
      'run', 'archimancy', 'dev', resolve(cwd, 'packages/compiler/test/fixtures/local-native-postgres-only-app.ts'),
      '--profile', 'local', '--no-portal', '--composition-name', 'composition', '--out-dir', outDir,
    ], { cwd, encoding: 'utf8', timeout: 60_000 });
    expect(run.error).toBeUndefined();
    expect(run.status).toBe(1);
    const output = run.stdout + run.stderr;
    expect(output).toContain('Local native operation admitted by the development API');
    expect(output).toContain('LOCAL_PROVIDER_UNRESOLVED');
    expect(output).toContain('Database.postgres.local has no admitted local supervisor execution binding');
    expect(output).not.toContain('Local application ready');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}, 75_000);

test('public two-PostgreSQL cohort remains fail closed without an operation host', async () => {
  const cwd = process.cwd();
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-native-postgres-two-admission-'));
  try {
    const run = spawnSync(process.env.BUN_EXECUTABLE ?? 'bun', [
      'run', 'archimancy', 'dev', resolve(cwd, 'packages/compiler/test/fixtures/local-native-two-postgres-app.ts'),
      '--profile', 'local', '--no-portal', '--composition-name', 'composition', '--out-dir', outDir,
    ], { cwd, encoding: 'utf8', timeout: 60_000 });
    expect(run.error).toBeUndefined();
    expect(run.status).toBe(1);
    const output = run.stdout + run.stderr;
    expect(output).toContain('Local native operation admitted by the development API');
    expect(output.match(/LOCAL_PROVIDER_UNRESOLVED/g)).toHaveLength(2);
    expect(output).toContain('Database.postgres.local has no admitted local supervisor execution binding');
    expect(output).not.toContain('Local application ready');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}, 75_000);
