import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { retryPostgresCommandTransaction } from '../src/model-command-postgres-runtime.js';
import { ApplicationDatabaseRefusedError, applicationDatabaseRefusal } from '../src/postgres-error-classification.js';

const fastRetry = { mode: 'boundedExponentialBackoff', maxAttempts: 5, initialDelayMs: 1, maxDelayMs: 1 } as const;

function driverError(fields: Readonly<Record<string, unknown>>): Error {
  return Object.assign(new Error('driver message'), { detail: 'Key (name)=(private-value) already exists.' }, fields);
}

describe('PostgreSQL refusal classification', () => {
  test.each([
    ['23505', 'unique_violation', { constraint_name: 'items_name_key', table_name: 'items' }, { constraint: 'items_name_key', table: 'items' }],
    ['23503', 'foreign_key_violation', { constraint: 'items_owner_fkey', table: 'items' }, { constraint: 'items_owner_fkey', table: 'items' }],
    ['23514', 'check_violation', { constraint_name: 'items_quantity_check', table_name: 'items' }, { constraint: 'items_quantity_check', table: 'items' }],
    ['23502', 'not_null_violation', { table_name: 'items', column_name: 'name' }, { table: 'items', column: 'name' }],
    ['42501', 'permission_denied', { message: 'permission denied for table items' }, { table: 'items' }],
  ] as const)('classifies SQLSTATE %s as a %s refusal through a wrapped cause chain', (sqlState, reason, fields, names) => {
    const wrapped = new Error('query failed', { cause: new Error('handler failed', { cause: driverError({ code: sqlState, ...fields }) }) });
    const refusal = applicationDatabaseRefusal(wrapped);
    expect(refusal).toEqual({ reason, sqlState, ...names });
    expect(JSON.stringify(refusal)).not.toContain('private-value');
  });

  test.each(['40001', '40P01', '08006', '57P01', 'ECONNRESET', 'ARCHIMANCY_CONCURRENT_MODIFICATION'])('leaves %s to the retry policy', (code) => {
    expect(applicationDatabaseRefusal(driverError({ code }))).toBeUndefined();
  });

  test('drops names that are not identifier-shaped', () => {
    expect(applicationDatabaseRefusal(driverError({ code: '23505', constraint_name: 'x"; drop', table_name: 'items' })))
      .toEqual({ reason: 'unique_violation', sqlState: '23505', table: 'items' });
  });

  test('gives a state-dependent refusal exactly one fresh transaction attempt', async () => {
    const raced = vi.fn()
      .mockRejectedValueOnce(driverError({ code: '23505', constraint_name: 'items_name_key', table_name: 'items' }))
      .mockResolvedValueOnce('committed');
    await expect(retryPostgresCommandTransaction(raced, fastRetry, 'Command neutral.create')).resolves.toBe('committed');
    expect(raced).toHaveBeenCalledTimes(2);

    const repeated = vi.fn(async () => { throw driverError({ code: '23505', constraint_name: 'items_name_key', table_name: 'items' }); });
    const refused = await retryPostgresCommandTransaction(repeated, fastRetry, 'Command neutral.create').catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ApplicationDatabaseRefusedError);
    expect(refused).toMatchObject({
      code: 'ARCHIMANCY_DATABASE_REFUSED',
      refusal: { reason: 'unique_violation', sqlState: '23505', constraint: 'items_name_key', table: 'items' },
      message: 'Command neutral.create was refused by the database: unique_violation on constraint items_name_key, table items.',
    });
    expect(repeated).toHaveBeenCalledTimes(2);
  });

  test('refuses a state-independent violation without another attempt', async () => {
    for (const fields of [{ code: '23514', constraint_name: 'items_quantity_check' }, { code: '23502', column_name: 'name' }, { code: '42501' }]) {
      const operation = vi.fn(async () => { throw driverError(fields); });
      await expect(retryPostgresCommandTransaction(operation, fastRetry, 'Command neutral.create')).rejects.toBeInstanceOf(ApplicationDatabaseRefusedError);
      expect(operation).toHaveBeenCalledTimes(1);
    }
  });

  test('still retries serialization failures and deadlocks up to the policy bound', async () => {
    for (const code of ['40001', '40P01']) {
      const operation = vi.fn(async () => { throw driverError({ code }); });
      await expect(retryPostgresCommandTransaction(operation, fastRetry, 'Command neutral.create')).rejects.toMatchObject({ code });
      expect(operation).toHaveBeenCalledTimes(5);
    }
  });
});

const databaseUrl = process.env.ARCHIMANCY_V06_POSTGRES_DATABASE_URL;

describe.runIf(databaseUrl)('PostgreSQL refusal classification against real server errors', () => {
  const sql = postgres(databaseUrl ?? '', { max: 4, prepare: false, onnotice: () => {} });

  beforeAll(async () => {
    await sql.unsafe(`
      DROP TABLE IF EXISTS refusal_items, refusal_owners, refusal_private CASCADE;
      CREATE TABLE refusal_owners (id text PRIMARY KEY);
      CREATE TABLE refusal_items (
        id text PRIMARY KEY,
        owner_id text REFERENCES refusal_owners (id),
        name text NOT NULL UNIQUE,
        quantity integer NOT NULL CONSTRAINT refusal_items_quantity_check CHECK (quantity >= 0)
      );
      CREATE TABLE refusal_private (id text PRIMARY KEY);
      REVOKE ALL ON refusal_private FROM CURRENT_USER;
      INSERT INTO refusal_owners VALUES ('owner-1');
      INSERT INTO refusal_items VALUES ('item-1', 'owner-1', 'first', 1);
    `);
  });

  afterAll(async () => {
    await sql.unsafe('DROP TABLE IF EXISTS refusal_items, refusal_owners, refusal_private CASCADE');
    await sql.end({ timeout: 5 });
  });

  const refusalOf = (statement: string) => sql.unsafe(statement).then(
    () => { throw new Error(`expected a refusal from ${statement}`); },
    (error: unknown) => applicationDatabaseRefusal(error),
  );

  test.each([
    ["INSERT INTO refusal_items VALUES ('item-2', 'owner-1', 'first', 1)", { reason: 'unique_violation', sqlState: '23505', constraint: 'refusal_items_name_key', table: 'refusal_items' }],
    ["INSERT INTO refusal_items VALUES ('item-3', 'missing-owner', 'third', 1)", { reason: 'foreign_key_violation', sqlState: '23503', constraint: 'refusal_items_owner_id_fkey', table: 'refusal_items' }],
    ["INSERT INTO refusal_items VALUES ('item-4', 'owner-1', 'fourth', -1)", { reason: 'check_violation', sqlState: '23514', constraint: 'refusal_items_quantity_check', table: 'refusal_items' }],
    ["INSERT INTO refusal_items VALUES ('item-5', 'owner-1', NULL, 1)", { reason: 'not_null_violation', sqlState: '23502', table: 'refusal_items', column: 'name' }],
    ['SELECT * FROM refusal_private', { reason: 'permission_denied', sqlState: '42501', table: 'refusal_private' }],
  ] as const)('classifies %s', async (statement, expected) => {
    const refusal = await refusalOf(statement);
    expect(refusal).toMatchObject(expected);
  });

  test('a real serialization failure is not a refusal', async () => {
    await sql.unsafe("INSERT INTO refusal_owners VALUES ('owner-serial')");
    let releaseFirst: (() => void) | undefined;
    const firstRead = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const first = sql.begin('isolation level repeatable read', async (transaction) => {
      await transaction.unsafe("SELECT id FROM refusal_owners WHERE id = 'owner-serial'");
      releaseFirst?.();
      await new Promise((resolve) => setTimeout(resolve, 100));
      await transaction.unsafe("UPDATE refusal_owners SET id = 'owner-serial-a' WHERE id = 'owner-serial'");
    });
    await firstRead;
    const second = sql.begin('isolation level repeatable read', async (transaction) => {
      await transaction.unsafe("SELECT id FROM refusal_owners WHERE id = 'owner-serial'");
      await transaction.unsafe("UPDATE refusal_owners SET id = 'owner-serial-b' WHERE id = 'owner-serial'");
    });
    const outcomes = await Promise.allSettled([first, second]);
    const failure = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
    expect(failure?.reason).toMatchObject({ code: '40001' });
    expect(applicationDatabaseRefusal(failure?.reason)).toBeUndefined();
  });
});
