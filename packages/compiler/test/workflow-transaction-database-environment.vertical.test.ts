// typecast-file-boundary: Generated Kubernetes resources are narrowed to the workflow worker container under test.
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

it('projects the database connection every task transaction requires into the workflow worker', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'archimancy-workflow-transaction-database-'));
  try {
    await mkdir(join(dir, 'node_modules', '@archimancy'), { recursive: true });
    await symlink(new URL('../../archimancy', import.meta.url).pathname, join(dir, 'node_modules', '@archimancy', 'archimancy'), 'dir');
    await mkdir(join(dir, 'migrations'));
    await writeFile(join(dir, 'migrations/0001_entries.sql'), 'CREATE TABLE neutral_entries (id text PRIMARY KEY, expires_at text NOT NULL);\n');
    const entrypoint = join(dir, 'application.mjs');
    await writeFile(entrypoint, `
import { app, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
const platform = app('neutral-retention', { namespace: 'neutral-retention' });
platform.provide(WorkflowEngine, WorkflowEngine.hatchet({ provision: false, namespace: 'neutral-retention', hostPort: 'hatchet:7070', apiUrl: 'http://hatchet:8080', workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'hatchet-worker', namespace: 'neutral-retention' } }));
const entries = pgTable('neutral_entries', { id: text('id').primaryKey(), expiresAt: text('expires_at').notNull() });
const database = platform.database.postgres('entries', { schema: { entries }, migrations: { path: './migrations' } });
const Entry = platform.model(entries, { name: 'Entry', database });
const retention = platform.serviceIdentity('retention');
retention.can(Entry.update.all());
platform.workflow('entries.prune.v1', {
  input: type({ id: 'string', expiresAt: 'string' }),
  output: type({ id: 'string' }),
}, { identity: retention }, async input => {
  await Entry.edit(input.id, async entry => { await entry.update({ expiresAt: input.expiresAt }); });
  return { id: input.id };
});
export const neutralRetention = platform.composition;
`);
    const result = await compileTypeKroComposition({
      entrypoint, compositionName: 'neutralRetention', outDir: join(dir, 'dist'),
      runtimeVersionRange: '^0.7.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true,
        allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;
    const artifact = result.value.artifacts.workflowArtifacts[0];
    const generated = await readFile(join(dirname(artifact?.sourcePath ?? ''), 'workflow-worker.generated.ts'), 'utf8');
    expect(generated).toContain('functionNativeTaskTransactions');
    const required = [...generated.matchAll(/databaseUrl: requiredEnv\("([A-Z0-9_]+)"\)/gu)].map(match => match[1]);
    expect(required.length).toBeGreaterThan(0);
    const deployment = result.value.artifacts.resources.find(resource => resource.kind === 'Deployment'
      && JSON.stringify(resource).includes('/app/workflow-worker.mjs'));
    const worker = (deployment?.spec as { template: { spec: { containers: { name: string; env: { name: string; valueFrom?: { secretKeyRef?: unknown } }[] }[] } } })
      .template.spec.containers.find(container => container.name === 'worker');
    for (const name of required) {
      expect(worker?.env.find(entry => entry.name === name)?.valueFrom?.secretKeyRef, name).toBeDefined();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 240_000);
