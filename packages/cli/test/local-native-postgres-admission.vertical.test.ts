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
    ], { cwd, encoding: 'utf8', timeout: 120_000 });
    expect(run.error).toBeUndefined();
    expect(run.status).toBe(1);
    const output = run.stdout + run.stderr;
    expect(output).toContain('Starting native-postgres-only on Local…');
    expect(output).toContain('LOCAL_NATIVE_COMPILER_PHYSICAL_DECLARATION_INVALID');
    expect(output).toContain('Database.postgres.local');
    expect(output).not.toContain('Local application ready');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}, 150_000);

test('public two-PostgreSQL cohort remains fail closed without an operation host', async () => {
  const cwd = process.cwd();
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-native-postgres-two-admission-'));
  try {
    const run = spawnSync(process.env.BUN_EXECUTABLE ?? 'bun', [
      'run', 'archimancy', 'dev', resolve(cwd, 'packages/compiler/test/fixtures/local-native-two-postgres-app.ts'),
      '--profile', 'local', '--no-portal', '--composition-name', 'composition', '--out-dir', outDir,
    ], { cwd, encoding: 'utf8', timeout: 120_000 });
    expect(run.error).toBeUndefined();
    expect(run.status).toBe(1);
    const output = run.stdout + run.stderr;
    expect(output).toContain('Starting native-postgres-two-bindings on Local…');
    expect(output).toContain('LOCAL_NATIVE_COMPILER_PHYSICAL_DECLARATION_INVALID');
    expect(output).toContain('Database.postgres.local');
    expect(output).not.toContain('Local application ready');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}, 150_000);
