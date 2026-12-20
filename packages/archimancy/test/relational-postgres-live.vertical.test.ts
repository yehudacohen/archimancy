// typecast-file-boundary: this live test restores Drizzle generics after connecting through PostgreSQL's untyped wire protocol.
import type { ApplicationDatabaseBinding, ApplicationDatabaseClient, ApplicationQueryBinding } from '@archimancy/archimancy';
import { app, applicationRelationalChangeScopeDigest, applicationRelationalChangeScopes, applicationRelationalFrameworkMigrationSql, createApplicationQueryGateway, createApplicationQueryGatewayHttpHandler, createApplicationRelationalContext, postgres as postgresAccess, promoteDrizzleTable, trustedContext } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { eq } from 'drizzle-orm';
import { pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { appendApplicationModelChanges } from '../src/model-change-log.js';

const databaseUrl = process.env.ARCHIMANCY_V06_POSTGRES_DATABASE_URL;

describe.runIf(databaseUrl)('v0.6 real PostgreSQL relational authority', () => {
  const cards = pgTable('cards', {
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id').notNull(),
    name: text('name').notNull(),
    revision: text('revision').notNull(),
  });
  const subjects = pgTable('subjects', {
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id').notNull(),
    visibility: text('visibility').notNull(),
    name: text('name').notNull(),
    revision: text('revision').notNull(),
  });
  const OrganizationId = trustedContext('organizationId', { schema: type('string') });
  const schema = { cards, subjects };
  const database: ApplicationDatabaseBinding<typeof schema> = {
    kind: 'applicationDatabase',
    name: 'catalog',
    provider: { kind: 'postgres', name: 'catalog', database: 'v06_native', provision: false },
    schema,
    access: postgresAccess.rls({ context: OrganizationId, column: 'organizationId' }),
  };
  const Card = promoteDrizzleTable(cards, {
    name: 'Card',
    database: database.name,
    schema,
    revision: 'revision',
    relationalAccess: 'required',
  });
  const Subject = promoteDrizzleTable(subjects, {
    name: 'Subject',
    database: database.name,
    schema,
    revision: 'revision',
    relationalAccess: 'required',
    invalidation: { sharedWhen: { field: 'visibility', equals: 'public' } },
  });
  const sql = postgres(databaseUrl ?? '', { max: 8, prepare: false });
  const db = drizzle(sql, { schema });
  const org1 = '00000000-0000-0000-0000-000000000001';
  const org2 = '00000000-0000-0000-0000-000000000002';

  beforeAll(async () => {
    await sql.unsafe('DROP TABLE IF EXISTS archimancy_model_changes CASCADE; DROP TABLE IF EXISTS cards CASCADE; DROP TABLE IF EXISTS subjects CASCADE;');
    await sql.unsafe('CREATE TABLE cards (id uuid PRIMARY KEY, organization_id uuid NOT NULL, name text NOT NULL, revision text NOT NULL); CREATE TABLE subjects (id uuid PRIMARY KEY, organization_id uuid NOT NULL, visibility text NOT NULL, name text NOT NULL, revision text NOT NULL);');
    await sql.unsafe(applicationRelationalFrameworkMigrationSql(database, [Card, Subject]));
    await sql.unsafe(`
      DROP POLICY "archimancy_subjects_organizationId" ON subjects;
      CREATE POLICY "archimancy_subjects_organizationId" ON subjects
        USING (
          organization_id::text = current_setting('archimancy.context.organizationId', true)
          OR visibility = 'public'
        )
        WITH CHECK (
          organization_id::text = current_setting('archimancy.context.organizationId', true)
        );
    `);
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  test('enforces RLS, SET LOCAL pool cleanup, atomic invalidation, rollback, and scoped snapshot/resume', async () => {
    const context1 = relationalContext(org1);
    const context2 = relationalContext(org2);
    await context1.transaction(database, async ({ db: transaction, changes }) => {
      await transaction.insert(Card).values({ id: '10000000-0000-0000-0000-000000000001', organizationId: org1, name: 'one', revision: 'r1' });
      changes.invalidate(Card, { identity: '10000000-0000-0000-0000-000000000001', revision: 'r1', changedFields: ['name'] });
    });
    await context2.transaction(database, async ({ db: transaction, changes }) => {
      await transaction.insert(Card).values({ id: '20000000-0000-0000-0000-000000000002', organizationId: org2, name: 'two', revision: 'r1' });
      changes.invalidate(Card, { identity: '20000000-0000-0000-0000-000000000002', revision: 'r1' });
    });

    const alternating = await Promise.all(Array.from({ length: 24 }, (_, index) => (index % 2 === 0 ? context1 : context2).run(database, () => (index % 2 === 0 ? context1 : context2).database(database).select().from(Card))));
    expect(alternating.every((rows) => rows.length === 1)).toBe(true);
    expect(alternating[0]?.[0]?.organizationId).toBe(org1);
    expect(alternating[1]?.[0]?.organizationId).toBe(org2);
    expect(() => context1.database(database)).toThrow(/active request or transaction scope/);

    const org1Snapshot = await context1.get(Card, '10000000-0000-0000-0000-000000000001');
    expect(org1Snapshot?.value.name).toBe('one');
    await expect(context2.update(Card, org1Snapshot as NonNullable<typeof org1Snapshot>, { name: 'forbidden' }, { ifRevision: 'r1' })).rejects.toThrow();

    await expect(context1.transaction(database, async ({ db: transaction, changes }) => {
      await transaction.insert(Card).values({ id: '10000000-0000-0000-0000-000000000099', organizationId: org1, name: 'rollback', revision: 'r1' });
      changes.reset(Card);
      throw new Error('rollback-proof');
    })).rejects.toThrow('rollback-proof');
    await expect(context1.run(database, () => context1.database(database).select().from(Card).where(eq(Card.name, 'rollback')))).resolves.toHaveLength(0);

    const snapshot = await context1.snapshot(database, () => context1.database(database).select().from(Card));
    expect(snapshot.value).toHaveLength(1);
    expect(snapshot.sequence).toBeGreaterThan(0);
    const page = await context1.changes(database, 0, 10);
    expect(page.items).toEqual([expect.objectContaining({ model: 'Card', operation: 'invalidate', contextDigest: expect.stringMatching(/^[a-f0-9]{64}$/) })]);
    expect(page.items[0]?.contextDigest).not.toContain(org1);
  });

  test('reuses an admitted read snapshot without relocking and preserves read-only cleanup', async () => {
    const context = relationalContext(org1);
    const result = await context.snapshot(database, async () => {
      const outerClient = context.database(database);
      const outerRows = await outerClient.select().from(Card);
      const nested = await context.snapshot(database, async () => {
        expect(context.database(database)).toBe(outerClient);
        return context.run(database, () => context.database(database).select().from(Card));
      });
      expect(nested.value).toEqual(outerRows);
      await expect(context.transaction(database, async () => undefined)).rejects.toThrow('not allowed inside a read snapshot');
      await expect(relationalContext(org2).snapshot(database, async () => undefined)).rejects.toThrow('same database and admitted authority');
      await expect(relationalContext(org1).snapshot(database, async () => undefined)).rejects.toThrow('same database and admitted authority');
      return nested;
    });
    expect(result.sequence).toBe(result.value.sequence);
    await expect(context.snapshot(database, () => context.database(database).insert(Card).values({
      id: '10000000-0000-0000-0000-000000000098', organizationId: org1, name: 'forbidden-write', revision: 'r1',
    }))).rejects.toMatchObject({ cause: { code: '25006' } });
    await expect(context.snapshot(database, async () => {
      await context.snapshot(database, async () => { throw new Error('nested-handler-failure'); });
    })).rejects.toThrow('nested-handler-failure');
    const recovered = await context.snapshot(database, () => context.database(database).select().from(Card));
    expect(recovered.value.some((row) => row.name === 'forbidden-write')).toBe(false);
    expect(() => context.database(database)).toThrow(/active request or transaction scope/);
  }, 15_000);

  test('delivers sanitized public-row transitions across principals', async () => {
    const owner = relationalContext(org1);
    const observer = relationalContext(org2);
    const privateId = '30000000-0000-0000-0000-000000000001';
    const publicId = '30000000-0000-0000-0000-000000000002';

    await owner.transaction(database, async ({ db: transaction, changes }) => {
      const [created] = await transaction.insert(Subject).values({
        id: privateId,
        organizationId: org1,
        visibility: 'private',
        name: 'private subject',
        revision: 'r1',
      }).returning();
      if (!created) throw new Error('Expected private subject insert result.');
      changes.invalidate(Subject, {
        identity: privateId,
        revision: 'r1',
        before: null,
        after: created,
      });
    });
    const observerBaseline = await observer.snapshot(
      database,
      () => observer.database(database).select().from(Subject),
    );
    expect(observerBaseline.value).toEqual([]);

    await owner.transaction(database, async ({ db: transaction, changes }) => {
      const [created] = await transaction.insert(Subject).values({
        id: publicId,
        organizationId: org1,
        visibility: 'public',
        name: 'public subject',
        revision: 'r1',
      }).returning();
      if (!created) throw new Error('Expected public subject insert result.');
      changes.invalidate(Subject, {
        identity: publicId,
        revision: 'r1',
        changedFields: ['name', 'visibility'],
        before: null,
        after: created,
      });
    });
    const publicChanges = await observer.changes(
      database,
      observerBaseline.sequence,
      10,
    );
    expect(publicChanges.items).toEqual([
      expect.objectContaining({
        model: 'Subject',
        operation: 'invalidate',
      }),
    ]);
    expect(publicChanges.items[0]).not.toHaveProperty('identity');
    expect(publicChanges.items[0]).not.toHaveProperty('revision');
    expect(publicChanges.items[0]).not.toHaveProperty('changedFields');
    await expect(observer.run(
      database,
      () => observer.database(database).select().from(Subject),
    )).resolves.toEqual([
      expect.objectContaining({ id: publicId, visibility: 'public' }),
    ]);

    const ownerSnapshot = await owner.get(Subject, publicId);
    if (!ownerSnapshot) throw new Error('Expected owner subject snapshot.');
    const stalePrivateSnapshot = {
      ...ownerSnapshot,
      value: { ...ownerSnapshot.value, visibility: 'private' },
    };
    await owner.update(
      Subject,
      stalePrivateSnapshot,
      { visibility: 'private' },
    );
    const removalChanges = await observer.changes(
      database,
      publicChanges.items.at(-1)?.sequence ?? observerBaseline.sequence,
      10,
    );
    expect(removalChanges.items).toEqual([
      expect.objectContaining({
        model: 'Subject',
        operation: 'invalidate',
      }),
    ]);
    expect(removalChanges.items[0]).not.toHaveProperty('identity');
    await expect(observer.run(
      database,
      () => observer.database(database).select().from(Subject),
    )).resolves.toEqual([]);
  });

  test('HTTP query gateway carries its admitted transaction and sequence into nested model reads', async () => {
    const gatewayApplication = app('nested-read-gateway');
    const gatewayDatabase = gatewayApplication.database.postgres('catalog', {
      schema, access: postgresAccess.rls({ context: OrganizationId, column: 'organizationId' }),
    });
    const GatewayCard = gatewayApplication.model(cards, { name: 'Card', database: gatewayDatabase });
    const context = createApplicationRelationalContext({
      databases: [{ binding: gatewayDatabase, db: db as unknown as ApplicationDatabaseClient<typeof schema> }],
      admittedContext: { values: { organizationId: org1 }, digestSecret: 'v06-live-context-digest-secret' },
    });
    await context.transaction(gatewayDatabase, async ({ db: transaction, changes }) => {
      await transaction.insert(GatewayCard).values({ id: '10000000-0000-0000-0000-000000000077', organizationId: org1, name: 'gateway-nested', revision: 'r1' });
      changes.invalidate(GatewayCard, { identity: '10000000-0000-0000-0000-000000000077', revision: 'r1' });
    });
    let nestedSequence: number | undefined;
    let observedSharedClient = false;
    const query = gatewayApplication.query('cards.nested.v1', {
      input: type({}),
      output: type({ id: 'string', organizationId: 'string', name: 'string', revision: 'string' }).array(),
      database: gatewayDatabase,
      context: [OrganizationId],
      reads: [GatewayCard],
      budgets: { maxRows: 10, timeoutMs: 2000 },
      authorize: ({ principal }) => principal.id === 'nested-reader',
      run: async ({ context: admitted }) => {
        const outerClient = admitted.database(gatewayDatabase);
        const nested = await admitted.snapshot(gatewayDatabase, async () => {
          observedSharedClient = admitted.database(gatewayDatabase) === outerClient;
          return admitted.run(gatewayDatabase, () => admitted.database(gatewayDatabase).select().from(GatewayCard));
        });
        nestedSequence = nested.sequence;
        return nested.value;
      },
    });
    // Controlled admission isolates the gateway/real-database integration from
    // login. Real-session authentication is qualified by the starter campaign.
    const gateway = createApplicationQueryGateway<Request>({
      queries: [query as ApplicationQueryBinding],
      authenticate: () => ({
        principal: testApplicationPrincipal('nested-reader'),
        admittedContext: context.admittedContext,
      }),
      context: () => context,
      cursorSecret: 'nested-gateway-test-signing-secret-at-least-32',
    });
    const handler = createApplicationQueryGatewayHttpHandler(gateway, {
      getRoutes: [{ path: '/cards', query: query.id }],
    });
    const response = await handler(new Request('http://localhost/cards?input=%7B%7D'));
    expect(response.status).toBe(200);
    const snapshot = await response.json();
    expect(observedSharedClient).toBe(true);
    expect(snapshot.value.every((row: { organizationId: string }) => row.organizationId === org1)).toBe(true);
    expect(snapshot.value).not.toEqual([]);
    // Decode only the test-owned cursor to compare the gateway's outer sequence;
    // no production cursor or principal is logged or retained by this test.
    const cursor = JSON.parse(Buffer.from(snapshot.cursor.split('.')[0], 'base64url').toString('utf8'));
    expect(cursor.position).toBe(nestedSequence);
    expect(() => context.database(gatewayDatabase)).toThrow(/active request or transaction scope/);
  }, 15_000);

  test('does not miss a late commit whose change sequence was allocated before a concurrent commit', async () => {
    const context = relationalContext(org1);
    const admitted = { values: { organizationId: org1 }, digestSecret: 'v06-live-context-digest-secret' } as const;
    const digest = applicationRelationalChangeScopeDigest(applicationRelationalChangeScopes(admitted), 'organizationId');
    const firstId = '10000000-0000-0000-0000-000000000010';
    const secondId = '10000000-0000-0000-0000-000000000011';
    let releaseFirst: (() => void) | undefined;
    let firstAllocated: (() => void) | undefined;
    const release = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const allocated = new Promise<void>((resolve) => { firstAllocated = resolve; });

    const first = sql.begin(async (transaction) => {
      await transaction.unsafe('SELECT set_config($1, $2, true)', ['archimancy.context.organizationId', org1]);
      await transaction.unsafe('INSERT INTO cards (id, organization_id, name, revision) VALUES ($1::uuid, $2::uuid, $3, $4)', [firstId, org1, 'late-first', 'r1']);
      await appendApplicationModelChanges((text, parameters) => transaction.unsafe(text, parameters as never[]), [{
        model: 'Card', operation: 'insert', identityJson: JSON.stringify(firstId), revision: 'r1', contextDigest: digest,
        changedFieldsJson: JSON.stringify(['name']), recordedAt: null, sharedCopy: false,
      }]);
      firstAllocated?.();
      await release;
    });

    await allocated;
    const second = context.transaction(database, async ({ db: transaction, changes }) => {
      await transaction.insert(Card).values({ id: secondId, organizationId: org1, name: 'second', revision: 'r1' });
      changes.invalidate(Card, { identity: secondId, revision: 'r1', changedFields: ['name'] });
    });
    const snapshotPromise = context.snapshot(database, () => context.database(database).select().from(Card));

    await new Promise((resolve) => setTimeout(resolve, 100));
    releaseFirst?.();
    const snapshot = await snapshotPromise;
    await Promise.all([first, second]);

    const after = await context.changes(database, snapshot.sequence, 100);
    const visibleAtSnapshot = new Set(snapshot.value.map((row) => row.id));
    const visibleAfterSnapshot = new Set(after.items.map((change) => String(change.identity)));
    expect(visibleAtSnapshot.has(firstId) || visibleAfterSnapshot.has(firstId)).toBe(true);
    expect(visibleAtSnapshot.has(secondId) || visibleAfterSnapshot.has(secondId)).toBe(true);
  });

  test('a read snapshot does not wait for a long writer and keeps a consistent view and cursor', async () => {
    const writerContext = relationalContext(org1);
    const sameScopeReader = relationalContext(org1);
    const otherScopeReader = relationalContext(org2);
    const before = await sameScopeReader.snapshot(database, () => sameScopeReader.database(database).select().from(Card));
    const heldId = '10000000-0000-0000-0000-000000000020';
    let written: (() => void) | undefined;
    let releaseWriter: (() => void) | undefined;
    const writtenSignal = new Promise<void>((resolve) => { written = resolve; });
    const release = new Promise<void>((resolve) => { releaseWriter = resolve; });
    // The writer holds its scoped and shared change-commit locks until commit.
    const writer = writerContext.transaction(database, async ({ db: transaction, changes }) => {
      await transaction.insert(Card).values({ id: heldId, organizationId: org1, name: 'held', revision: 'r1' });
      changes.invalidate(Card, { identity: heldId, revision: 'r1', changedFields: ['name'] });
      written?.();
      await release;
    });
    try {
      await writtenSignal;
      // A waiting read would otherwise hold the writer open forever.
      const safety = setTimeout(() => releaseWriter?.(), 2_500);
      const started = performance.now();
      const [same, other] = await Promise.all([
        sameScopeReader.snapshot(database, () => sameScopeReader.database(database).select().from(Card)),
        otherScopeReader.snapshot(database, () => otherScopeReader.database(database).select().from(Card)),
      ]);
      const elapsed = performance.now() - started;
      clearTimeout(safety);
      expect(elapsed).toBeLessThan(1_000);
      expect(same.sequence).toBe(before.sequence);
      expect(same.value.map((row) => row.id).sort()).toEqual(before.value.map((row) => row.id).sort());
      expect(same.value.some((row) => row.id === heldId)).toBe(false);
      expect(other.value.every((row) => row.organizationId === org2)).toBe(true);
      releaseWriter?.();
      await writer;
      const after = await sameScopeReader.changes(database, same.sequence, 100);
      expect(after.items.map((change) => change.identity)).toContain(heldId);
    } finally {
      releaseWriter?.();
      await writer.catch(() => undefined);
    }
  });

  function relationalContext(organizationId: string) {
    return createApplicationRelationalContext({
      databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof schema> }],
      admittedContext: { values: { organizationId }, digestSecret: 'v06-live-context-digest-secret' },
    });
  }
});
