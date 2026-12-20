import { chmod, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { assertApplicationLocalPostgresCredentialSources, createApplicationLocalPostgresArtifacts, readApplicationLocalPostgresArtifacts } from '../src/local-postgres-artifacts.js';

it('preserves credentials across retained admission and refuses competing creation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-pg-artifacts-'));
  try {
    const directory = join(root, 'database');
    const attempts = await Promise.allSettled([createApplicationLocalPostgresArtifacts(directory, 'archimancy_runtime'), createApplicationLocalPostgresArtifacts(directory, 'archimancy_runtime')]);
    expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter(result => result.status === 'rejected')).toHaveLength(1);
    const artifacts = await readApplicationLocalPostgresArtifacts(directory);
    const administrator = await readFile(artifacts.credentialFile, 'utf8');
    const runtime = await readFile(artifacts.runtimeBootstrap.credentialFile, 'utf8');
    expect(administrator).toMatch(/^[a-f0-9]{64}$/u);
    expect(runtime).toMatch(/^[a-f0-9]{64}$/u);
    expect(administrator).not.toBe(runtime);
    expect(JSON.stringify(artifacts)).not.toContain(administrator);
    expect(JSON.stringify(artifacts)).not.toContain(runtime);
    expect(await readApplicationLocalPostgresArtifacts(directory)).toEqual(artifacts);
    expect(await readFile(artifacts.runtimeBootstrap.credentialFile, 'utf8')).toBe(runtime);
    await unlink(artifacts.runtimeBootstrap.credentialFile);
    await expect(readApplicationLocalPostgresArtifacts(directory)).rejects.toThrow('not regenerated');
    await expect(createApplicationLocalPostgresArtifacts(directory, 'archimancy_runtime')).rejects.toThrow('preserve the directory');
    await expect(readFile(artifacts.runtimeBootstrap.credentialFile)).rejects.toThrow();
    expect(await readFile(artifacts.credentialFile, 'utf8')).toBe(administrator);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('records the runtime role the database is created with, including the legacy name of a retained one', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-pg-artifacts-'));
  try {
    const named = 'archimancy_r_0123456789abcdef0123';
    expect((await createApplicationLocalPostgresArtifacts(join(root, 'named'), named)).runtimeRole).toBe(named);
    expect((await readApplicationLocalPostgresArtifacts(join(root, 'named'))).runtimeRole).toBe(named);
    const legacy = await createApplicationLocalPostgresArtifacts(join(root, 'legacy'), 'archimancy_runtime');
    expect(await readFile(legacy.runtimeBootstrap.scriptFile, 'utf8')).toContain('CREATE ROLE archimancy_runtime LOGIN');
    expect((await readApplicationLocalPostgresArtifacts(join(root, 'legacy'))).runtimeRole).toBe('archimancy_runtime');
    await expect(createApplicationLocalPostgresArtifacts(join(root, 'other'), 'postgres')).rejects.toThrow('preserve the directory');
    const script = await readFile(legacy.runtimeBootstrap.scriptFile, 'utf8');
    await writeFile(legacy.runtimeBootstrap.scriptFile, script.replaceAll('archimancy_runtime', 'archimancy_r_0123456789abcdef012x'));
    await expect(readApplicationLocalPostgresArtifacts(join(root, 'legacy'))).rejects.toThrow('migration');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('rejects exposed, redirected and changed retained artifacts without rewriting them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-pg-artifacts-'));
  try {
    const directory = join(root, 'database');
    const artifacts = await createApplicationLocalPostgresArtifacts(directory, 'archimancy_runtime');
    await chmod(artifacts.credentialFile, 0o644);
    await expect(readApplicationLocalPostgresArtifacts(directory)).rejects.toThrow('unsafe');
    await chmod(artifacts.credentialFile, 0o600);
    await symlink(directory, join(root, 'redirect'));
    await expect(readApplicationLocalPostgresArtifacts(join(root, 'redirect'))).rejects.toThrow('unsafe');
    await writeFile(artifacts.runtimeBootstrap.scriptFile, 'unrecognized script');
    await expect(readApplicationLocalPostgresArtifacts(directory)).rejects.toThrow('migration');
    expect(await readFile(artifacts.runtimeBootstrap.scriptFile, 'utf8')).toBe('unrecognized script');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('fences each private creation effect and preserves a partial result for explicit recovery', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-pg-artifacts-'));
  try {
    const directory = join(root, 'database');
    let checks = 0;
    await expect(createApplicationLocalPostgresArtifacts(directory, 'archimancy_runtime', async () => {
      if (++checks === 2) throw new Error('stale lease after directory creation');
    })).rejects.toThrow('preserve the directory');
    await expect(readApplicationLocalPostgresArtifacts(directory)).rejects.toThrow('not regenerated');
    await expect(createApplicationLocalPostgresArtifacts(directory, 'archimancy_runtime')).rejects.toThrow('preserve the directory');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('materializes only selected environment Secret references into private files without disclosure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-pg-secret-source-'));
  const adminKey = 'ARCHIMANCY_TEST_NATIVE_ADMIN_C1629';
  const runtimeKey = 'ARCHIMANCY_TEST_NATIVE_RUNTIME_C1629';
  const previous = [process.env[adminKey], process.env[runtimeKey]];
  const admin = 'admin-c1629-opaque-secret';
  const runtime = 'runtime-c1629-opaque-secret';
  // typecast: Literal environment-source tags exercise the private artifact contract without an untyped caller value.
  const sources = { administrator: { source: 'environment' as const, reference: adminKey },
    // typecast: The second fixed environment source is independently tagged for this secret-identity regression.
    runtime: { source: 'environment' as const, reference: runtimeKey } };
  try {
    expect(() => assertApplicationLocalPostgresCredentialSources(sources)).toThrow('SOURCE_UNAVAILABLE');
    process.env[adminKey] = admin;
    process.env[runtimeKey] = runtime;
    const directory = join(root, 'database');
    const files = await createApplicationLocalPostgresArtifacts(directory, 'archimancy_runtime', async () => {}, sources);
    expect(await readFile(files.credentialFile, 'utf8')).toBe(admin);
    expect(await readFile(files.runtimeBootstrap.credentialFile, 'utf8')).toBe(runtime);
    expect(JSON.stringify(files)).not.toMatch(/opaque-secret/u);
    process.env[adminKey] = 'replacement-is-not-rotation';
    expect(await readApplicationLocalPostgresArtifacts(directory)).toEqual(files);
    expect(await readFile(files.credentialFile, 'utf8')).toBe(admin);
    await expect(createApplicationLocalPostgresArtifacts(directory, 'archimancy_runtime', async () => {}, sources))
      .rejects.toThrow('preserve the directory');
    process.env[runtimeKey] = process.env[adminKey];
    await expect(createApplicationLocalPostgresArtifacts(join(root, 'duplicate'), 'archimancy_runtime', async () => {}, sources))
      .rejects.toThrow('preserve the directory');
    expect(JSON.stringify(sources)).not.toContain(admin);
  } finally {
    for (const [index, key] of [adminKey, runtimeKey].entries()) {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    }
    await rm(root, { recursive: true, force: true });
  }
});
