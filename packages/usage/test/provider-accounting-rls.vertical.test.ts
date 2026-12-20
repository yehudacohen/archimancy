// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { PGlite } from '@electric-sql/pglite';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { app, applicationGraphFor, postgres, trustedContext, workflow, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import { createApplicationScopedPostgresSql } from '../../archimancy/src/postgres-scoped-sql.js';
import { frameworkMigrationSql } from '../../compiler/src/application-migrations/script.js';
import { workflowContract } from '../../compiler/src/application-workflows/contracts.js';
import { generatedWorkerSource } from '../../compiler/src/application-workflows/source.js';
import { expect, it } from 'vitest';
import { usage } from '../src/index.js';
import { applicationProviderCallState, applicationProviderCostKind, applicationUsageSchema } from '../src/schema.js';
import { applicationProviderCallPlanHashV1, bindApplicationProviderCallAccounting } from '../src/provider-accounting.js';
import { createPostgresApplicationProviderCallAccounting } from '../src/provider-accounting-postgres.js';

it('uses genuine accounting schemas/FORCE RLS under a restricted PostgreSQL engine role with admitted per-task scope', async () => {
  const application=app('neutral-accounting-rls');
  const Team=trustedContext('teamScope',{schema:type('string')});
  application.database.postgres('application',{schema:{},access:postgres.rls({context:Team,column:'principalScope',default:'required'})});
  const Usage=application.include(usage);
  application.provide(WorkflowEngine,WorkflowEngine.hatchet({provision:false,namespace:'neutral-accounting',hostPort:'hatchet:7070',apiUrl:'http://hatchet:8080',workerTokenSecret:{apiVersion:'v1',kind:'Secret',name:'neutral-worker-token'}}));
  const Run=workflow('neutral.accounting.v1',{input:type({id:'string'}),output:type({id:'string'})});
  application.workflow(Run,{identity:application.serviceIdentity('neutral-accounting-service'),providerAccounting:{provider:Usage.providerAccounting}},async input=>({id:input.id}));
  const graph=applicationGraphFor(application.composition); if (!graph) throw new Error('Missing graph');
  const callModel=graph.nodes.find(node=>node.kind==='model'&&node.name.endsWith('ProviderCall'));
  if (callModel?.kind!=='model'||!callModel.runtime?.nativeRelational?.access?.contextSchema) throw new Error('Missing selected access');
  const nativeAccess=callModel.runtime.nativeRelational.access;
  const access={...nativeAccess,contextSchema:nativeAccess.contextSchema!,default:'required' as const};
  console.info('ACCOUNTING_RLS_TEST phase=graph-ready');
  const engine=new PGlite();let sqlCalls=0;
  try {
    await engine.exec((await generateMigration(generateDrizzleJson({}),generateDrizzleJson({...applicationUsageSchema,applicationProviderCallState,applicationProviderCostKind}))).join('\n'));
    console.info('ACCOUNTING_RLS_TEST phase=schema-installed');
    await engine.exec(frameworkMigrationSql(graph.nodes.filter(node=>node.kind==='model')));
    await engine.exec('CREATE ROLE neutral_accounting NOSUPERUSER NOBYPASSRLS; GRANT USAGE ON SCHEMA public TO neutral_accounting; GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA public TO neutral_accounting; GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO neutral_accounting;');
    expect((await engine.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=$1',['neutral_accounting'])).rows).toEqual([{rolsuper:false,rolbypassrls:false}]);
    expect((await engine.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname='archimancy_provider_calls'")).rows).toEqual([{relrowsecurity:true,relforcerowsecurity:true}]);
    await engine.exec('SET ROLE neutral_accounting');
    console.info('ACCOUNTING_RLS_TEST phase=restricted-role');
    const sql:ApplicationPostgresSql={
      unsafe:async(query,parameters=[])=>{sqlCalls++;return (await engine.query<Record<string,unknown>>(query,[...parameters])).rows;},
      begin:work=>engine.transaction(transaction=>work({json:value=>value,unsafe:async(query,parameters=[])=>{sqlCalls++;return (await transaction.query<Record<string,unknown>>(query,[...parameters])).rows;}})),
      json:value=>value,end:async()=>undefined,
    };
    const raw=createPostgresApplicationProviderCallAccounting({sql});
    const bare={providerCallId:'neutral-unscoped-call',principalScope:'team-a',operationRef:'operation:neutral',provider:'neutral-provider',capability:'read',reservationRef:'reservation:neutral',startedAt:new Date().toISOString()};
    await expect(raw.begin({...bare,canonicalRequestHash:'1'.repeat(64)})).rejects.toMatchObject({code:'42501'});
    const worker=graph.nodes.find(node=>node.kind==='workflowWorker'&&node.handlers.some(ref=>graph.nodes.some(handler=>handler.id===ref.nodeId&&handler.kind==='taskHandler'&&handler.providerAccounting?.length)));
    if(worker?.kind!=='workflowWorker') throw new Error('Missing accounting worker');
    const contract=workflowContract(graph,worker);const source=generatedWorkerSource(contract);
    const start=source.indexOf('const providerAccountingSql =');const end=source.indexOf('\n});',start)+'\n});'.length;
    expect(start).toBeGreaterThan(-1);expect(end).toBeGreaterThan(start);
    const imports={leaseApplicationPostgresClient:()=>sql,requiredEnv:()=> 'neutral-unused-connection',createApplicationScopedPostgresSql,bindApplicationProviderCallAccounting,createPostgresApplicationProviderCallAccounting};
    // Execute the complete genuine generated accounting initializer/factory.
    // Pool construction is replaced by a restricted-role PGlite transaction adapter.
    const stores=new Function(...Object.keys(imports),source.slice(start,end)+'; return providerAccountingStores;')(...Object.values(imports));
    const binding=contract.providerAccountingEffects!.bindings[0]!;
    console.info('ACCOUNTING_RLS_TEST phase=emitted-factory');
    const bind=(scope:string)=>stores[binding.name]({
      principal:{id:'neutral-service'},trustedContext:{digest:'a'.repeat(64),values:{teamScope:scope}},now:()=>new Date().toISOString(),
    });
    const plan={providerCallId:'neutral-owned-call',operationRef:'operation:neutral',provider:'neutral-provider',capability:'read',reservationRef:'reservation:neutral'};
    const a=bind('team-a');const call=await a.begin({...plan,canonicalRequestHash:applicationProviderCallPlanHashV1(plan)});
    console.info('ACCOUNTING_RLS_TEST phase=same-scope-insert');
    expect(call.principalScope).toBe('team-a');expect(await a.getCall(call.ref)).toMatchObject({ref:call.ref,principalScope:'team-a'});
    const b=bind('team-b');expect(await b.getCall(call.ref)).toBeUndefined();
    const foreign=createPostgresApplicationProviderCallAccounting({sql:createApplicationScopedPostgresSql({sql,access,trustedContext:{teamScope:'team-b'}})});
    await expect(foreign.begin({...bare,providerCallId:'neutral-forged-scope',canonicalRequestHash:'2'.repeat(64)})).rejects.toMatchObject({code:'42501'});
    const before=sqlCalls;expect(()=>createApplicationScopedPostgresSql({sql,access,trustedContext:{}})).toThrow('CONTEXT_MISSING');expect(sqlCalls).toBe(before);
    expect((await engine.query('SELECT current_setting($1,true) AS scope',[access.setting])).rows).toEqual([{scope:''}]);
    console.info('ACCOUNTING_RLS_TEST phase=complete');
  } finally {await engine.close();}
},30000);
