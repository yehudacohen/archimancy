import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import { createApplicationScopedPostgresSql } from '../src/postgres-scoped-sql.js';
import { expect, it, vi } from 'vitest';
const access = {context:'teamScope',contextSchema:{type:'string'},setting:'archimancy.context.teamScope',column:'principal_scope',default:'required' as const};
function fixture() {
  const calls: {query:string;parameters?:readonly unknown[];transaction:number}[] = []; let count = 0;
  const sql:ApplicationPostgresSql = {
    unsafe:vi.fn(async()=>{throw new Error('Raw pool SQL is forbidden for scoped effects');}),
    async begin<T>(work:(transaction:ApplicationPostgresTransactionSql)=>Promise<T>) {
      const id = ++count;
      return work({json:value=>value,unsafe:async(query,parameters)=>{calls.push({query,...(parameters?{parameters}:{}),transaction:id});return [];}});
    },json:value=>value,end:vi.fn(async()=>undefined),
  };
  return {sql,calls};
}
it('installs a validated captured context as the first statement of every read and write transaction', async () => {
  const f=fixture(); const values={teamScope:'team-a'};
  const policy={...access};
  const scoped=createApplicationScopedPostgresSql({sql:f.sql,access:policy,trustedContext:values}); values.teamScope='team-b'; policy.setting='archimancy.context.foreign';
  await scoped.unsafe('SELECT visible');
  await scoped.begin(transaction=>transaction.unsafe('INSERT owned'));
  expect(f.calls).toEqual([
    {query:'SELECT set_config($1, $2, true)',parameters:['archimancy.context.teamScope','team-a'],transaction:1},
    {query:'SELECT visible',transaction:1},
    {query:'SELECT set_config($1, $2, true)',parameters:['archimancy.context.teamScope','team-a'],transaction:2},
    {query:'INSERT owned',transaction:2},
  ]);
  expect(f.sql.unsafe).not.toHaveBeenCalled();
});
it('refuses missing/invalid required values before touching SQL and preserves explicit global/no-access policy', () => {
  const f=fixture();
  expect(()=>createApplicationScopedPostgresSql({sql:f.sql,access,trustedContext:{}})).toThrow('CONTEXT_MISSING');
  expect(()=>createApplicationScopedPostgresSql({sql:f.sql,access,trustedContext:{teamScope:7}})).toThrow('CONTEXT_INVALID');
  const getter=vi.fn(()=> 'team-a');
  expect(()=>createApplicationScopedPostgresSql({sql:f.sql,access,trustedContext:Object.defineProperty({},'teamScope',{get:getter})})).toThrow('CONTEXT_INVALID');
  expect(getter).not.toHaveBeenCalled();
  expect(f.calls).toEqual([]);expect(f.sql.unsafe).not.toHaveBeenCalled();
  expect(createApplicationScopedPostgresSql({sql:f.sql,access:{...access,default:'global'},trustedContext:{}})).toBe(f.sql);
  expect(createApplicationScopedPostgresSql({sql:f.sql,access:undefined,trustedContext:{}})).toBe(f.sql);
});
it('uses each invocation scope independently and never derives it from statement parameters', async () => {
  const f=fixture();
  const a=createApplicationScopedPostgresSql({sql:f.sql,access,trustedContext:{teamScope:'team-a'}});
  const b=createApplicationScopedPostgresSql({sql:f.sql,access,trustedContext:{teamScope:'team-b'}});
  await Promise.all([a.unsafe('INSERT claimed',['foreign-scope']),b.unsafe('SELECT visible')]);
  expect(f.calls.filter(call=>call.query.startsWith('SELECT set_config')).map(call=>call.parameters)).toEqual([
    ['archimancy.context.teamScope','team-a'],['archimancy.context.teamScope','team-b'],
  ]);
});
it('clears absent settings and installs present settings for per-model strict RLS on a mixed global-default database', async () => {
  const f = fixture();
  const globalDefaultAccess = { ...access, default: 'global' as const };
  const workspacePolicy = {
    context: 'workspaceId',
    contextSchema: { type: 'string' },
    setting: 'archimancy.context.workspaceId',
    column: 'workspace_id',
  };
  const unscoped = createApplicationScopedPostgresSql({
    sql: f.sql,
    access: globalDefaultAccess,
    modelAccess: [
      { context: access.context, contextSchema: access.contextSchema, setting: access.setting, column: access.column },
      workspacePolicy,
    ],
    trustedContext: {},
  });
  await unscoped.unsafe('SELECT visible');
  expect(f.calls).toEqual([
    { query: 'SELECT set_config($1, $2, true)', parameters: ['archimancy.context.teamScope', ''], transaction: 1 },
    { query: 'SELECT set_config($1, $2, true)', parameters: ['archimancy.context.workspaceId', ''], transaction: 1 },
    { query: 'SELECT visible', transaction: 1 },
  ]);

  f.calls.length = 0;
  const scoped = createApplicationScopedPostgresSql({
    sql: f.sql,
    access: globalDefaultAccess,
    modelAccess: [
      { context: access.context, contextSchema: access.contextSchema, setting: access.setting, column: access.column },
      workspacePolicy,
    ],
    trustedContext: { teamScope: 'team-a' },
  });
  await scoped.unsafe('SELECT owned');
  expect(f.calls).toEqual([
    { query: 'SELECT set_config($1, $2, true)', parameters: ['archimancy.context.teamScope', 'team-a'], transaction: 2 },
    { query: 'SELECT set_config($1, $2, true)', parameters: ['archimancy.context.workspaceId', ''], transaction: 2 },
    { query: 'SELECT owned', transaction: 2 },
  ]);
});
