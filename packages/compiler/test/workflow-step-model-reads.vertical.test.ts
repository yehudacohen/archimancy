// Neutral regression: a workflow step that writes under a model grant and reads another model through count and
// aggregate. The compiler kept its own list of model methods without count and aggregate, so it bound `Entry.count`
// as a nested copy of the whole handle; the step type-checked and then failed with "aggregate is not a function".
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { compileTypeKroComposition } from '../src/pipeline/index.js';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';

test('a workflow step reads a model through count and aggregate', async () => {
  const directory = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-workflow-step-model-reads-'));
  try {
    await mkdir(join(directory, 'migrations'));
    await writeFile(join(directory, 'migrations/0001.sql'), `CREATE TABLE tallies (id text PRIMARY KEY, total integer NOT NULL);
CREATE TABLE entries (id text PRIMARY KEY, bucket text NOT NULL, amount integer NOT NULL);`);
    await writeFile(join(directory, 'application.ts'), `
import { app, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';
const application = app('step-model-reads', { namespace: 'step-model-reads' });
application.provide(WorkflowEngine, WorkflowEngine.hatchet({ provision: false,
  namespace: 'step-model-reads', hostPort: 'hatchet:7070', apiUrl: 'http://hatchet:8080',
  workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'worker', namespace: 'step-model-reads' } }));
const tallies = pgTable('tallies', { id: text('id').primaryKey(), total: integer('total').notNull() });
const entries = pgTable('entries', { id: text('id').primaryKey(), bucket: text('bucket').notNull(), amount: integer('amount').notNull() });
const database = application.database.postgres('ledger', { schema: { tallies, entries }, migrations: { path: './migrations' } });
const Tally = application.model(tallies, { name: 'Tally', database });
const Entry = application.model(entries, { name: 'Entry', database });
application.workflow('ledger.tally.v1', {
  input: type({ bucket: 'string' }), output: type({ total: 'number' }),
}, { retries: 2, authority: [Tally.create.all()], principal: input => ({ id: 'tally:' + input.bucket, claims: {}, authorizationVersion: 'v1' }) },
async input => {
  const rows = await Entry.count({ where: { bucket: input.bucket } });
  const [group] = await Entry.aggregate({ where: { bucket: input.bucket }, sum: ['amount'] });
  const total = rows === 0 ? 0 : Number(group?.sum?.amount ?? 0);
  await Tally.insert({ id: input.bucket, total });
  return { total };
});
export const tallyApplication = application.composition;
`);
    const outDir = join(directory, 'dist');
    const result = await compileTypeKroComposition({
      entrypoint: join(directory, 'application.ts'), compositionName: 'tallyApplication',
      outDir, runtimeVersionRange: '^0.1.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    const worker = await readFile(join(outDir, 'typekro/workflows/archimancy-hatchet/workflow-worker.generated.ts'), 'utf8');
    // The step binds each captured call to the handle method it names, not a nested copy of the whole handle.
    expect(worker).toContain('"Entry.count": functionNativeModelHandle("Entry")["count"]');
    expect(worker).toContain('"Entry.aggregate": functionNativeModelHandle("Entry")["aggregate"]');
    expect(worker).not.toMatch(/"Entry\.(count|aggregate)\.[A-Za-z]+":/u);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 240000);
