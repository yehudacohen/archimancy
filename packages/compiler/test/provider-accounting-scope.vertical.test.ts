// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { app, applicationGraphFor, postgres, trustedContext, workflow, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { usage } from '../../usage/src/index.js';
import { applicationProviderCallRef, bindApplicationProviderCallAccounting } from '../../usage/src/provider-accounting.js';
import { createPostgresApplicationProviderCallAccounting } from '../../usage/src/provider-accounting-postgres.js';
import { createApplicationScopedPostgresSql } from '../../archimancy/src/postgres-scoped-sql.js';
import type { ApplicationGraph, ApplicationModelNode } from '@archimancy/core';
import type { ApplicationPostgresSql } from '../../archimancy/src/postgres-runtime-contract.js';
import { expect, it, vi } from 'vitest';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';

function fixture() {
  const application = app('neutral-accounting-emission', { namespace: 'neutral-accounting' });
  application.provide(WorkflowEngine, WorkflowEngine.hatchet({ provision: false, namespace: 'neutral-accounting', hostPort: 'hatchet:7070', apiUrl: 'http://hatchet:8080', workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-worker-token' } }));
  const Team = trustedContext('teamScope', { schema: type('string') });
  application.database.postgres('application', { schema: {}, access: postgres.rls({ context: Team, column: 'principalScope', default: 'global' }) });
  const Usage = application.include(usage);
  const identity = application.serviceIdentity('accounting-worker');
  const Run = workflow('neutral.accounting.v1', { input: type({id:'string'}), output: type({id:'string'}) });
  application.workflow(Run, { identity, providerAccounting: { provider: Usage.providerAccounting } }, async input => ({ id: input.id }));
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing graph');
  const worker = graph.nodes.find(node => node.kind === 'workflowWorker' && node.handlers.some(reference => graph.nodes.some(handler => handler.id === reference.nodeId && handler.kind === 'taskHandler' && handler.providerAccounting?.length)));
  if (worker?.kind !== 'workflowWorker') throw new Error('Missing worker');
  return { graph, worker };
}

it('emits per-invocation accounting SQL with the selected model-required scope even over a global-default database', async () => {
  const {graph,worker} = fixture();
  const contract = workflowContract(graph,worker);
  const binding = contract.providerAccountingEffects?.bindings[0];
  expect(binding?.callModel.runtime.nativeRelational?.access?.contextSchema).toMatchObject({type:'string'});
  const source = generatedWorkerSource(contract);
  const start = source.indexOf('const providerAccountingSql =');
  const end = source.indexOf('\n});',start) + '\n});'.length;
  expect(start).toBeGreaterThan(-1); expect(end).toBeGreaterThan(start);
  expect(source).toContain('return [alias, store({');
  expect(source).not.toContain('bindApplicationProviderCallAccounting(store');
  const statements: {query:string;parameters:readonly unknown[]|undefined}[] = [];
  const sql: ApplicationPostgresSql = {
    unsafe: vi.fn(async () => { throw new Error('Scoped SQL must not use the raw pool'); }),
    begin: async work => work({json:value=>value,unsafe:async(query,parameters)=>{statements.push({query,parameters});return [];}}),
    json:value=>value,end:async()=>undefined,
  };
  const bindings = {
    postgres:()=>sql, leaseApplicationPostgresClient:()=>sql, requiredEnv:()=> 'unused-neutral-connection', createApplicationScopedPostgresSql,
    bindApplicationProviderCallAccounting,createPostgresApplicationProviderCallAccounting,
  };
  const stores = new Function(...Object.keys(bindings),source.slice(start,end)+'; return providerAccountingStores;')(...Object.values(bindings));
  const store = stores[binding!.name];
  const authority = {principal:{id:'service:neutral'},trustedContext:{digest:'a'.repeat(64),values:{teamScope:'team-a'}},now:()=>new Date().toISOString()};
  const scoped = store(authority);
  await scoped.getCall(applicationProviderCallRef('neutral-call'));
  expect(statements[0]).toEqual({query:'SELECT set_config($1, $2, true)',parameters:['archimancy.context.teamScope','team-a']});
  expect(sql.unsafe).not.toHaveBeenCalled();
  const before = statements.length;
  expect(()=>store({...authority,trustedContext:{digest:'a'.repeat(64),values:{}}})).toThrow('APPLICATION_POSTGRES_ACCESS_CONTEXT_MISSING');
  expect(statements).toHaveLength(before);
});

it('refuses missing or mismatched selected model access metadata before generating runtime SQL', () => {
  const {graph,worker} = fixture();
  const original = workflowContract(graph,worker).providerAccountingEffects!.bindings[0]!;
  const alterCost = (update: (node: ApplicationModelNode) => ApplicationModelNode): ApplicationGraph => ({...graph,nodes:graph.nodes.map(node=>node.id===original.costModel.id&&node.kind==='model'?update(node):node)});
  expect(()=>workflowContract(alterCost(node=>({...node,runtime:{...node.runtime!,nativeRelational:{...node.runtime!.nativeRelational!,access:{...node.runtime!.nativeRelational!.access!,context:'anotherScope'}}}})),worker)).toThrow('WORKFLOW_PROVIDER_ACCOUNTING_ACCESS_BINDING_MISMATCH');
  expect(()=>workflowContract(alterCost(node=>({...node,runtime:{...node.runtime!,providerNodeId:'provider.TransactionalDatabase.other'}})),worker)).toThrow('WORKFLOW_PROVIDER_ACCOUNTING_CONNECTION_BINDING_MISMATCH');
  expect(()=>workflowContract(alterCost(node=>({...node,runtime:{...node.runtime!,nativeRelational:{...node.runtime!.nativeRelational!,schema:'another_schema'}}})),worker)).toThrow('WORKFLOW_PROVIDER_ACCOUNTING_CONNECTION_BINDING_MISMATCH');
  expect(()=>workflowContract(alterCost(node=>{const {contextSchema,...access}=node.runtime!.nativeRelational!.access!;return {...node,runtime:{...node.runtime!,nativeRelational:{...node.runtime!.nativeRelational!,access}}};}),worker)).toThrow('WORKFLOW_PROVIDER_ACCOUNTING_ACCESS_SCHEMA_MISSING');
});

it('projects the same selected schema to the actual accounting adapter SQL', async () => {
  const {graph,worker} = fixture();
  const original=workflowContract(graph,worker).providerAccountingEffects!.bindings[0]!;
  // Labelled selected-graph projection fixture: both genuine accounting models
  // carry the same non-default physical schema; this tests emission, not DDL.
  const selected={...graph,nodes:graph.nodes.map(node=>node.kind==='model'&&(node.id===original.callModel.id||node.id===original.costModel.id)?{...node,runtime:{...node.runtime!,nativeRelational:{...node.runtime!.nativeRelational!,schema:'neutral_accounting'}}}:node)};
  const contract=workflowContract(selected,worker);const source=generatedWorkerSource(contract);
  const start=source.indexOf('const providerAccountingSql =');const end=source.indexOf('\n});',start)+'\n});'.length;
  const queries:string[]=[];
  const sql:ApplicationPostgresSql={unsafe:async()=>{throw new Error('Raw pool forbidden');},begin:async work=>work({json:value=>value,unsafe:async query=>{queries.push(query);return [];}}),end:async()=>undefined};
  const bindings={postgres:()=>sql,leaseApplicationPostgresClient:()=>sql,requiredEnv:()=> 'unused',createApplicationScopedPostgresSql,bindApplicationProviderCallAccounting,createPostgresApplicationProviderCallAccounting};
  const stores=new Function(...Object.keys(bindings),source.slice(start,end)+'; return providerAccountingStores;')(...Object.values(bindings));
  await stores[original.name]({principal:{id:'neutral-service'},trustedContext:{digest:'a'.repeat(64),values:{teamScope:'team-a'}},now:()=>new Date().toISOString()}).getCall(applicationProviderCallRef('neutral-read'));
  expect(queries[0]).toBe('SELECT set_config($1, $2, true)');
  expect(queries[1]).toContain('"neutral_accounting"."archimancy_provider_calls"');
});
