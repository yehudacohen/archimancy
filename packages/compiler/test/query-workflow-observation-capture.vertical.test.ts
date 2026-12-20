import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { discoverApplicationGraph } from '../src/pipeline/index.js';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';

it('refuses a real instrumented root-observation query before generating a runtime bundle', async () => {
  const directory = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-query-workflow-capture-'));
  try {
    const entrypoint = join(directory, 'application.ts');
    await writeFile(entrypoint, `
import { app } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
const application = app('neutral-query-workflow-capture');
const records = pgTable('inspection_records', { id: text('id').primaryKey() });
const database = application.database.postgres('records', { schema: { records } });
const Record = application.model(records, { name: 'Record', database });
const marker = 'neutral-inspection';
const prepare = async input => ({ id: input.id, marker });
const Prepare = application.workflow('neutral.prepare.v1', {
  input: type({ id: 'string' }), output: type({ id: 'string', marker: 'string' }),
}, prepare);
const Root = application.workflow('neutral.root.v1', {
  input: type({ id: 'string' }), output: type({ id: 'string', marker: 'string' }),
}, async input => await Prepare(input, { idempotencyKey: input.id }));
const Status = Record.view('workflowStatus', {
  input: type({ run: 'string', admittedAt: 'string' }), output: type({ phase: 'string' }), database,
  authorize: () => true,
  run: async ({ input }) => {
    const run = await Root.attach({ provider: 'workflow', workflow: Root.definition.id, run: input.run }, input.admittedAt);
    return { phase: (await run.observe({ timeoutMs: 1000 })).phase };
  },
});
application.gateway('inspections', { queries: [Status] });
export const composition = application.composition;
`);
    const started = performance.now();
    const result = await discoverApplicationGraph(entrypoint, 'composition');
    const timeToFirstFailureMs = performance.now() - started;
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected an unsupported workflow query to refuse.');
    expect(result.error.message).toContain('APPLICATION_QUERY_WORKFLOW_OBSERVATION_UNLOWERED');
    expect(result.error.message).toContain('query=Record.workflowStatus binding=Root phase=query-dependency-capture');
    const observation = { code: 'APPLICATION_QUERY_WORKFLOW_OBSERVATION_UNLOWERED', phase: 'query-dependency-capture', timeToFirstFailureMs, runtimeEmissionRequested: false };
    const receipt = process.env.ARCHIMANCY_QUERY_CAPTURE_RECEIPT;
    if (receipt) await writeFile(receipt, JSON.stringify(observation) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify(observation));
  } finally { await rm(directory, { recursive: true, force: true }); }
});
