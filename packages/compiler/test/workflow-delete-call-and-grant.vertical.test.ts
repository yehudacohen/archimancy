// Neutral regression: one application uses Model.delete({ identity }) as a call inside a workflow task helper, and the
// same model's Model.delete.all() grant and Model.delete.beforeCommit hook. The call binds one runtime value; the grant
// and hook forms are declarations, not callback bindings, so the generated workflow emits (no "multiple runtime values").
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { compileTypeKroComposition } from '../src/pipeline/index.js';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';

test('a model delete call, delete.all grant and delete.beforeCommit hook coexist in one workflow application', async () => {
  const directory = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-workflow-delete-forms-'));
  try {
    await mkdir(join(directory, 'migrations'));
    await writeFile(join(directory, 'migrations/0001.sql'), 'CREATE TABLE leases (id text PRIMARY KEY, owner text NOT NULL);');
    await writeFile(join(directory, 'application.ts'), `
import { app, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
const application = app('delete-forms', { namespace: 'delete-forms' });
application.provide(WorkflowEngine, WorkflowEngine.hatchet({ provision: false,
  namespace: 'delete-forms', hostPort: 'hatchet:7070', apiUrl: 'http://hatchet:8080',
  workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'worker', namespace: 'delete-forms' } }));
const leases = pgTable('leases', { id: text('id').primaryKey(), owner: text('owner').notNull() });
const database = application.database.postgres('leases', { schema: { leases }, migrations: { path: './migrations' } });
const Lease = application.model(leases, { name: 'Lease', database });
Lease.delete.beforeCommit({}, async function keepOwned(lease) {
  if (lease.value.owner === 'locked') throw new Error('locked');
});
async function release(id: string) {
  const lease = await Lease.get(id);
  if (lease) await Lease.delete({ identity: id });
}
application.workflow('leases.release.v1', {
  input: type({ id: 'string' }), output: type({ id: 'string' }),
}, { retries: 2, authority: [Lease.delete.all()], principal: input => ({ id: 'releaser:' + input.id, claims: {}, authorizationVersion: 'v1' }) },
async input => { await release(input.id); return { id: input.id }; });
export const deleteApplication = application.composition;
`);
    const result = await compileTypeKroComposition({
      entrypoint: join(directory, 'application.ts'), compositionName: 'deleteApplication',
      outDir: join(directory, 'dist'), runtimeVersionRange: '^0.1.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 240000);
