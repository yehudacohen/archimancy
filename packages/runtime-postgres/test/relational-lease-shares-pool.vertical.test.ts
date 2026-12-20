// A Drizzle client and raw SQL users of one database in one process share one
// pool: a relational lease's queries carry Drizzle's value codecs themselves,
// so they need no connections of their own and the codecs never reach a raw
// SQL user. A relational client with a pool of its own would double the
// connections a process can hold for one database.
import postgres from 'postgres';
import { afterEach, describe, expect, it } from 'vitest';
import { leaseApplicationPostgresPool } from '../src/shared-pool.js';
import { startScriptedPostgresServer } from './fixtures/scripted-postgres-server.mjs';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function scripted(driver: typeof postgres = postgres) {
  const server = await startScriptedPostgresServer();
  cleanups.push(() => server.close());
  const url = `postgres://probe@127.0.0.1:${server.port}/probe`;
  const lease = (codecs: 'native' | 'relational') => {
    const client = leaseApplicationPostgresPool(driver, url, {
      codecs, connectionKey: 'scripted', connection: { max: 1, fetch_types: false, onnotice: () => {} },
    });
    cleanups.push(() => client.end({ timeout: 1 }));
    return client;
  };
  return { server, lease };
}

describe('a relational lease of the shared PostgreSQL pool', () => {
  it('runs its queries on the raw SQL users\' connections with its own codecs', async () => {
    const { server, lease } = await scripted();
    const native = lease('native');
    const relational = lease('relational');

    const [nativeRow] = await native.unsafe('select now() as stamp');
    const [relationalRow] = await relational.unsafe('select now() as stamp');
    const [taggedRow] = await relational`select now() as stamp`;
    const [transactionRow] = await relational.begin(async transaction => transaction.unsafe('select now() as stamp'));
    const [afterRow] = await native`select now() as stamp`;

    expect(nativeRow?.stamp).toBeInstanceOf(Date);
    expect(relationalRow?.stamp).toBe('2026-01-02 03:04:05+00');
    expect(taggedRow?.stamp).toBe('2026-01-02 03:04:05+00');
    expect(transactionRow?.stamp).toBe('2026-01-02 03:04:05+00');
    expect(afterRow?.stamp).toBeInstanceOf(Date);
    expect(server.sessions).toHaveLength(1);
  });

  it('keeps codecs a Drizzle client installs on its own view', async () => {
    const { lease } = await scripted();
    const native = lease('native');
    const relational = lease('relational');
    const upper = (value: string) => value.toUpperCase();
    relational.options.parsers[1184] = upper;

    const [relationalRow] = await relational.unsafe('select now() as stamp');
    const [nativeRow] = await native.unsafe('select now() as stamp');

    expect(relationalRow?.stamp).toBe('2026-01-02 03:04:05+00'.toUpperCase());
    expect(nativeRow?.stamp).toBeInstanceOf(Date);
    expect(native.options.parsers[1184]).not.toBe(upper);
  });

  it('has a pool of its own, with Drizzle\'s codecs installed, on a driver that cannot carry a query\'s codecs', async () => {
    // An application's own postgres.js install without the owned patch applies only its pool's codecs.
    // typecast: the forwarding driver is the same callable without the patch's capability mark.
    const unpatched = ((url: string, options: postgres.Options<Record<string, postgres.PostgresType>>) => postgres(url, options)) as unknown as typeof postgres;
    const { server, lease } = await scripted(unpatched);
    const native = lease('native');
    const relational = lease('relational');

    const [relationalRow] = await relational.unsafe('select now() as stamp');
    const [nativeRow] = await native.unsafe('select now() as stamp');

    expect(relationalRow?.stamp).toBe('2026-01-02 03:04:05+00');
    expect(nativeRow?.stamp).toBeInstanceOf(Date);
    expect(relational.options.serializers[3802]).toBeTypeOf('function');
    expect(native.options.serializers[3802]).not.toBe(relational.options.serializers[3802]);
    expect(server.sessions).toHaveLength(2);
  });
});
