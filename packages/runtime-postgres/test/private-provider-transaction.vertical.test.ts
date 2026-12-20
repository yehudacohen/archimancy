import { pgTable, text } from 'drizzle-orm/pg-core';
import { beforeEach, expect, it, vi } from 'vitest';
import { createApplicationProviderPrivatePostgresRuntime } from '../src/sql.js';
import type { ApplicationDatabaseClient } from '@archimancy/archimancy';
import { applicationPostgresIdleTimeoutSeconds } from '@archimancy/archimancy/postgres-runtime-contract';

const driver = vi.hoisted(() => {
  const calls: string[] = [];
  const unsafe = vi.fn((statement: string) => {
    calls.push(statement);
    return Object.assign(Promise.resolve([{ id: 'neutral-row' }]), {
      values: () => Promise.resolve([['neutral-row']]),
    });
  });
  const sql = {
    unsafe,
    json: (value: unknown) => value,
    savepoint: vi.fn((body: (transaction: unknown) => Promise<unknown>) => body(sql)),
  };
  const begin = vi.fn(async (work: (transaction: typeof sql) => Promise<unknown>) => {
    calls.push('begin');
    try {
      const result = await work(sql);
      calls.push('commit');
      return result;
    } catch (error) {
      calls.push('rollback');
      throw error;
    }
  });
  const end = vi.fn(async () => {});
  const rootUnsafe = vi.fn(() => { throw new Error('UNEXPECTED_ROOT_SQL'); });
  const connect = vi.fn((..._arguments: unknown[]) => ({
    unsafe: rootUnsafe, begin, end, options: { parsers: {}, serializers: {} },
  }));
  return { connect, calls, end };
});
// The owned postgres.js patch marks a driver whose queries may carry their own codecs.
vi.mock('postgres', () => ({ default: Object.assign(driver.connect, { archimancyQueryCodecs: true }) }));

const row = pgTable('delivery_checkpoint', { id: text().primaryKey() });
const url = 'postgres://neutral.invalid/selected';

beforeEach(() => {
  vi.clearAllMocks();
  driver.calls.length = 0;
});

it('uses the same selected connection for two real Drizzle callback transactions', async () => {
  const owner = createApplicationProviderPrivatePostgresRuntime(url, 'selected', { max: 2 });
  const database: Pick<ApplicationDatabaseClient<Readonly<Record<string, unknown>>>, 'transaction'> = owner.runtime;

  await expect(database.transaction(async transaction => {
    await transaction.insert(row).values({ id: 'neutral-row' }).onConflictDoNothing();
    return transaction.select().from(row).for('update');
  })).resolves.toEqual([{ id: 'neutral-row' }]);
  expect(driver.calls).toEqual([
    'begin', 'insert into "delivery_checkpoint" ("id") values ($1) on conflict do nothing',
    'select "id" from "delivery_checkpoint" for update', 'commit',
  ]);

  driver.calls.push('outbound');
  await database.transaction(async transaction => {
    await transaction.update(row).set({ id: 'next-row' });
  });
  expect(driver.calls.slice(4)).toEqual(['outbound', 'begin', 'update "delivery_checkpoint" set "id" = $1', 'commit']);
  // Raw and relational access share the process's one pool, with the runtime's idle timeout; the relational
  // codecs stay on the Drizzle client's own view.
  expect(driver.connect).toHaveBeenCalledTimes(1);
  expect(driver.connect.mock.calls[0]).toEqual([url, expect.objectContaining({ max: 8, idle_timeout: applicationPostgresIdleTimeoutSeconds })]);
  const [pool] = driver.connect.mock.results.map(result => result.value);
  expect(pool?.options.serializers).toEqual({});
  expect(owner.runtime).not.toHaveProperty('end');
  expect(owner.runtime.sql).not.toHaveProperty('end');
  await owner.end({ timeout: 2 });
  await owner.end({ timeout: 2 });
  expect(driver.end).toHaveBeenCalledTimes(1);
  for (const call of driver.end.mock.calls) expect(call).toEqual([{ timeout: 2 }]);
  await expect(database.transaction(async () => 1)).rejects.toThrow('ARCHIMANCY_PRIVATE_POSTGRES_RUNTIME_CLOSED');
  expect(driver.connect).toHaveBeenCalledTimes(1);
});

it('rolls back with the original error and refuses a query used after the callback closes', async () => {
  const { runtime } = createApplicationProviderPrivatePostgresRuntime(url, 'selected');
  const error = new Error('neutral transaction failure');
  let escaped: (() => PromiseLike<unknown>) | undefined;
  await expect(runtime.transaction(async transaction => {
    escaped = () => transaction.select().from(row);
    throw error;
  })).rejects.toBe(error);
  expect(driver.calls).toEqual(['begin', 'rollback']);
  if (!escaped) throw new Error('Missing captured query');
  await expect(escaped()).rejects.toMatchObject({
    cause: { message: 'ARCHIMANCY_PRIVATE_POSTGRES_TRANSACTION_CLOSED' },
  });
  expect(driver.calls).toEqual(['begin', 'rollback']);
});
