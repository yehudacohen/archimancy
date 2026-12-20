// typecast-file-boundary: negative tests intentionally pass invalid fields and bounds across typed overloads.
import { app } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  type ApplicationRuntimeModelContract,
  applicationModelMigrationSql,
} from '../src/application-models.js';
import { executePostgresModelCommand } from '../src/model-command-postgres-runtime.js';
import { applicationPostgresSqlModelReadClients } from '../src/model-postgres-read-runtime.js';
import { withApplicationNativeModelReadClients } from '../src/native-model-execution.js';
import type { ApplicationPostgresSql } from '../src/postgres-runtime-contract.js';
import { applicationRelationalFrameworkMigrationSql } from '../src/relational-runtime.js';

const application = app('model-count-aggregate-test');
const database = application.database.postgres('model-count-aggregate-test', {
  schema: {
    ledger: model('neutral_ledger_entries', {
      id: field.text('id').primaryKey(),
      region: field.text('region'),
      status: field.text('status').notNull(),
      amountCents: field.integer('amount_cents').notNull(),
      feeCents: field.integer('fee_cents').notNull(),
    }, { name: 'NeutralLedgerEntry' }),
    batches: model('neutral_batches', {
      id: field.text('id').primaryKey(),
      totalPosted: field.integer('total_posted').notNull(),
      totalAmountCents: field.integer('total_amount_cents').notNull(),
    }, { name: 'NeutralBatch' }),
  },
});

const NeutralLedgerEntry = application.model(database.schema.ledger, { name: 'NeutralLedgerEntry', database });

const nativeLedgerContract: ApplicationRuntimeModelContract = {
  name: 'NeutralLedgerEntry',
  tableName: 'neutral_ledger_entries',
  storageShape: 'native-relational',
  provider: 'postgres',
  database: 'model-count-aggregate-test',
  clusterName: 'model-count-aggregate-test',
  secretName: 'model-count-aggregate-test',
  secretKey: 'uri',
  connectionEnvName: 'UNUSED_DATABASE',
  constraints: [],
  indexes: [],
  retention: { mode: 'retain' },
  nativeRelational: {
    identity: { property: 'id', column: 'id' },
    columns: [
      { property: 'id', column: 'id', logicalType: 'string', nullable: false },
      { property: 'region', column: 'region', logicalType: 'string', nullable: true },
      { property: 'status', column: 'status', logicalType: 'string', nullable: false },
      { property: 'amountCents', column: 'amount_cents', logicalType: 'number', nullable: false },
      { property: 'feeCents', column: 'fee_cents', logicalType: 'number', nullable: false },
    ],
  },
};

const jsonbInventoryContract: ApplicationRuntimeModelContract = {
  name: 'NeutralInventory',
  tableName: 'neutral_inventory_items',
  provider: 'postgres',
  database: 'model-count-aggregate-test',
  clusterName: 'model-count-aggregate-test',
  secretName: 'model-count-aggregate-test',
  secretKey: 'uri',
  connectionEnvName: 'UNUSED_DATABASE',
  constraints: [],
  indexes: [],
  retention: { mode: 'retain' },
};

const batchContract: ApplicationRuntimeModelContract = {
  name: 'NeutralBatch',
  tableName: 'neutral_batches',
  provider: 'postgres',
  database: 'model-count-aggregate-test',
  clusterName: 'model-count-aggregate-test',
  secretName: 'model-count-aggregate-test',
  secretKey: 'uri',
  connectionEnvName: 'UNUSED_DATABASE',
  constraints: [],
  indexes: [],
  retention: { mode: 'retain' },
};

describe('Model.count and Model.aggregate (PostgreSQL / PGlite)', () => {
  let engine: PGlite;
  let sql: ApplicationPostgresSql;

  beforeEach(async () => {
    engine = new PGlite();
    await engine.exec(`
      CREATE TABLE neutral_ledger_entries (
        id text PRIMARY KEY,
        region text,
        status text NOT NULL,
        amount_cents integer NOT NULL,
        fee_cents integer NOT NULL
      );
    `);
    await engine.exec(applicationModelMigrationSql(jsonbInventoryContract));
    await engine.exec(applicationModelMigrationSql(batchContract));
    await engine.exec(applicationRelationalFrameworkMigrationSql(database, []));
    sql = {
      async unsafe(query, parameters = []) {
        return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
      },
      async begin(run) {
        return engine.transaction(async (provider) => run({
          async unsafe(query, parameters = []) {
            return (await provider.query<Record<string, unknown>>(query, [...parameters])).rows;
          },
          json: (value) => JSON.stringify(value),
        }));
      },
      async end() {},
    };
  });

  afterEach(async () => {
    await engine.close();
  });

  test('counts >100 native-relational rows directly and computes grouped and ungrouped aggregates', async () => {
    // Seed 150 rows (above the 100-row findPage cap):
    // - 60 rows: region='east', status='posted', amount=100, fee=5
    // - 45 rows: region='west', status='posted', amount=200, fee=10
    // - 15 rows: region=NULL,   status='posted', amount=50,  fee=2
    // - 30 rows: region='east', status='void',   amount=300, fee=0
    const values: string[] = [];
    for (let i = 1; i <= 60; i++) values.push(`('e-p-${i}', 'east', 'posted', 100, 5)`);
    for (let i = 1; i <= 45; i++) values.push(`('w-p-${i}', 'west', 'posted', 200, 10)`);
    for (let i = 1; i <= 15; i++) values.push(`('n-p-${i}', NULL, 'posted', 50, 2)`);
    for (let i = 1; i <= 30; i++) values.push(`('e-v-${i}', 'east', 'void', 300, 0)`);
    await engine.exec(`INSERT INTO neutral_ledger_entries (id, region, status, amount_cents, fee_cents) VALUES ${values.join(', ')}`);

    const clients = applicationPostgresSqlModelReadClients(sql, [nativeLedgerContract]);
    await withApplicationNativeModelReadClients(clients, async () => {
      // Unfiltered and filtered counts exceed 100 rows without paging.
      expect(await NeutralLedgerEntry.count()).toBe(150);
      expect(await NeutralLedgerEntry.count({ where: { status: 'posted' } })).toBe(120);
      expect(await NeutralLedgerEntry.count({ where: { region: 'east', status: 'void' } })).toBe(30);
      expect(await NeutralLedgerEntry.count({ where: { region: null } })).toBe(15);
      expect(await NeutralLedgerEntry.count({ where: { status: 'missing' } })).toBe(0);

      // Grouped count by status.
      expect(await NeutralLedgerEntry.aggregate({ groupBy: ['status'] })).toEqual([
        { group: { status: 'posted' }, count: 120, sum: {} },
        { group: { status: 'void' }, count: 30, sum: {} },
      ]);

      // Filtered grouped count + multi-column sum (NULL group ordered first).
      expect(await NeutralLedgerEntry.aggregate({
        where: { status: 'posted' },
        groupBy: ['region'],
        sum: ['amountCents', 'feeCents'],
      })).toEqual([
        { group: { region: null }, count: 15, sum: { amountCents: 750, feeCents: 30 } },
        { group: { region: 'east' }, count: 60, sum: { amountCents: 6_000, feeCents: 300 } },
        { group: { region: 'west' }, count: 45, sum: { amountCents: 9_000, feeCents: 450 } },
      ]);

      // Ungrouped total count + sum.
      expect(await NeutralLedgerEntry.aggregate({
        where: { status: 'posted' },
        sum: ['amountCents', 'feeCents'],
      })).toEqual([
        { group: {}, count: 120, sum: { amountCents: 15_750, feeCents: 780 } },
      ]);

      // Empty filter results: grouped returns [], ungrouped returns single zero total.
      expect(await NeutralLedgerEntry.aggregate({
        where: { status: 'missing' },
        groupBy: ['region'],
        sum: ['amountCents'],
      })).toEqual([]);
      expect(await NeutralLedgerEntry.aggregate({
        where: { status: 'missing' },
        sum: ['amountCents'],
      })).toEqual([
        { group: {}, count: 0, sum: { amountCents: 0 } },
      ]);

      // Overflow cap refuses rather than silently truncating groups.
      await expect(NeutralLedgerEntry.aggregate({
        groupBy: ['id'],
        limit: 2,
      })).rejects.toThrow(/archimancy-command-participant-aggregate-limit-exceeded/u);

      // Invalid fields and non-numeric sum columns fail closed.
      await expect(NeutralLedgerEntry.aggregate({
        groupBy: ['unknownField' as never],
      })).rejects.toThrow(/archimancy-command-participant-query-field-invalid/u);
      await expect(NeutralLedgerEntry.aggregate({
        sum: ['status' as never],
      })).rejects.toThrow(/archimancy-command-participant-aggregate-sum-field-invalid/u);
      await expect(NeutralLedgerEntry.aggregate({
        groupBy: ['region'],
        limit: 0,
      })).rejects.toThrow(/archimancy-command-participant-aggregate-limit-invalid/u);
    });
  }, 30_000);

  test('supports count and grouped sum/count on JSONB spec model tables', async () => {
    const items = [
      { id: 'i-1', category: 'alpha', quantity: 4 },
      { id: 'i-2', category: 'alpha', quantity: 6 },
      { id: 'i-3', category: 'beta', quantity: 15 },
    ];
    for (const item of items) {
      await engine.query(
        'INSERT INTO neutral_inventory_items (id, spec, revision) VALUES ($1, $2::jsonb, $3)',
        [item.id, JSON.stringify(item), 'rev-1'],
      );
    }

    const clients = applicationPostgresSqlModelReadClients(sql, [jsonbInventoryContract]);
    const inventory = clients.NeutralInventory;
    expect(inventory).toBeDefined();
    expect(await inventory!.count?.()).toBe(3);
    expect(await inventory!.count?.({ where: { category: 'alpha' } })).toBe(2);
    expect(await inventory!.aggregate?.({ groupBy: ['category'], sum: ['quantity'] })).toEqual([
      { group: { category: 'alpha' }, count: 2, sum: { quantity: 10 } },
      { group: { category: 'beta' }, count: 1, sum: { quantity: 15 } },
    ]);
  }, 30_000);

  test('command participant count and aggregate see writes within the same transaction', async () => {
    await engine.exec(`
      INSERT INTO neutral_ledger_entries (id, region, status, amount_cents, fee_cents)
      VALUES ('seed-1', 'east', 'posted', 400, 20);
    `);

    const result = await sql.begin((transaction) => executePostgresModelCommand({
      bindingId: 'NeutralBatch-models.NeutralBatch.create.v1',
      operation: 'create',
      model: batchContract,
      models: [batchContract, nativeLedgerContract],
      command: { name: 'models.NeutralBatch.create', version: 'v1' },
      initialize: (input) => ({ ...input }),
      transaction,
      message: {
        id: 'batch-1',
        input: { id: 'batch-1', totalPosted: 0, totalAmountCents: 0 },
        targetKey: 'batch-1',
        idempotencyKey: 'batch-1',
        context: { digest: 'neutral-digest', values: {}, changeScopes: { global: '0'.repeat(64) } },
      },
      handler: async (target, _input, context) => {
        const ledger = context.models.NeutralLedgerEntry;
        if (!ledger) throw new Error('NeutralLedgerEntry participant missing');
        await ledger.create({
          id: 'seed-2',
          spec: { id: 'seed-2', region: 'east', status: 'posted', amountCents: 600, feeCents: 30 },
        });
        const totalPosted = await NeutralLedgerEntry.count({ where: { status: 'posted' } });
        const [totals] = await NeutralLedgerEntry.aggregate({
          where: { status: 'posted' },
          sum: ['amountCents'],
        });
        target.patch({ spec: { totalPosted, totalAmountCents: totals?.sum.amountCents ?? 0 } });
        return { totalPosted, totalAmountCents: totals?.sum.amountCents ?? 0 };
      },
    }));

    expect(result.output).toMatchObject({ totalPosted: 2, totalAmountCents: 1_000 });
  }, 30_000);
});
