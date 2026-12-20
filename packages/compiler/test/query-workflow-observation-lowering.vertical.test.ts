// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { app, applicationGraphFor } from '@archimancy/archimancy';
import type { ApplicationQueryNode } from '@archimancy/core';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { transform } from 'esbuild';
import { expect, it } from 'vitest';
import { writeQueryCallbackModule } from '../src/application-reactive/index.js';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';

// Labelled neutral equivalent of lost callback-provenance after minification:
// an emitted query dependency retains a parent/child authoring declaration but
// the child callback has 17 names whose original module scope was not retained.
const rawDependencies = `
const Prepare = application.workflow('neutral.prepare.v1', { input: type({id: 'string'}), output: type({id: 'string'}) },
  async input => ({ id: input.id, value: a+b+c+d+e+f+g+h+i+j+k+l+m+n+o+p+q }));
const Root = application.workflow('neutral.root.v1', { input: type({id: 'string'}), output: type({id: 'string'}) },
  async input => await Prepare(input));
`;
const callback = `async ({input}) => { const run = await Root.attach({provider:'workflow',workflow:Root.definition.id,run:input.run}, input.admittedAt); return {phase:(await run.observe({timeoutMs:1000})).phase}; }`;

it('reproduces the public authoring validation failure for all 17 unavailable callback names', async () => {
  const application = app('neutral-lost-workflow-provenance');
  const compiled = await transform(rawDependencies, { loader: 'ts', format: 'cjs', target: 'node22', minify: true });
  let error: unknown;
  try { runInNewContext(compiled.code, { application, type }); } catch (cause) { error = cause; }
  expect(error).toBeInstanceOf(Error);
  const message = (error as Error).message;
  expect(message).toContain('references module-scope identifier(s)');
  const missing = message.split('generated runtime: ')[1]?.split('. Move ')[0]?.split(', ');
  expect(missing).toEqual('abcdefghijklmnopq'.split(''));
  expect(missing).toHaveLength(17);
});

it('removes the captured parent before dependency traversal and executes the focused emitted callback without authoring replay', async () => {
  const application = app('neutral-focused-workflow-query');
  const records = pgTable('neutral_workflow_query_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('records', { schema: { records } });
  const Record = application.model(records, { name: 'Record', database });
  const Root = application.workflow('neutral.root.v1', { input: type({id:'string'}), output:type({id:'string'}) }, async input => input);
  const Read = application.query('neutral.status.v1', { input:type({run:'string',admittedAt:'string'}), output:type({phase:'string'}),
    database, reads:[Record], authorize:()=>true, run:async()=>({phase:'unused'}) });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing genuine neutral graph.');
  const query = graph.nodes.find(node => node.kind === 'query' && node.id === `query.${Read.id}`);
  const workflow = graph.nodes.find(node => node.kind === 'workflow' && node.name === Root.definition.id);
  const handler = graph.nodes.find(node => node.kind === 'workflowHandler' && node.workflow.nodeId === workflow?.id);
  if (query?.kind !== 'query' || workflow?.kind !== 'workflow' || handler?.kind !== 'workflowHandler') throw new Error('Missing selected neutral query/workflow.');
  // Prototype graph binding, never issued as native/private runtime authority.
  const bound: ApplicationQueryNode = { ...query, handlerSource:callback,
    workflowObservationBindings:[{identifier:'Root',workflow:{nodeId:workflow.id},workflowEngine:handler.workflowEngine,methods:['attach','observe']}] };
  const root = await mkdtemp(join(await workspaceScratchRoot(), '.neutral-query-observer-lowering-'));
  try {
    const name = `run-${createHash('sha256').update(query.id).digest('hex').slice(0,12)}`;
    await writeQueryCallbackModule(root,name,callback,{source:rawDependencies,resolveDir:process.cwd()},bound,graph);
    const emitted = await readFile(join(root,`${name}.generated.ts`),'utf8');
    const minified = await transform(emitted,{loader:'ts',format:'cjs',target:'node22',minify:true});
    const module = {exports:{}};
    runInNewContext(minified.code,{module,exports:module.exports,application,type});
    const createCallback = Reflect.get(module.exports,'createCallback'); expect(typeof createCallback).toBe('function');
    const observation = {observe:async()=>({phase:'Running'})};
    const requests: unknown[] = [];
    const run = createCallback({Root:Object.freeze({definition:Object.freeze({id:Root.definition.id}),attach:async(...args:unknown[])=>{requests.push(args);return observation;}})});
    await expect(run({input:{run:'neutral-reference',admittedAt:'2026-10-14T12:00:00Z'}})).resolves.toEqual({phase:'Running'});
    expect(requests).toHaveLength(1);
    expect(emitted).not.toContain('.workflow('); expect(emitted).not.toContain('Prepare'); expect(emitted).toContain('createCallback');
    expect(requests[0]).toEqual([{provider:'workflow',workflow:Root.definition.id,run:'neutral-reference'},'2026-10-14T12:00:00Z']);
  } finally { await rm(root,{recursive:true,force:true}); }
});
