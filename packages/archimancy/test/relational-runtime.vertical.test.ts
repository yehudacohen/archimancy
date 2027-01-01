// typecast-file-boundary: Drizzle doubles erase schemas while assertions verify the runtime restoration boundary.
import { AsyncResource, executionAsyncResource } from 'node:async_hooks';
import { PGlite } from '@electric-sql/pglite';
import type { ApplicationDatabaseBinding, ApplicationDatabaseClient } from '@archimancy/archimancy';
import { applicationDatabaseHandle, applicationRelationalChangeScopeDigest, applicationRelationalChangeScopes, applicationRelationalFrameworkMigrationSql, createApplicationRelationalContext, postgres, promoteDrizzleTable, trustedContext, withApplicationDatabaseRuntimeResolver } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { sql } from 'drizzle-orm';
import { PgDialect, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { describe, expect, test } from 'vitest';
import { readApplicationQueryNotificationStatus } from '../src/query-runtime.js';

function fixture() {
  const cards = pgTable('cards', {
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id').notNull(),
    name: text('name').notNull(),
    revision: text('revision').notNull(),
  });
  const OrganizationId = trustedContext('organizationId', { schema: type('string') });
  const schema = { cards };
  const database: ApplicationDatabaseBinding<typeof schema> = {
    kind: 'applicationDatabase',
    name: 'catalog',
    provider: { kind: 'postgres', name: 'catalog', database: 'catalog', provision: false },
    schema,
    access: postgres.rls({ context: OrganizationId, column: 'organizationId' }),
  };
  const Card = promoteDrizzleTable(cards, { name: 'Card', database: database.name, schema });
  return { Card, OrganizationId, database, schema };
}

describe('v0.6 relational runtime', () => {
  test('generates framework change storage and fail-closed provider-wide RLS SQL', () => {
    const { Card, database } = fixture();
    const migration = applicationRelationalFrameworkMigrationSql(database, [Card]);
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS archimancy_model_changes');
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS archimancy_public_stream_retention_floors');
    expect(migration).toContain('ALTER TABLE "cards" ENABLE ROW LEVEL SECURITY');
    expect(migration).toContain('ALTER TABLE "cards" FORCE ROW LEVEL SECURITY');
    expect(migration).toContain('"organization_id"::text = current_setting(\'archimancy.context.organizationId\', true)');
    expect(migration).toContain('WITH CHECK');
  });

  test('installs admitted context with transaction-local set_config and commits bounded invalidation in the same transaction', async () => {
    const { Card, database } = fixture();
    const executed: unknown[] = [];
    const transaction = {
      async execute(statement: unknown) { executed.push(statement); return []; },
    };
    const db = {
      async transaction<TResult>(handler: (tx: typeof transaction) => Promise<TResult>) { return handler(transaction); },
    };
    const context = createApplicationRelationalContext({
      databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
      admittedContext: { values: { organizationId: '00000000-0000-0000-0000-000000000001' }, digestSecret: 'test-only-secret' },
      now: () => new Date('2026-07-15T12:00:00.000Z'),
    });
    await context.transaction(database, async ({ db: scoped, changes }) => {
      // Admitted context only: a writer takes no change-log lock before or while its callback runs.
      expect(executed).toHaveLength(3);
      expect(context.database(database)).toBe(scoped);
      changes.invalidate(Card, { identity: 'card-1', revision: '2', changedFields: ['name', 'name'] });
    });
    expect(executed).toHaveLength(4);
    const dialect = new PgDialect();
    const setContext = dialect.sqlToQuery(executed[0] as never);
    expect(setContext.sql).toBe('select set_config($1, $2, true)');
    expect(setContext.params).toEqual(['archimancy.context.organizationId', '00000000-0000-0000-0000-000000000001']);
    expect(dialect.sqlToQuery(executed[1] as never).params).toEqual(['archimancy.principal.id', '']);
    expect(dialect.sqlToQuery(executed[2] as never).params).toEqual(['archimancy.principal.causal_id', '']);
    expect(executed.map((statement) => dialect.sqlToQuery(statement as never).sql).join('\n')).not.toContain('advisory');
    const change = dialect.sqlToQuery(executed[3] as never);
    expect(change.sql).toContain('INSERT INTO archimancy_model_changes');
    expect(change.sql).not.toContain('commit_frontier');
    const [row] = JSON.parse(String(change.params[0])) as Record<string, unknown>[];
    expect(row).toMatchObject({ model: 'Card', operation: 'invalidate', identity: 'card-1', revision: '2', changed_fields: ['name'], recorded_at: '2026-07-15T12:00:00.000Z' });
    expect(row?.context_digest).toMatch(/^[a-f0-9]{64}$/);
    expect(change.params).not.toContain('00000000-0000-0000-0000-000000000001');
  });

  test('scopes live-query changes to data isolation rather than the writing actor', async () => {
    const { Card, database } = fixture();
    const digestFor = async (
      binding: ApplicationDatabaseBinding,
      values: Readonly<Record<string, unknown>>,
    ): Promise<unknown> => {
      const executed: unknown[] = [];
      const transaction = { async execute(statement: unknown) { executed.push(statement); return []; } };
      const db = { async transaction<TResult>(handler: (tx: typeof transaction) => Promise<TResult>) { return handler(transaction); } };
      const context = createApplicationRelationalContext({
        databases: [{ binding, db: db as unknown as ApplicationDatabaseClient<Readonly<Record<string, unknown>>> }],
        admittedContext: { values, digestSecret: 'test-only-secret' },
      });
      await context.transaction(binding, async ({ changes }) => changes.invalidate(Card));
      const statement = new PgDialect().sqlToQuery(executed.at(-1) as never);
      const [row] = JSON.parse(String(statement.params[0])) as Record<string, unknown>[];
      return row?.context_digest;
    };

    const { access: _access, ...globalDatabase } = database;
    const userChange = await digestFor(globalDatabase, {
      'archimancy.com/principal': { id: 'user-1', claims: { role: 'user' } },
      'archimancy.com/authorization-version': 'user-policy-4',
    });
    const workerChange = await digestFor(globalDatabase, {
      'archimancy.com/principal': { id: 'worker-1', claims: { role: 'media-worker' } },
      'archimancy.com/authorization-version': 'worker-policy-9',
      executionAuthority: 'workflow',
    });
    expect(workerChange).toBe(userChange);

    const firstTenantActor = await digestFor(database, {
      organizationId: 'organization-1',
      'archimancy.com/principal': { id: 'user-1' },
      'archimancy.com/authorization-version': 'user-policy-4',
    });
    const sameTenantWorker = await digestFor(database, {
      organizationId: 'organization-1',
      'archimancy.com/principal': { id: 'worker-1' },
      'archimancy.com/authorization-version': 'worker-policy-9',
    });
    const otherTenant = await digestFor(database, {
      organizationId: 'organization-2',
      'archimancy.com/principal': { id: 'user-1' },
      'archimancy.com/authorization-version': 'user-policy-4',
    });
    expect(sameTenantWorker).toBe(firstTenantActor);
    expect(otherTenant).not.toBe(firstTenantActor);
  });

  test('routes declared shared-row transitions without exposing row details', async () => {
    const { database } = fixture();
    const sharedCards = pgTable('shared_cards', {
      id: uuid('id').primaryKey(),
      organizationId: uuid('organization_id').notNull(),
      name: text('name').notNull(),
      revision: text('revision').notNull(),
    });
    const SharedCard = promoteDrizzleTable(sharedCards, {
      name: 'SharedCard',
      database: database.name,
      schema: { sharedCards },
      relationalAccess: 'required',
      invalidation: { sharedWhen: { field: 'name', equals: 'public' } },
    });
    const executed: unknown[] = [];
    const transaction = {
      async execute(statement: unknown) { executed.push(statement); return []; },
    };
    const db = {
      async transaction<TResult>(handler: (tx: typeof transaction) => Promise<TResult>) {
        return handler(transaction);
      },
    };
    const admittedContext = {
      values: { organizationId: 'organization-1' },
      digestSecret: 'test-only-secret',
    };
    const context = createApplicationRelationalContext({
      databases: [{
        binding: database,
        db: db as unknown as ApplicationDatabaseClient<typeof database.schema>,
      }],
      admittedContext,
      now: () => new Date('2026-09-08T12:00:00.000Z'),
    });

    await context.transaction(database, async ({ changes }) => {
      expect(executed).toHaveLength(3);
      changes.invalidate(SharedCard, {
        identity: 'card-1',
        revision: '2',
        changedFields: ['name'],
        before: { id: 'card-1', name: 'private' },
        after: { id: 'card-1', name: 'public' },
      });
    });

    const dialect = new PgDialect();
    const statements = executed.map((statement) => dialect.sqlToQuery(statement as never));
    const scopes = applicationRelationalChangeScopes(admittedContext);
    const scopedDigest = applicationRelationalChangeScopeDigest(scopes, 'organizationId');
    const sharedDigest = applicationRelationalChangeScopeDigest(scopes);
    expect(statements).toHaveLength(4);
    expect(statements.some((statement) => statement.sql.includes('advisory'))).toBe(false);
    // One append carries the scoped row change and its sanitized shared copy.
    expect(JSON.parse(String(statements[3]?.params[0]))).toEqual([
      {
        model: 'SharedCard', operation: 'invalidate', identity: 'card-1', revision: '2', context_digest: scopedDigest,
        changed_fields: ['name'], recorded_at: '2026-09-08T12:00:00.000Z', shared_copy: false,
      },
      {
        model: 'SharedCard', operation: 'invalidate', identity: null, revision: null, context_digest: sharedDigest,
        changed_fields: null, recorded_at: '2026-09-08T12:00:00.000Z', shared_copy: true,
      },
    ]);

    await expect(context.transaction(database, async ({ changes }) => {
      changes.invalidate(SharedCard, { identity: 'missing-images' });
    })).rejects.toThrow('requires explicit complete before and after rows');
  });

  test('reads the change frontier inside the repeatable-read snapshot without taking a commit lock', async () => {
    const { database } = fixture();
    const executed: unknown[] = [];
    let handlerExecuted = false;
    const transaction = {
      async execute(statement: unknown) {
        executed.push(statement);
        return executed.length === 5 ? [{ sequence: 7 }] : [];
      },
    };
    const db = { async transaction<TResult>(handler: (tx: typeof transaction) => Promise<TResult>) { return handler(transaction); } };
    const context = createApplicationRelationalContext({
      databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
      admittedContext: { values: { organizationId: 'organization-private' }, digestSecret: 'test-only-secret' },
    });

    const snapshot = await context.snapshot(database, () => {
      handlerExecuted = true;
      expect(executed).toHaveLength(5);
      return 'snapshot-value';
    });

    const dialect = new PgDialect();
    const statements = executed.map((statement) => dialect.sqlToQuery(statement as never).sql);
    expect(statements[0]).toContain('set transaction isolation level repeatable read read only');
    expect(statements[1]).toBe('select set_config($1, $2, true)');
    expect(statements[4]).toContain('from archimancy_model_change_commit_frontier');
    expect(statements.some((statement) => statement.includes('advisory'))).toBe(false);
    expect(handlerExecuted).toBe(true);
    expect(snapshot).toEqual({ value: 'snapshot-value', sequence: 7, asOf: expect.any(String) });
  });

  test('rejects cross-database and changed-authority nesting without another transaction', async () => {
    const { database } = fixture();
    let transactions = 0;
    const tx = { async execute() { return [{ sequence: 7 }]; } };
    const db = { async transaction<TResult>(handler: (value: typeof tx) => Promise<TResult>) { transactions += 1; return handler(tx); } };
    const otherDatabase = { ...database, name: 'other' };
    const values = { organizationId: 'organization-private' };
    const context = createApplicationRelationalContext({
      databases: [database, otherDatabase].map((binding) => ({ binding, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> })),
      admittedContext: { values, digestSecret: 'test-only-secret' },
    });
    const result = await context.snapshot(database, async () => {
      await expect(context.snapshot(otherDatabase, async () => undefined)).rejects.toThrow('same database and admitted authority');
      values.organizationId = 'changed-authority';
      await expect(context.snapshot(database, async () => undefined)).rejects.toThrow('same database and admitted authority');
      values.organizationId = 'organization-private';
      return context.snapshot(database, async () => 'same-admitted-view');
    });
    expect(transactions).toBe(1);
    expect(result).toEqual({
      value: { value: 'same-admitted-view', sequence: 7, asOf: result.asOf },
      sequence: 7,
      asOf: expect.any(String),
    });
    const retained = await context.snapshot(database, () => AsyncResource.bind(() => context.snapshot(database, async () => undefined)));
    await expect(retained.value()).rejects.toThrow('enclosing read snapshot has ended');
    await expect(context.run(database, () => context.snapshot(database, async () => undefined))).rejects.toThrow('non-snapshot transaction');
    expect(transactions).toBe(3);
  });

  test('keeps notification status inside the exact admitted read-only snapshot', async () => {
    const { database } = fixture();
    const transactions: string[] = [];
    const statements: unknown[] = [];
    const tx = { async execute(statement: unknown) {
      statements.push(statement);
      return [{ sequence: 7 }];
    } };
    const scoped = tx as unknown as ApplicationDatabaseClient<Readonly<Record<string, unknown>>>;
    const status = { id: 'notification-id', state: 'queued', attempts: 1, updatedAt: '2026-11-15T12:00:00Z' };
    const notificationStatus = {
      binding: database,
      async transaction<T>(run: (db: typeof scoped, statusReader: (id: string) => Promise<object | undefined>) => Promise<T>) {
        transactions.push('selected');
        return run(scoped, async (id) => {
          expect(id).toBe(status.id);
          const dialect = new PgDialect();
          expect(dialect.sqlToQuery(statements[0] as never).sql).toBe('set transaction isolation level repeatable read read only');
          expect(dialect.sqlToQuery(statements[1] as never).params).toEqual(['archimancy.context.organizationId', 'organization-1']);
          expect(statements).toHaveLength(5);
          return status;
        });
      },
    };
    const create = (values: Record<string, string>, binding = database) => createApplicationRelationalContext({
      databases: [{ binding, db: { async transaction() { throw new Error('unexpected separate transaction'); } } as never }],
      admittedContext: { values, digestSecret: 'test-only-secret' },
      notificationStatus,
    });
    const missingScope = create({});
    await expect(missingScope.snapshot(database, () => readApplicationQueryNotificationStatus(missingScope, status.id))).rejects.toThrow('Required trusted context');
    const context = create({ organizationId: 'organization-1' });
    await expect(readApplicationQueryNotificationStatus(context, status.id)).rejects.toThrow('active read snapshot');
    const foreignBinding = { ...database };
    await expect(context.snapshot(foreignBinding, () => null)).rejects.toThrow('exact selected database');
    expect(transactions).toEqual([]);

    const otherOwner = create({ organizationId: 'organization-1' });
    const snapshot = await context.snapshot(database, async () => {
      expect(context.database(database)).toBe(scoped);
      await expect(readApplicationQueryNotificationStatus(context, status.id)).resolves.toEqual(status);
      await expect(readApplicationQueryNotificationStatus(otherOwner, status.id)).rejects.toThrow('same database and admitted authority');
      return AsyncResource.bind(() => readApplicationQueryNotificationStatus(context, status.id));
    });
    expect(snapshot.sequence).toBe(7);
    await expect(snapshot.value()).rejects.toThrow('read snapshot has ended');
    expect(transactions).toEqual(['selected']);

    if (!database.access) throw new Error('Expected a scoped database.');
    const globalDatabase = { ...database, access: { ...database.access, default: 'global' as const } };
    const globalContext = createApplicationRelationalContext({
      databases: [{ binding: globalDatabase, db: { async transaction<T>(run: (db: typeof scoped) => Promise<T>) {
        transactions.push('ordinary');
        return run(scoped);
      } } as never }],
      admittedContext: { values: {}, digestSecret: 'test-only-secret' },
      notificationStatus: { ...notificationStatus, binding: globalDatabase },
    });
    await expect(globalContext.snapshot(globalDatabase, async () => {
      await expect(readApplicationQueryNotificationStatus(globalContext, status.id)).rejects.toThrow('an admitted scope');
      return 'ordinary snapshot result';
    })).resolves.toEqual({ sequence: 7, value: 'ordinary snapshot result', asOf: expect.any(String) });
    expect(transactions).toEqual(['selected', 'ordinary']);
  });

  test('follows global and admitted invalidation streams for mixed-scope models without exposing raw context', async () => {
    const { database } = fixture();
    const executed: unknown[] = [];
    const transaction = {
      async execute(statement: unknown) {
        executed.push(statement);
        return executed.length === 5 ? [] : [{ floor: 0, frontier: 9 }];
      },
    };
    const db = { async transaction<TResult>(handler: (tx: typeof transaction) => Promise<TResult>) { return handler(transaction); } };
    const context = createApplicationRelationalContext({
      databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
      admittedContext: { values: { organizationId: 'organization-private' }, digestSecret: 'test-only-secret' },
    });

    await context.changes(database, 0);

    const dialect = new PgDialect();
    const positioner = dialect.sqlToQuery(executed[3] as never);
    const changes = dialect.sqlToQuery(executed[4] as never);
    const floor = dialect.sqlToQuery(executed[5] as never);
    expect(positioner.sql).toContain('archimancy_position_model_changes()');
    expect(changes.sql).toContain('commit_position > $1 and commit_position <= $2');
    expect(changes.sql).toContain('context_digest in ($3, $4)');
    // The read stops at the frontier the positioner returned.
    expect(changes.params.slice(0, 2)).toEqual([0, 9]);
    const scopes = applicationRelationalChangeScopes({
      values: { organizationId: 'organization-private' },
      digestSecret: 'test-only-secret',
    });
    expect(new Set(changes.params.slice(2, 4))).toEqual(new Set([
      applicationRelationalChangeScopeDigest(scopes, 'organizationId'),
      applicationRelationalChangeScopeDigest(scopes),
    ]));
    expect(changes.params).not.toContain('organization-private');
    // The retention floor is the whole log's: positions are global, so no scope reads another's history.
    expect(floor.params).toEqual([]);
  });

  test('fails closed for missing trusted context and cross-database invalidation', async () => {
    const { Card, database } = fixture();
    const db = { async transaction<TResult>(handler: (tx: { execute(): Promise<never[]> }) => Promise<TResult>) { return handler({ async execute() { return []; } }); } };
    const missing = createApplicationRelationalContext({
      databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
      admittedContext: { values: {}, digestSecret: 'test-only-secret' },
    });
    await expect(missing.transaction(database, async () => undefined)).rejects.toThrow('Required trusted context organizationId is missing');

    const other = { ...database, name: 'other' } satisfies ApplicationDatabaseBinding<typeof database.schema>;
    const context = createApplicationRelationalContext({
      databases: [{ binding: other, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
      admittedContext: { values: { organizationId: 'organization-1' }, digestSecret: 'test-only-secret' },
    });
    await expect(context.transaction(other, async ({ changes }) => changes.invalidate(Card))).rejects.toThrow('belongs to database catalog, not other');
  });

  test('permits a global-default read without inventing a trusted scope', async () => {
    const { database } = fixture();
    if (!database.access) throw new Error('Expected RLS access policy.');
    const globalDatabase = { ...database, access: { ...database.access, default: 'global' as const } };
    const statements: unknown[] = [];
    const db = { async transaction<TResult>(handler: (tx: { execute(query: unknown): Promise<unknown[]> }) => Promise<TResult>) {
      return handler({ async execute(query) {
        statements.push(query);
        return [{ sequence: 0 }];
      } });
    } };
    const context = createApplicationRelationalContext({
      databases: [{ binding: globalDatabase, db: db as unknown as ApplicationDatabaseClient<typeof globalDatabase.schema> }],
      admittedContext: { values: {}, digestSecret: 'test-only-secret' },
    });
    await expect(context.run(globalDatabase, () => context.database(globalDatabase))).resolves.toBeDefined();
    expect(statements).toHaveLength(2);
    await expect(context.snapshot(globalDatabase, () => context.database(globalDatabase))).resolves.toMatchObject({ sequence: 0 });
  });

  test('accepts the compiler reconstructed same-name database capability without depending on authoring object identity', async () => {
    const { database } = fixture();
    const db = { async transaction<TResult>(handler: (tx: { execute(): Promise<never[]> }) => Promise<TResult>) { return handler({ async execute() { return []; } }); } };
    const context = createApplicationRelationalContext({
      databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
      admittedContext: { values: { organizationId: 'organization-1' }, digestSecret: 'test-only-secret' },
    });
    // typecast: generated query modules reconstruct this minimal capability from the validated graph contract.
    const reconstructed = { kind: 'applicationDatabase', name: 'catalog', provider: { kind: 'postgres' }, schema: {} } as unknown as ApplicationDatabaseBinding;

    await expect(context.run(reconstructed, () => context.database(reconstructed))).resolves.toBeDefined();
  });

  test('hydrates a declared database as an ordinary Drizzle client only inside managed execution', async () => {
    const { database } = fixture();
    const select = () => 'selected';
    const handle = applicationDatabaseHandle(database);
    const resolve = <TSchema extends Readonly<Record<string, unknown>>>(
      _binding: ApplicationDatabaseBinding<TSchema>,
    ) => ({ select }) as unknown as ApplicationDatabaseClient<TSchema>;

    expect(() => handle.select()).toThrow(/only callable inside a managed/);
    expect(withApplicationDatabaseRuntimeResolver(
      resolve,
      () => handle.select(),
    )).toBe('selected');
  });

  test('returns transaction_timestamp() as snapshot.asOf and reuses it across nested snapshots without a second transaction', async () => {
    const { database } = fixture();
    let transactions = 0;
    const statements: unknown[] = [];
    const db = {
      async transaction<TResult>(handler: (tx: { execute(query: unknown): Promise<unknown[]> }) => Promise<TResult>) {
        transactions += 1;
        return handler({
          async execute(query) {
            statements.push(query);
            const rendered = new PgDialect().sqlToQuery(query as never).sql;
            if (rendered.includes('transaction_timestamp()')) {
              return [{ sequence: 42, as_of: '2026-11-30 20:15:30.123456+00' }];
            }
            return [];
          },
        });
      },
    };
    const context = createApplicationRelationalContext({
      databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
      admittedContext: { values: { organizationId: 'organization-1' }, digestSecret: 'test-only-secret' },
      now: () => new Date('2026-01-01T00:00:00.000Z'),
    });

    const outer = await context.snapshot(database, async () => {
      const inner = await context.snapshot(database, async () => 'nested-result');
      return inner;
    });

    expect(transactions).toBe(1);
    expect(outer.sequence).toBe(42);
    expect(outer.asOf).toBe('2026-11-30T20:15:30.123Z');
    expect(outer.value).toEqual({
      value: 'nested-result',
      sequence: 42,
      asOf: '2026-11-30T20:15:30.123Z',
    });
    const cursorQuery = statements
      .map((statement) => new PgDialect().sqlToQuery(statement as never).sql)
      .find((rendered) => rendered.includes('archimancy_model_change_commit_frontier'));
    expect(cursorQuery).toContain('transaction_timestamp()::text as as_of');
  });

  test('enforces per-model strict RLS policies on a mixed database alongside global tables', async () => {
    const WorkspaceId = trustedContext('workspaceId', { schema: type('string') });
    const workspaceRls = postgres.rls({
      context: WorkspaceId,
      column: 'tenantId',
      default: 'required',
    });
    const catalog = pgTable('global_catalog', {
      id: text('id').primaryKey(),
      name: text('name').notNull(),
    });
    const workspaceRecords = pgTable('workspace_records', {
      id: text('id').primaryKey(),
      tenantId: text('tenant_id').notNull(),
      label: text('label').notNull(),
    });
    const schema = { catalog, workspaceRecords };
    const database: ApplicationDatabaseBinding<typeof schema> = {
      kind: 'applicationDatabase',
      name: 'mixed-primary',
      provider: { kind: 'postgres', name: 'mixed-primary', database: 'mixed_primary', provision: false },
      schema,
      modelAccess: [workspaceRls],
    };
    const Catalog = promoteDrizzleTable(catalog, {
      name: 'Catalog',
      database: database.name,
      schema,
      relationalAccess: 'global',
    });
    const WorkspaceRecord = promoteDrizzleTable(workspaceRecords, {
      name: 'WorkspaceRecord',
      database: database.name,
      schema,
      relationalAccess: 'required',
      relationalAccessPolicy: workspaceRls,
    });

    // Migration SQL enables FORCE ROW LEVEL SECURITY only on the opted-in model, never on the global model.
    const migration = applicationRelationalFrameworkMigrationSql(database, [Catalog, WorkspaceRecord]);
    expect(migration).toContain('ALTER TABLE "workspace_records" ENABLE ROW LEVEL SECURITY');
    expect(migration).toContain('ALTER TABLE "workspace_records" FORCE ROW LEVEL SECURITY');
    expect(migration).toContain('"tenant_id"::text = current_setting(\'archimancy.context.workspaceId\', true)');
    expect(migration).not.toContain('ALTER TABLE "global_catalog" ENABLE ROW LEVEL SECURITY');

    const executed: { sql: string; params: unknown[] }[] = [];
    const transaction = {
      async execute(statement: unknown) {
        executed.push(new PgDialect().sqlToQuery(statement as never));
        return [{ sequence: 0 }];
      },
    };
    const db = {
      async transaction<TResult>(handler: (tx: typeof transaction) => Promise<TResult>) {
        return handler(transaction);
      },
    };

    // Ambient unscoped context.database(...) fails closed when any per-model RLS policy is present.
    const unscopedContext = createApplicationRelationalContext({
      databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof schema> }],
      admittedContext: { values: {}, digestSecret: 'test-only-secret' },
    });
    expect(() => unscopedContext.database(database)).toThrow(/active request or transaction scope/u);

    // Inside run/transaction without workspaceId: clears archimancy.context.workspaceId to '' and allows global writes,
    // while failing closed on writes/invalidations targeting the strict RLS model.
    await unscopedContext.transaction(database, async ({ changes }) => {
      changes.invalidate(Catalog, { identity: 'cat-1' });
    });
    expect(executed).toContainEqual(expect.objectContaining({
      sql: 'select set_config($1, $2, true)',
      params: ['archimancy.context.workspaceId', ''],
    }));
    await expect(
      unscopedContext.transaction(database, async ({ changes }) => {
        changes.invalidate(WorkspaceRecord, { identity: 'rec-1' });
      }),
    ).rejects.toThrow(/Required trusted context workspaceId is missing for model WorkspaceRecord/u);

    // With admitted workspaceId: installs SET LOCAL and records WorkspaceRecord changes under workspaceId scope digest.
    executed.length = 0;
    const admittedContext = { values: { workspaceId: 'ws-alpha' }, digestSecret: 'test-only-secret' };
    const scopedContext = createApplicationRelationalContext({
      databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof schema> }],
      admittedContext,
      now: () => new Date('2026-11-30T12:00:00.000Z'),
    });
    await scopedContext.transaction(database, async ({ changes }) => {
      changes.invalidate(Catalog, { identity: 'cat-1' });
      changes.invalidate(WorkspaceRecord, { identity: 'rec-1' });
    });
    expect(executed).toContainEqual(expect.objectContaining({
      sql: 'select set_config($1, $2, true)',
      params: ['archimancy.context.workspaceId', 'ws-alpha'],
    }));
    const scopes = applicationRelationalChangeScopes(admittedContext);
    const globalDigest = applicationRelationalChangeScopeDigest(scopes);
    const workspaceDigest = applicationRelationalChangeScopeDigest(scopes, 'workspaceId');
    expect(workspaceDigest).not.toBe(globalDigest);
    // One append records both changes, each under its own model's change scope.
    const changeInserts = executed.filter((statement) => statement.sql.includes('INSERT INTO archimancy_model_changes'));
    expect(changeInserts).toHaveLength(1);
    const appended = JSON.parse(String(changeInserts[0]?.params[0])) as readonly { readonly model: string; readonly context_digest: string }[];
    expect(appended.map((entry) => [entry.model, entry.context_digest])).toEqual([['Catalog', globalDigest], ['WorkspaceRecord', workspaceDigest]]);
  });

  test('passes frozen snapshot metadata ({ sequence, asOf }) to snapshot callbacks while remaining backward-compatible with zero-arg callbacks', async () => {
    const { database } = fixture();
    const transaction = {
      async execute(statement: unknown) {
        const rendered = new PgDialect().sqlToQuery(statement as never).sql;
        if (rendered.includes('transaction_timestamp()')) {
          return [{ sequence: '42', as_of: '2026-12-01 09:30:00+00' }];
        }
        return [];
      },
    };
    const db = {
      async transaction<TResult>(handler: (tx: typeof transaction) => Promise<TResult>) {
        return handler(transaction);
      },
    };
    const context = createApplicationRelationalContext({
      databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
      admittedContext: { values: { organizationId: 'org-snap-1' }, digestSecret: 'test-only-secret' },
    });

    let innerSeen: { readonly sequence: number; readonly asOf: string } | undefined;
    let outerFrozen = false;
    const outer = await context.snapshot(database, async (snapshotContext) => {
      outerFrozen = Object.isFrozen(snapshotContext);
      const nested = await context.snapshot(database, async (nestedContext) => {
        innerSeen = nestedContext;
        return nestedContext.asOf;
      });
      const zeroArg = await context.snapshot(database, async () => 'compat-ok');
      return {
        windowEnd: snapshotContext.asOf,
        seenSequence: snapshotContext.sequence,
        nestedAsOf: nested.value,
        zeroArg: zeroArg.value,
      };
    });

    expect(outerFrozen).toBe(true);
    expect(outer.sequence).toBe(42);
    expect(outer.asOf).toBe('2026-12-01T09:30:00.000Z');
    expect(outer.value).toEqual({
      windowEnd: '2026-12-01T09:30:00.000Z',
      seenSequence: 42,
      nestedAsOf: '2026-12-01T09:30:00.000Z',
      zeroArg: 'compat-ok',
    });
    expect(innerSeen).toEqual({ sequence: 42, asOf: '2026-12-01T09:30:00.000Z' });
  });

  test('skips the change frontier lookup when includeChangeSequence is false while keeping REPEATABLE READ and admitted context', async () => {
    const { database } = fixture();
    const statements: string[] = [];
    const dialect = new PgDialect();
    const transaction = {
      async execute(statement: unknown) {
        statements.push(dialect.sqlToQuery(statement as never).sql);
        return [];
      },
    };
    const db = { async transaction<TResult>(handler: (tx: typeof transaction) => Promise<TResult>) { return handler(transaction); } };
    const context = createApplicationRelationalContext({
      databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
      admittedContext: { values: { organizationId: 'org-1' }, digestSecret: 'test-only-secret' },
      now: () => new Date('2026-12-04T12:00:00.000Z'),
    });

    const result = await context.snapshot(database, async (meta) => ({ seen: meta }), { includeChangeSequence: false });
    expect(result).toEqual({
      value: { seen: { sequence: 0, asOf: '2026-12-04T12:00:00.000Z' } },
      sequence: 0,
      asOf: '2026-12-04T12:00:00.000Z',
    });
    expect(statements[0]).toBe('set transaction isolation level repeatable read read only');
    expect(statements.some((entry) => entry.includes('set_config'))).toBe(true);
    expect(statements.some((entry) => entry.includes('archimancy_model_change'))).toBe(false);
  });

  test('applies transaction-local PostgreSQL statement_timeout and conditional transaction_timeout via set_config when snapshot or run receives timeoutMs', async () => {
    const { database } = fixture();
    const recorded: Array<{ readonly sql: string; readonly params: readonly unknown[] }> = [];
    const dialect = new PgDialect();
    const transaction = {
      async execute(statement: unknown) {
        const compiled = dialect.sqlToQuery(statement as never);
        recorded.push({ sql: compiled.sql, params: compiled.params });
        return [];
      },
    };
    const db = { async transaction<TResult>(handler: (tx: typeof transaction) => Promise<TResult>) { return handler(transaction); } };
    const context = createApplicationRelationalContext({
      databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
      admittedContext: { values: { organizationId: 'org-1' }, digestSecret: 'test-only-secret' },
      now: () => new Date('2026-12-04T12:00:00.000Z'),
    });

    await context.snapshot(database, async () => 'ok', { includeChangeSequence: false, timeoutMs: 2_000.9 });
    expect(recorded[0]?.sql).toBe('set transaction isolation level repeatable read read only');
    expect(recorded[1]).toEqual({
      sql: 'select set_config($1, $2, true), case when exists (select 1 from pg_settings where name = $3) then set_config($4, $5, true) end',
      params: ['statement_timeout', '2000ms', 'transaction_timeout', 'transaction_timeout', '4000ms'],
    });

    recorded.length = 0;
    await context.run(database, async () => 'ok', { timeoutMs: 1_500 });
    expect(recorded[0]).toEqual({
      sql: 'select set_config($1, $2, true), case when exists (select 1 from pg_settings where name = $3) then set_config($4, $5, true) end',
      params: ['statement_timeout', '1500ms', 'transaction_timeout', 'transaction_timeout', '3500ms'],
    });

    // At 8000ms and 12000ms budgets, transaction_timeout stays strictly above statement_timeout
    // (>= +2000ms and >= 1.25x) so single slow queries hit clean ERROR 57014 instead of FATAL 25P04.
    recorded.length = 0;
    await context.run(database, async () => 'ok', { timeoutMs: 8_000 });
    expect(recorded[0]?.params).toEqual(['statement_timeout', '8000ms', 'transaction_timeout', 'transaction_timeout', '10000ms']);

    recorded.length = 0;
    await context.run(database, async () => 'ok', { timeoutMs: 12_000 });
    expect(recorded[0]?.params).toEqual(['statement_timeout', '12000ms', 'transaction_timeout', 'transaction_timeout', '15000ms']);

    recorded.length = 0;
    await context.snapshot(database, async () => 'ok', { includeChangeSequence: false });
    expect(recorded.some((entry) => entry.params[0] === 'statement_timeout')).toBe(false);

    await expect(context.snapshot(database, async () => 'ok', { timeoutMs: 0 })).rejects.toThrow(/timeoutMs must be a positive finite number/u);
    await expect(context.snapshot(database, async () => 'ok', { timeoutMs: Number.NaN })).rejects.toThrow(/timeoutMs must be a positive finite number/u);
  });

  test('does not leak AsyncLocalStorage slots onto executionAsyncResource across repeated relational contexts', async () => {
    const { database } = fixture();
    const transaction = { async execute() { return []; } };
    const db = {
      async transaction<TResult>(handler: (tx: typeof transaction) => Promise<TResult>) {
        return handler(transaction);
      },
    };
    const executeCycle = async (index: number): Promise<void> => {
      const context = createApplicationRelationalContext({
        databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
        admittedContext: { values: { organizationId: `org-${index}` }, digestSecret: 'test-only-secret' },
      });
      await context.run(database, async () => {
        expect(context.database(database)).toBe(transaction);
      });
      await context.snapshot(database, async () => {
        expect(context.database(database)).toBe(transaction);
        return index;
      }, { includeChangeSequence: false });
      await context.transaction(database, async ({ db: scoped }) => {
        expect(context.database(database)).toBe(scoped);
      });
    };

    // Warm up the module-level AsyncLocalStorage slots once before measuring.
    for (let index = 0; index < 5; index += 1) {
      await executeCycle(index);
    }

    const symbolsBefore = Object.getOwnPropertySymbols(executionAsyncResource()).length;
    for (let index = 0; index < 1_000; index += 1) {
      await executeCycle(index);
    }
    const symbolsAfter = Object.getOwnPropertySymbols(executionAsyncResource()).length;

    expect(symbolsAfter).toBe(symbolsBefore);
  });

  test('isolates nested and concurrent relational contexts sharing the module-level database scope', async () => {
    const { database } = fixture();
    let sequence = 0;
    const makeDb = (label: string) => ({
      async transaction<TResult>(handler: (tx: { readonly label: string; execute(): Promise<unknown[]> }) => Promise<TResult>) {
        const tx = { label: `${label}-${++sequence}`, async execute() { return []; } };
        return handler(tx);
      },
    });

    const contextA = createApplicationRelationalContext({
      databases: [{ binding: database, db: makeDb('a') as unknown as ApplicationDatabaseClient<typeof database.schema> }],
      admittedContext: { values: { organizationId: 'org-a' }, digestSecret: 'test-only-secret' },
    });
    const contextB = createApplicationRelationalContext({
      databases: [{ binding: database, db: makeDb('b') as unknown as ApplicationDatabaseClient<typeof database.schema> }],
      admittedContext: { values: { organizationId: 'org-b' }, digestSecret: 'test-only-secret' },
    });

    await contextA.transaction(database, async ({ db: outerA }) => {
      expect(contextA.database(database)).toBe(outerA);
      // Outer contextA scope must not leak into an unrelated contextB.
      expect(() => contextB.database(database)).toThrow(/requires an active request or transaction scope/u);

      await contextB.transaction(database, async ({ db: innerB }) => {
        expect(contextB.database(database)).toBe(innerB);
        expect(contextA.database(database)).toBe(outerA);
      });

      expect(() => contextB.database(database)).toThrow(/requires an active request or transaction scope/u);
      expect(contextA.database(database)).toBe(outerA);

      // Nested transaction on the same context temporarily shadows and then restores outerA.
      await contextA.transaction(database, async ({ db: innerA }) => {
        expect(innerA).not.toBe(outerA);
        expect(contextA.database(database)).toBe(innerA);
      });
      expect(contextA.database(database)).toBe(outerA);
    });

    const concurrent = await Promise.all(Array.from({ length: 20 }, (_, index) => {
      const ctx = createApplicationRelationalContext({
        databases: [{ binding: database, db: makeDb(`concurrent-${index}`) as unknown as ApplicationDatabaseClient<typeof database.schema> }],
        admittedContext: { values: { organizationId: `org-${index}` }, digestSecret: 'test-only-secret' },
      });
      return ctx.run(database, async () => {
        const before = ctx.database(database);
        await new Promise((resolve) => setTimeout(resolve, (index % 5) + 1));
        const after = ctx.database(database);
        expect(after).toBe(before);
        return (before as unknown as { readonly label: string }).label;
      });
    }));

    expect(new Set(concurrent).size).toBe(20);
  });

  test('enforces wall-clock transaction deadlines with conditional transaction_timeout and aborts subsequent statements with SQLSTATE 25P04', async () => {
    const { database } = fixture();
    const dialect = new PgDialect();
    const executedStatements: string[] = [];
    let sessionExecutions = 0;
    const makeTx = () => {
      const tx = {
        session: {
          prepareQuery(query: unknown) {
            return {
              async execute() {
                sessionExecutions += 1;
                return [{ id: `row-${sessionExecutions}`, query }];
              },
            };
          },
          async execute() {
            sessionExecutions += 1;
            return [];
          },
        },
        select() {
          const currentSession = (this as { session: { prepareQuery(q: unknown): { execute(): Promise<unknown> } } }).session;
          return {
            from() {
              return currentSession.prepareQuery('select-cards').execute();
            },
          };
        },
        async execute(query: unknown) {
          const compiled = dialect.sqlToQuery(query as never);
          executedStatements.push(`${compiled.sql} :: ${JSON.stringify(compiled.params)}`);
          if (compiled.sql.includes('archimancy_model_change_commit_frontier')) {
            return [{ sequence: 1, as_of: '2026-01-01T00:00:00.000Z' }];
          }
          return [];
        },
      };
      return tx;
    };
    const db = {
      async transaction<T>(fn: (tx: ReturnType<typeof makeTx>) => Promise<T>): Promise<T> {
        return fn(makeTx());
      },
    };
    const ctx = createApplicationRelationalContext({
      databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
      admittedContext: { values: { organizationId: 'org-1' }, digestSecret: 'test-only-secret' },
    });

    await expect(ctx.snapshot(database, async () => {
      const client = ctx.database(database) as unknown as {
        select(): { from(): Promise<unknown> };
      };
      await client.select().from();
      await new Promise((resolve) => setTimeout(resolve, 40));
      return client.select().from();
    }, { timeoutMs: 20 })).rejects.toMatchObject({ code: '25P04' });

    expect(sessionExecutions).toBe(1);
    expect(executedStatements.some((stmt) => stmt.includes('statement_timeout') && stmt.includes('transaction_timeout'))).toBe(true);
  });

  test('rejects expired budget queries asynchronously without unhandled rejections in Promise.all', async () => {
    const { database } = fixture();
    const dialect = new PgDialect();
    let executions = 0;
    const makeTx = () => {
      const tx = {
        session: {
          prepareQuery(query: unknown) {
            return {
              async execute() { executions += 1; return [{ query }]; },
              async all() { executions += 1; return [{ query }]; },
              async values() { executions += 1; return [[query]]; },
              async get() { executions += 1; return { query }; },
              async run() { executions += 1; return { query }; },
            };
          },
          async execute() { executions += 1; return []; },
          async transaction<T>(fn: (nested: unknown) => Promise<T>): Promise<T> {
            return fn({});
          },
        },
        query: {
          cards: {
            async findMany() { executions += 1; return []; },
          },
        },
        select() {
          const currentSession = (this as { session: { prepareQuery(q: unknown): { execute(): Promise<unknown> } } }).session;
          return {
            where() { return this; },
            from() { return { where: () => currentSession.prepareQuery('select-cards').execute(), execute: () => currentSession.prepareQuery('select-cards').execute() }; },
          };
        },
        async execute(query: unknown) {
          const compiled = dialect.sqlToQuery(query as never);
          if (compiled.sql.includes('archimancy_model_change_commit_frontier')) {
            return [{ sequence: 1, as_of: '2026-01-01T00:00:00.000Z' }];
          }
          if (compiled.sql.includes('set_config') || compiled.sql.includes('set transaction isolation level')) return [];
          executions += 1;
          return [];
        },
        async transaction<T>(fn: (nested: unknown) => Promise<T>): Promise<T> {
          return fn({});
        },
      };
      return tx;
    };
    const db = {
      async transaction<T>(fn: (tx: ReturnType<typeof makeTx>) => Promise<T>): Promise<T> {
        return fn(makeTx());
      },
    };
    const ctx = createApplicationRelationalContext({
      databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
      admittedContext: { values: { organizationId: 'org-1' }, digestSecret: 'test-only-secret' },
    });

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      await ctx.snapshot(database, async () => {
        const client = ctx.database(database) as unknown as {
          execute(q: unknown): Promise<unknown>;
          transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T>;
          select(): { from(): { where(): Promise<unknown>; execute(): Promise<unknown> } };
          query: { cards: { findMany(): Promise<unknown> } };
          session: {
            execute(q: unknown): Promise<unknown>;
            transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T>;
            prepareQuery(q: unknown): {
              execute(): Promise<unknown>;
              all(): Promise<unknown>;
              values(): Promise<unknown>;
              get(): Promise<unknown>;
              run(): Promise<unknown>;
            };
          };
        };

        // Active budget: synchronous builder chaining and prepared statement creation succeed.
        const prepared = client.session.prepareQuery('prepared-cards');
        await client.select().from().where();
        expect(executions).toBe(1);

        // Expire the transaction budget.
        await new Promise((resolve) => setTimeout(resolve, 40));

        const cases: Array<() => unknown> = [
          () => client.execute(sql`select 1`),
          () => client.transaction(async () => 'never'),
          () => client.session.execute(sql`select 1`),
          () => client.session.transaction(async () => 'never'),
          () => client.session.prepareQuery('after-expiry').execute(),
          () => client.session.prepareQuery('after-expiry').all(),
          () => client.session.prepareQuery('after-expiry').values(),
          () => client.session.prepareQuery('after-expiry').get(),
          () => client.session.prepareQuery('after-expiry').run(),
          () => prepared.execute(),
          () => prepared.all(),
          () => prepared.values(),
          () => prepared.get(),
          () => prepared.run(),
          () => client.query.cards.findMany(),
          () => client.select().from().where(),
          () => client.select().from().execute(),
        ];

        // Direct rejection returns a Promise with SQLSTATE 25P04 (never a sync throw).
        // Calling after an immediately-rejecting async sibling reproduces the exact
        // Promise.all array-evaluation crash pattern with zero unhandledRejection events.
        const immediateAsyncReject = async () => {
          throw new Error('sibling-failure');
        };
        for (const call of cases) {
          await expect(call()).rejects.toMatchObject({ code: '25P04' });
          await expect(Promise.all([immediateAsyncReject(), call()])).rejects.toThrow('sibling-failure');
        }

        // Constructing a prepared query stub without awaiting must not emit an unhandledRejection.
        const unusedStub = client.session.prepareQuery('unused-after-expiry');
        expect(typeof unusedStub.execute).toBe('function');

        // Returning the expired query directly from snapshot also settles as 25P04.
        return client.execute(sql`select 1`);
      }, { timeoutMs: 20 });

      throw new Error('Expected snapshot to reject with 25P04');
    } catch (error) {
      expect(error).toMatchObject({ code: '25P04' });
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
      expect(executions).toBe(1);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  test('passes synchronous tx.rollback() straight through even after the transaction budget expires', async () => {
    const { database } = fixture();
    const dialect = new PgDialect();
    class RollbackSentinel extends Error {}
    let reachedAfterRollback = false;
    const makeTx = () => ({
      rollback(): never {
        throw new RollbackSentinel('explicit rollback');
      },
      async execute(query: unknown) {
        const compiled = dialect.sqlToQuery(query as never);
        if (compiled.sql.includes('archimancy_model_change_commit_frontier')) {
          return [{ sequence: 1, as_of: '2026-01-01T00:00:00.000Z' }];
        }
        return [];
      },
    });
    const db = {
      async transaction<T>(fn: (tx: ReturnType<typeof makeTx>) => Promise<T>): Promise<T> {
        return fn(makeTx());
      },
    };
    const ctx = createApplicationRelationalContext({
      databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
      admittedContext: { values: { organizationId: 'org-1' }, digestSecret: 'test-only-secret' },
    });

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      await expect(ctx.snapshot(database, async () => {
        const client = ctx.database(database) as unknown as {
          rollback(): never;
          execute(q: unknown): Promise<unknown>;
        };
        await new Promise((resolve) => setTimeout(resolve, 40));
        // Un-awaited rollback must throw synchronously even when budget is expired,
        // preventing subsequent writes/commits and emitting zero unhandled rejections.
        client.rollback();
        reachedAfterRollback = true;
        await client.execute(sql`select 1`);
      }, { timeoutMs: 20 })).rejects.toBeInstanceOf(RollbackSentinel);

      await new Promise((resolve) => setImmediate(resolve));
      expect(reachedAfterRollback).toBe(false);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  test('configures real PostgreSQL 17 transaction_timeout strictly above statement_timeout inside the transaction', async () => {
    const { database } = fixture();
    const engine = new PGlite();
    try {
      const dialect = new PgDialect();
      const wrapTx = (tx: { query: PGlite['query'] }) => ({
        async execute(statement: unknown) {
          const compiled = dialect.sqlToQuery(statement as never);
          const result = await tx.query(compiled.sql, [...compiled.params]);
          return result.rows;
        },
      });
      const db = {
        transaction<TResult>(handler: (tx: ReturnType<typeof wrapTx>) => Promise<TResult>) {
          return engine.transaction((tx) => handler(wrapTx(tx)));
        },
      };
      const context = createApplicationRelationalContext({
        databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
        admittedContext: { values: { organizationId: 'org-1' }, digestSecret: 'test-only-secret' },
      });

      const readTimeouts = async (timeoutMs: number) => context.run(database, async () => {
        const client = context.database(database) as unknown as {
          execute(q: unknown): Promise<Array<{ readonly st: string; readonly tt: string | null }>>;
        };
        const rows = await client.execute(sql`
          select
            current_setting('statement_timeout') as st,
            case when exists (select 1 from pg_settings where name = 'transaction_timeout')
              then current_setting('transaction_timeout')
            end as tt
        `);
        return rows[0];
      }, { timeoutMs });

      const twoSecond = await readTimeouts(2_000);
      expect(twoSecond?.st).toBe('2s');
      expect(twoSecond?.tt).toBe('4s');

      const eightSecond = await readTimeouts(8_000);
      expect(eightSecond?.st).toBe('8s');
      expect(eightSecond?.tt).toBe('10s');

      // Connection stays completely healthy and resets transaction-local GUCs after commit.
      const afterCommit = await engine.query<{ st: string; tt: string }>(
        "SELECT current_setting('statement_timeout') AS st, current_setting('transaction_timeout') AS tt",
      );
      expect(afterCommit.rows).toEqual([{ st: '0', tt: '0' }]);
    } finally {
      await engine.close();
    }
  });
});
