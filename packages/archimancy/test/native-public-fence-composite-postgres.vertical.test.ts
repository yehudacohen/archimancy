// typecast-file-boundary: compiler-owned model/event descriptors are narrowed once into the neutral test's owning SQL runtime.
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import postgresClient from 'postgres';
import { sql } from 'drizzle-orm';
import { pgSchema, pgPolicy, primaryKey, text, uuid, bigint, boolean, jsonb } from 'drizzle-orm/pg-core';
import { type } from 'arktype';
import { expect, it, vi } from 'vitest';
import { canonicalJsonV1String, type ApplicationModelNode } from '@archimancy/core';
import { app, applicationGraphFor, trustedContext, postgres as postgresAccess } from '../src/index.js';
import { applicationRequestContextValues } from '../src/command-principal.js';
import { applicationRelationalChangeScopes } from '../src/relational-runtime.js';
import { getRequiredDrizzleApplicationModelFacet } from '../src/native-models.js';
import { withApplicationNativeModelTransactionRuntime } from '../src/native-model-execution.js';
import { applicationModelMigrationSql, type ApplicationRuntimeModelContract } from '../src/application-models.js';
import { closePostgresModelCommandRuntime, executeFunctionNativePostgresModelEdit,
  type FunctionNativePostgresModelEditExecution, type PostgresModelCommandEventDefinition } from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import { frameworkMigrationSql } from '../../compiler/src/application-migrations/script.js';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';

const adapter = vi.hoisted((): { client?: ApplicationPostgresSql } => ({}));
vi.mock('../src/postgres-runtime-loader.js', () => ({
  createApplicationPostgresSql: async () => {
    if (!adapter.client) throw new Error('Missing owned two-connection PostgreSQL fixture');
    return adapter.client;
  },
}));
const databaseUrl = process.env.ARCHIMANCY_G05_POSTGRES_DATABASE_URL;
interface Receipt { operationId: string; revision: number; recordedAt: string }
function bounded<T>(promise: Promise<T>, label: string, ms = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([promise, new Promise<T>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(label)), ms); })])
    .finally(() => { if (timer) clearTimeout(timer); });
}

// Actual SQL lock/RLS/clock qualification in an explicitly supplied isolated DB.
// Deterministic test identity is not real user admission or an original financial journey.
it.skipIf(!databaseUrl)('locks a real public fence before empty private composite scope and preserves principal+workspace RLS', async () => {
  const namespace = `g05_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const role = `${namespace}_actor`;
  const quote = (name: string) => { if (!/^[a-z_][a-z0-9_]*$/u.test(name)) throw new Error('Invalid owned fixture identifier'); return `"${name}"`; };
  const qschema = quote(namespace), qrole = quote(role);
  const A = postgresClient(databaseUrl!, { max: 1, prepare: false });
  const B = postgresClient(databaseUrl!, { max: 1, prepare: false });
  const owner = 'neutral-owner';
  const workspace = 'same-workspace';
  const operationId = randomUUID();
  const pg = pgSchema(namespace);
  const scopeColumns = () => ({ principal: text('principal_id').notNull(), workspace: text('workspace_scope').notNull(), domain: text('domain_key').notNull() });
  const ownership = (table: { principal: unknown; workspace: unknown; domain: unknown }) => pgPolicy('owned_scope', {
    as: 'permissive', for: 'all',
    using: sql`${table.principal} = coalesce(nullif(current_setting('archimancy.principal.causal_id', true), ''), nullif(current_setting('archimancy.principal.id', true), '')) AND ${table.workspace} = current_setting('archimancy.context.workspaceId', true) AND ${table.domain} = 'private'`,
    withCheck: sql`${table.principal} = coalesce(nullif(current_setting('archimancy.principal.causal_id', true), ''), nullif(current_setting('archimancy.principal.id', true), '')) AND ${table.workspace} = current_setting('archimancy.context.workspaceId', true) AND ${table.domain} = 'private'`,
  });
  const fenceTable = pg.table('public_fence', { id: text('id').primaryKey(), eligible: boolean('eligible').notNull() });
  const stateTable = pg.table('private_states', { ...scopeColumns(), revision: bigint('revision', { mode: 'number' }).notNull() },
    c => [primaryKey({ columns: [c.principal, c.workspace, c.domain] }), ownership(c)]).enableRLS();
  const operationTable = pg.table('private_operations', { ...scopeColumns(), operationId: uuid('operation_id').notNull(),
    canonicalInput: text('canonical_input').notNull(), inputDigest: text('input_digest').notNull(), receipt: jsonb('receipt').$type<Receipt>().notNull() },
    c => [primaryKey({ columns: [c.principal, c.workspace, c.domain, c.operationId] }), ownership(c)]).enableRLS();
  const application = app('neutral-real-first-record');
  const Workspace = trustedContext('workspaceId', { schema: type('string') });
  const database = application.database.postgres('neutral', { schema: { fenceTable, stateTable, operationTable },
    access: postgresAccess.rls({ context: Workspace, column: 'workspace' }) });
  const Fence = application.model(fenceTable, { name: 'NeutralPublicFence', database, access: 'global', revision: false });
  const States = application.model(stateTable, { name: 'NeutralPrivateState', database, access: 'required', revision: false,
    identity: ['principal', 'workspace', 'domain'] as const });
  const Operations = application.model(operationTable, { name: 'NeutralPrivateOperation', database, access: 'required', revision: false,
    identity: ['principal', 'workspace', 'domain', 'operationId'] as const });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing registered fixture graph');
  const nodes = graph.nodes.filter((node): node is ApplicationModelNode => node.kind === 'model');
  const runtime = (name: string): ApplicationRuntimeModelContract => {
    const node = nodes.find(node => node.name === name);
    if (!node?.runtime) throw new Error(`Missing exact registered runtime ${name}`);
    return node.runtime as ApplicationRuntimeModelContract;
  };
  const publicModel = runtime(getRequiredDrizzleApplicationModelFacet(Fence).name);
  const privateModels = [runtime(getRequiredDrizzleApplicationModelFacet(States).name), runtime(getRequiredDrizzleApplicationModelFacet(Operations).name)];
  const principal = testApplicationPrincipal(owner, { trustedContext: { workspaceId: workspace } });
  const values = applicationRequestContextValues(principal, principal.authorityRevision, { workspaceId: workspace });
  const changeScopes = applicationRelationalChangeScopes({ values, digestSecret: 'neutral-owned-fixture-only' });
  const context = { values, changeScopes, digest: createHash('sha256').update(canonicalJsonV1String([owner, workspace, 'private'])).digest('hex') };
  const scopeKey = { principal: owner, workspace, domain: 'private' };
  const operationKey = { ...scopeKey, operationId };
  const input = { operationId, declaration: { value: 'original' } };
  const canonicalInput = canonicalJsonV1String(input);
  const inputDigest = createHash('sha256').update(canonicalInput).digest('hex');
  const trace: Array<{ query: string; parameters: readonly unknown[] }> = [];
  let handlerCalls = 0, releasePublic: (() => void) | undefined;
  let schemaCreated = false, roleCreated = false, endedB = false;
  let holding: Promise<unknown> | undefined, operation: Promise<Receipt> | undefined;
  let heldA: ApplicationPostgresTransactionSql | undefined;
  let publicReadSubmitted: (() => void) | undefined;
  const submitted = new Promise<void>(resolve => { publicReadSubmitted = resolve; });
  const narrow = (raw: Pick<typeof B, 'unsafe' | 'json'>): ApplicationPostgresTransactionSql => ({
    json: value => raw.json(value as never),
    async unsafe(query, parameters = []) {
      trace.push({ query, parameters });
      if (query.includes(`FROM ${qschema}."public_fence"`) && query.includes('FOR UPDATE')) publicReadSubmitted?.();
      return [...await raw.unsafe(query, [...parameters] as never[])];
    },
  });
  try {
    await A.unsafe(`CREATE SCHEMA ${qschema}`); schemaCreated = true;
    await A.unsafe(`SET search_path TO ${qschema}, public`);
    await B.unsafe(`SET search_path TO ${qschema}, public`);
    await A.unsafe(`CREATE TABLE ${qschema}.public_fence (id text PRIMARY KEY, eligible boolean NOT NULL)`);
    await A.unsafe(`INSERT INTO ${qschema}.public_fence VALUES ('catalog', true)`);
    await A.unsafe(`CREATE TABLE ${qschema}.private_states (principal_id text NOT NULL, workspace_scope text NOT NULL,
      domain_key text NOT NULL, revision bigint NOT NULL, PRIMARY KEY(principal_id,workspace_scope,domain_key))`);
    await A.unsafe(`CREATE TABLE ${qschema}.private_operations (principal_id text NOT NULL, workspace_scope text NOT NULL,
      domain_key text NOT NULL, operation_id uuid NOT NULL, canonical_input text NOT NULL, input_digest text NOT NULL,
      receipt jsonb NOT NULL, PRIMARY KEY(principal_id,workspace_scope,domain_key,operation_id))`);
    // Original stricter permissive policies exist BEFORE the real framework supplemental migration.
    for (const model of privateModels) {
      const policy = model.nativeRelational?.access?.policies?.find(policy => policy.name === 'owned_scope');
      if (!policy?.using || !policy.withCheck) throw new Error('Missing captured principal+workspace policy');
      await A.unsafe(`ALTER TABLE ${qschema}.${quote(model.tableName)} ENABLE ROW LEVEL SECURITY`);
      await A.unsafe(`ALTER TABLE ${qschema}.${quote(model.tableName)} FORCE ROW LEVEL SECURITY`);
      await A.unsafe(`CREATE POLICY "owned_scope" ON ${qschema}.${quote(model.tableName)} AS PERMISSIVE FOR ALL USING (${policy.using}) WITH CHECK (${policy.withCheck})`);
    }
    await A.unsafe(applicationModelMigrationSql(publicModel));
    const framework = frameworkMigrationSql(nodes);
    expect(framework).toContain('AS RESTRICTIVE');
    await A.unsafe(framework);
    const policies = await A.unsafe(`SELECT tablename, policyname, permissive FROM pg_policies WHERE schemaname=$1 ORDER BY tablename,policyname`, [namespace]);
    for (const model of privateModels) {
      expect(policies.filter(policy => policy.tablename === model.tableName && policy.permissive === 'RESTRICTIVE')).toHaveLength(1);
      expect(policies.filter(policy => policy.tablename === model.tableName && policy.policyname === 'owned_scope' && policy.permissive === 'PERMISSIVE')).toHaveLength(1);
    }
    await A.unsafe(`CREATE ROLE ${qrole} NOLOGIN NOSUPERUSER NOBYPASSRLS`); roleCreated = true;
    await A.unsafe(`GRANT USAGE ON SCHEMA ${qschema} TO ${qrole}`);
    await A.unsafe(`GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA ${qschema} TO ${qrole}`);
    await A.unsafe(`GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA ${qschema} TO ${qrole}`);
    await B.unsafe(`SET ROLE ${qrole}`);
    const roleFlags = await B.unsafe('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user');
    expect(roleFlags[0]).toMatchObject({ rolsuper: false, rolbypassrls: false });
    const pidA = Number((await A.unsafe('SELECT pg_backend_pid() AS pid'))[0]?.pid);
    const pidB = Number((await B.unsafe('SELECT pg_backend_pid() AS pid'))[0]?.pid);
    expect(pidA).not.toBe(pidB);
    adapter.client = {
      unsafe: async (query, parameters = []) => narrow(B).unsafe(query, parameters),
      async begin<TResult>(run: (transaction: ApplicationPostgresTransactionSql) => Promise<TResult>): Promise<TResult> {
        let result!: TResult;
        await B.begin(async tx => { result = await run(narrow(tx)); });
        return result;
      },
      json: value => B.json(value as never),
      async end(options) { if (!endedB) { endedB = true; await B.end(options ?? {}); } },
    };
    const execution = (id: string, submittedInput = input): FunctionNativePostgresModelEditExecution => ({
      bindingId: 'neutral.public-fence.edit', model: publicModel, models: [publicModel, ...privateModels], outbox: [],
      databaseUrl: 'postgres://controlled-neutral-only',
      lifecycleEvents: { updated: Fence.events.updated as unknown as PostgresModelCommandEventDefinition, deleted: Fence.events.deleted as unknown as PostgresModelCommandEventDefinition },
      delivery: { id, idempotencyKey: id, input: submittedInput, recordedAt: '2000-01-01T00:00:00.000Z', context },
    });
    const bridge = <T>(configured: FunctionNativePostgresModelEditExecution, work: () => Promise<T>): Promise<T> =>
      withApplicationNativeModelTransactionRuntime({ edit: request => executeFunctionNativePostgresModelEdit(configured, request) }, work);
    let locked: (() => void) | undefined;
    const lockedSignal = new Promise<void>(resolve => { locked = resolve; });
    let releaseLowerBound = '';
    holding = A.begin(async tx => {
      heldA = { json: JSON.stringify, unsafe: async (query, parameters = []) => [...await tx.unsafe(query, [...parameters] as never[])] };
      await tx.unsafe(`SELECT * FROM ${qschema}.public_fence WHERE id='catalog' FOR UPDATE`);
      locked?.();
      await bounded(new Promise<void>(resolve => { releasePublic = resolve; }), 'Public fence control was not released', 20_000);
      releaseLowerBound = String((await tx.unsafe("SELECT to_char(date_trunc('milliseconds',clock_timestamp()) AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS time"))[0]?.time);
    });
    void holding.catch(() => undefined);
    await bounded(Promise.race([lockedSignal, holding.then(() => { throw new Error('Public holder ended before lock observation'); })]), 'Public row lock not acquired');
    operation = bridge(execution(operationId), () => Fence.edit('catalog', async (fence, clock) => {
      handlerCalls++;
      const original = await Operations.get(operationKey);
      if (original) {
        if (original.value.canonicalInput !== canonicalInput || original.value.inputDigest !== inputDigest) throw new Error('Business input conflict');
        return original.value.receipt;
      }
      const state = await States.get(scopeKey);
      expect(state).toBeUndefined();
      if (!fence.eligible) throw new Error('Public eligibility denied');
      const recordedAt = await clock.recordingTime();
      expect(await clock.recordingTime()).toBe(recordedAt);
      const receipt = { operationId, revision: 1, recordedAt };
      await States.insert({ ...scopeKey, revision: 1 });
      await Operations.insert({ ...operationKey, canonicalInput, inputDigest, receipt });
      return receipt;
    }, { recordingTime: 'database', idempotencyKey: operationId }));
    // Do not let an early rejected operation become an unhandled promise while A controls the lock.
    const outcome = operation.then(value => ({ value }), error => ({ error }));
    await bounded(Promise.race([submitted, outcome.then(result => { if ('error' in result) throw result.error; throw new Error('Operation completed before controlled public-row wait'); })]), 'Native public row read not submitted');
    const deadline = Date.now() + 5_000;
    let blocked = false;
    while (Date.now() < deadline) {
      if (!heldA) throw new Error('Missing exact held A transaction');
      await heldA.unsafe('SELECT pg_stat_clear_snapshot()');
      const rows = await heldA.unsafe('SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1', [pidB]);
      if (rows[0]?.wait_event_type === 'Lock') { blocked = true; break; }
      await delay(20);
    }
    expect(blocked).toBe(true); expect(handlerCalls).toBe(0);
    const publicIndex = trace.findIndex(item => item.query.includes(`FROM ${qschema}."public_fence"`) && item.query.includes('FOR UPDATE'));
    expect(publicIndex).toBeGreaterThanOrEqual(0);
    // Recording a model change takes no scope-wide lock, before or after the public fence.
    expect(trace.some(item => item.query.includes('model_change_commit_frontier'))).toBe(false);
    if (!heldA) throw new Error('Missing held A transaction');
    expect(await heldA.unsafe(`SELECT * FROM ${qschema}.private_states`)).toHaveLength(0);
    expect(await heldA.unsafe(`SELECT * FROM ${qschema}.private_operations`)).toHaveLength(0);
    releasePublic?.(); await bounded(holding, 'Public fixture commit did not complete');
    const completed = await bounded(outcome, 'Native operation did not complete');
    if ('error' in completed) throw completed.error;
    const receipt = completed.value;
    expect(Date.parse(receipt.recordedAt)).toBeGreaterThanOrEqual(Date.parse(releaseLowerBound));
    expect(trace.filter(item => item.query.includes('AS recording_time_ms'))).toHaveLength(1);
    expect(handlerCalls).toBe(1);
    expect((await A.unsafe(`SELECT * FROM ${qschema}.private_states`))).toHaveLength(1);
    expect((await A.unsafe(`SELECT receipt FROM ${qschema}.private_operations`))[0]?.receipt).toEqual(receipt);
    expect((await A.unsafe(`SELECT eligible FROM ${qschema}.public_fence WHERE id='catalog'`))[0]?.eligible).toBe(true);
    const metadata = await A.unsafe('SELECT inbox.received_at, result.completed_at FROM archimancy_command_inbox inbox JOIN archimancy_command_results result USING(scope)');
    expect(metadata).toHaveLength(1);
    expect(metadata[0]?.received_at.toISOString()).toBe(receipt.recordedAt);
    expect(metadata[0]?.completed_at.toISOString()).toBe(receipt.recordedAt);
    for (const [table, column] of [['archimancy_model_changes', 'recorded_at']] as const) {
      const rows = await A.unsafe(`SELECT ${column} AS time FROM ${table}`);
      expect(rows).toHaveLength(2);
      expect(rows.map(row => row.time.toISOString())).toEqual([receipt.recordedAt, receipt.recordedAt]);
    }

    // Actual non-owner role, foreign principal, SAME workspace: both read and write must be denied.
    await B.begin(async tx => {
      await tx.unsafe("SELECT set_config('archimancy.principal.id','foreign-principal',true),set_config('archimancy.principal.causal_id','foreign-principal',true),set_config('archimancy.context.workspaceId',$1,true)", [workspace]);
      expect(await tx.unsafe(`SELECT * FROM ${qschema}.private_states WHERE principal_id=$1 AND workspace_scope=$2`, [owner, workspace])).toHaveLength(0);
      expect(await tx.unsafe(`SELECT * FROM ${qschema}.private_operations WHERE principal_id=$1 AND workspace_scope=$2`, [owner, workspace])).toHaveLength(0);
    });
    await expect(B.begin(async tx => {
      await tx.unsafe("SELECT set_config('archimancy.principal.id','foreign-principal',true),set_config('archimancy.principal.causal_id','foreign-principal',true),set_config('archimancy.context.workspaceId',$1,true)", [workspace]);
      await tx.unsafe(`INSERT INTO ${qschema}.private_states VALUES ($1,$2,'private',1)`, [owner, 'same-workspace']);
    })).rejects.toMatchObject({ code: '42501' });
    // Fixture-owned publisher withdraws current eligibility; this is outside the business callback.
    await A.unsafe(`UPDATE ${qschema}.public_fence SET eligible=false WHERE id='catalog'`);
    const clockQueries = trace.filter(item => item.query.includes('AS recording_time_ms')).length;
    const replay = await bridge(execution('fresh-transport-'+operationId), () => Fence.edit('catalog', async () => { throw new Error('Retained replay must not invoke handler'); }, { recordingTime: 'database', idempotencyKey: operationId }));
    expect(replay).toEqual(receipt);
    expect(trace.filter(item => item.query.includes('AS recording_time_ms'))).toHaveLength(clockQueries);
  } finally {
    releasePublic?.();
    await holding?.catch(() => undefined);
    await operation?.catch(() => undefined);
    await closePostgresModelCommandRuntime(); delete adapter.client;
    if (!endedB) { await B.end({ timeout: 2 }); endedB = true; }
    if (schemaCreated) await A.unsafe(`DROP SCHEMA ${qschema} CASCADE`);
    if (roleCreated) await A.unsafe(`DROP ROLE ${qrole}`);
    await A.end({ timeout: 2 });
  }
}, 45_000);
