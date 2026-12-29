// Real Drizzle database/session/builders over an inert PostgreSQL port. No
// postgres connection, process, Worker, SQL engine or resolver qualification.
// typecast-file-boundary: Only the inert provider port is erased to postgres-js
// and reflective inspection of declared-private Drizzle fields is test-owned.

import { sql } from 'drizzle-orm';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import type postgres from 'postgres';
import { expect, it, vi } from 'vitest';
import { createClosedPostgresQueryRuntime } from '../src/closed-query-client.js';
import { installApplicationPostgresRelationalCodecs } from '../src/shared-pool.js';
import {
  createApplicationPostgresMixedGatewayCommandSql,
  createApplicationPostgresMixedGatewayQueryRuntime,
  createApplicationPostgresQueryRuntime,
} from '../src/query-runtime.js';
import { createApplicationPostgresSql } from '../src/sql.js';

const nativeConstructor = vi.hoisted(() => ({ native: undefined as unknown, calls: [] as unknown[][] }));
vi.mock('postgres', async importOriginal => ({ ...await importOriginal<typeof import('postgres')>(),
  default: (...args: unknown[]) => { nativeConstructor.calls.push(args); if (!nativeConstructor.native) throw new Error('MISSING_INERT_NATIVE_CONSTRUCTOR'); return nativeConstructor.native; },
}));

interface Event { readonly kind: string; readonly scope: string; readonly query?: string; readonly parameters?: readonly unknown[]; }
const table = pgTable('neutral_query_records', { id: integer('id').primaryKey(), label: text('label').notNull() });
function fixture() {
  const events: Event[] = [], nativeObjects = new Set<object>();
  const fault = new Error('neutral-wire-failure'); let failNext = false, scopes = 0;
  const forbidden = () => { throw new Error('NATIVE_FILE_OR_CONTROL_API_REACHED'); };
  const wire = (scope: string, root: boolean) => {
    const native = Object.assign(function nativeTag() { return forbidden(); }, {
      file: forbidden, reserve: forbidden, listen: forbidden, subscribe: forbidden, prepare: forbidden,
      options: { privateNativeState: forbidden, parsers: {}, serializers: {} },
      unsafe(query: string, parameters: readonly unknown[]) {
        const run = async (mode: string) => {
          events.push({ kind: mode, scope, query, parameters });
          if (failNext) { failNext = false; throw fault; }
          return mode === 'values' ? [[7, 'neutral']] : [{ id: 7, label: 'neutral' }];
        };
        const pending = {
          handler: native, canceller: native, state: native, options: native,
          // biome-ignore lint/suspicious/noThenProperty: The inert provider port models the native lazy thenable contract.
          then(accept: (value: unknown) => unknown, reject: (cause: unknown) => unknown) { return run('objects').then(accept, reject); },
          values: () => run('values'), raw: forbidden, readable: forbidden,
        };
        nativeObjects.add(pending); return pending;
      },
      json: (value: unknown) => ({ type: 3802, value }),
      async begin<T>(operation: (transaction: unknown) => Promise<T>) {
        if (!root) throw new Error('NESTED_BEGIN_INSTEAD_OF_SAVEPOINT');
        const id = 'transaction-' + ++scopes; events.push({ kind: 'begin', scope: id });
        try { const result = await operation(wire(id, false)); events.push({ kind: 'commit', scope: id }); return result; }
        catch (cause) { events.push({ kind: 'rollback', scope: id }); throw cause; }
      },
      async savepoint<T>(operation: (transaction: unknown) => Promise<T>) {
        if (root) throw new Error('ROOT_SAVEPOINT_INSTEAD_OF_BEGIN');
        const id = scope + '/savepoint-' + ++scopes; events.push({ kind: 'savepoint', scope: id });
        try { const result = await operation(wire(id, false)); events.push({ kind: 'release', scope: id }); return result; }
        catch (cause) { events.push({ kind: 'rollback-savepoint', scope: id }); throw cause; }
      },
      async end(options: unknown) { events.push({ kind: 'end', scope, parameters: [options] }); },
    });
    nativeObjects.add(native); return native;
  };
  const native = wire('root', true) as unknown as ReturnType<typeof postgres>;
  return { ...createClosedPostgresQueryRuntime(native), native, events, nativeObjects, fault, fail: () => { failNext = true; } };
}
function sessionClient(database: unknown): Record<string, (...args: unknown[]) => unknown> {
  if (!database || typeof database !== 'object') throw new Error('MISSING_REAL_DRIZZLE_DATABASE');
  const session = Reflect.get(database, 'session');
  if (!session || typeof session !== 'object') throw new Error('MISSING_REAL_DRIZZLE_SESSION');
  const client = Reflect.get(session, 'client');
  if (!client || typeof client !== 'object' && typeof client !== 'function') throw new Error('MISSING_CLOSED_DRIVER_FACADE');
  return client;
}
function assertClosed(value: object, nativeObjects: ReadonlySet<object>) {
  expect(nativeObjects.has(value)).toBe(false);
  for (const key of ['file', 'options', 'reserve', 'prepare', 'listen', 'subscribe', 'handler', 'canceller', 'state', 'raw', 'readable']) {
    expect(Reflect.get(value, key)).toBeUndefined();
  }
  for (const field of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if (Object.hasOwn(field, 'value') && field.value && typeof field.value === 'object') expect(nativeObjects.has(field.value)).toBe(false);
  }
}

it('keeps native clients and pending-query control state out of real Drizzle roots and builders', async () => {
  const f = fixture(), driver = sessionClient(f.database);
  expect(Reflect.get(f.database, '$client')).toBeUndefined(); assertClosed(driver, f.nativeObjects);
  const builder = f.database.select().from(table); assertClosed(sessionClient(builder), f.nativeObjects);
  expect(await builder).toEqual([{ id: 7, label: 'neutral' }]);
  expect(f.events).toMatchObject([{ kind: 'values', scope: 'root' }]);
  const pending = driver.unsafe?.('select 1', []);
  if (!pending || typeof pending !== 'object') throw new Error('MISSING_CLOSED_QUERY');
  assertClosed(pending, f.nativeObjects); expect(Object.isFrozen(pending)).toBe(true);
  expect(f.events).toHaveLength(1); // Not executed by construction.
  expect(await pending).toEqual([{ id: 7, label: 'neutral' }]);
  expect(await pending).toEqual([{ id: 7, label: 'neutral' }]);
  expect(f.events).toHaveLength(2); // Awaiting twice executes only once.
});

it('preserves object/array execution, parameter capture, JSON encoding and owning end', async () => {
  const f = fixture();
  expect(await f.database.execute(sql`select ${12} as value`)).toEqual([{ id: 7, label: 'neutral' }]);
  expect(f.events[0]).toMatchObject({ kind: 'objects', parameters: [12] });
  const driver = sessionClient(f.database), parameters: unknown[] = [23];
  const pending = driver.unsafe?.('select $1', parameters); parameters[0] = 99;
  expect(await pending).toEqual([{ id: 7, label: 'neutral' }]);
  expect(f.events[1]?.parameters).toEqual([23]);
  expect(f.client.json?.({ value: 'encoded' })).toEqual({ type: 3802, value: '{"value":"encoded"}' });
  expect(Object.keys(f.client).sort()).toEqual(['begin', 'end', 'json', 'unsafe']);
  await f.client.end({ timeout: 3 }); expect(f.events.at(-1)).toMatchObject({ kind: 'end', parameters: [{ timeout: 3 }] });
});

it('wraps real Drizzle transactions and nested savepoints without a native handle escape', async () => {
  const f = fixture(); let escaped: unknown, lazy: unknown;
  await f.database.transaction(async transaction => {
    const driver = sessionClient(transaction); assertClosed(driver, f.nativeObjects); escaped = driver;
    expect(Object.keys(driver).sort()).toEqual(['json', 'savepoint', 'unsafe']);
    expect(await transaction.select().from(table)).toEqual([{ id: 7, label: 'neutral' }]);
    await transaction.transaction(async child => {
      assertClosed(sessionClient(child), f.nativeObjects);
      expect(await child.select().from(table)).toEqual([{ id: 7, label: 'neutral' }]);
    });
    lazy = driver.unsafe?.('select after end', []);
  });
  expect(f.events.map(event => event.kind)).toEqual(['begin', 'values', 'savepoint', 'values', 'release', 'commit']);
  if (!escaped || typeof escaped !== 'object') throw new Error('MISSING_CLOSED_TRANSACTION');
  const unsafe = Reflect.get(escaped, 'unsafe'); expect(() => unsafe('select 1', [])).toThrow('transaction has ended');
  await expect(Promise.resolve(lazy)).rejects.toThrow('transaction has ended');
  expect(f.events).toHaveLength(6);
});

it('binds the stable SQL transaction database to the same native transaction and preserves the Drizzle error cause', async () => {
  const f = fixture(); let escaped: unknown;
  await expect(f.client.begin(async transaction => {
    expect(Object.keys(transaction).sort()).toEqual(['database', 'json', 'unsafe']);
    const database = transaction.database;
    if (!database || typeof database !== 'object') throw new Error('MISSING_SCOPED_DRIZZLE_DATABASE');
    const driver = sessionClient(database); escaped = driver; assertClosed(driver, f.nativeObjects);
    expect(await transaction.unsafe('select 1')).toHaveLength(1);
    const execute = Reflect.get(database, 'execute');
    f.fail(); await execute.call(database, sql`select failure`);
  })).rejects.toMatchObject({ cause: f.fault });
  expect(f.events.map(event => event.kind)).toEqual(['begin', 'objects', 'objects', 'rollback']);
  const closed = escaped;
  if (!closed || typeof closed !== 'object') throw new Error('MISSING_CLOSED_TRANSACTION');
  expect(() => Reflect.get(closed, 'json')({})).toThrow('transaction has ended');
});

it('does not return a closed nested transaction to service after its savepoint ends', async () => {
  const f = fixture();
  await f.database.transaction(async outer => {
    const inner = await outer.transaction(async child => child);
    await expect(inner.select().from(table)).rejects.toMatchObject({ cause: { message: 'Closed PostgreSQL query transaction has ended.' } });
    expect(await outer.select().from(table)).toHaveLength(1);
  });
  expect(f.events.map(event => event.kind)).toEqual(['begin', 'savepoint', 'release', 'values', 'commit']);
});


it('preserves exact provider errors at the stable SQL boundary without retrying', async () => {
  const f = fixture(); f.fail();
  await expect(f.client.unsafe('select failure')).rejects.toBe(f.fault);
  expect(f.events).toMatchObject([{ kind: 'objects', scope: 'root' }]);
});


it('preserves the established Drizzle temporal and JSON codecs without exposing native options', () => {
  const f = fixture();
  const reference = { ...f.native, options: { parsers: {}, serializers: {} } } as unknown as ReturnType<typeof postgres>;
  drizzle(reference); // Real maintained constructor establishes the comparison.
  const token = { neutral: true };
  for (const oid of [1184, 1082, 1083, 1114, 1182, 1185, 1115, 1231]) {
    expect(f.native.options.parsers[oid]?.(token)).toBe(reference.options.parsers[oid]?.(token));
    expect(f.native.options.serializers[oid]?.(token)).toBe(reference.options.serializers[oid]?.(token));
  }
  for (const oid of [114, 3802]) expect(f.native.options.serializers[oid]?.(token)).toBe(reference.options.serializers[oid]?.(token));
  assertClosed(sessionClient(f.database), f.nativeObjects);
});


it('requires an explicit connection before construction and opens the shared pool for the selected connection', async () => {
  nativeConstructor.calls.length = 0; nativeConstructor.native = undefined;
  expect(() => createApplicationPostgresQueryRuntime('')).toThrow('requires an explicit connection URL');
  expect(nativeConstructor.calls).toHaveLength(0);
  const f = fixture(); nativeConstructor.native = f.native;
  try {
    const connection = createApplicationPostgresQueryRuntime('postgres://reader:neutral@127.0.0.1:1/fixture', { max: 2, prepare: false });
    expect(nativeConstructor.calls).toHaveLength(1);
    expect(nativeConstructor.calls[0]?.[0]).toBe('postgres://reader:neutral@127.0.0.1:1/fixture');
    const selected = nativeConstructor.calls[0]?.[1];
    // The process's shared pool, whatever size the generated caller names.
    expect(selected).toMatchObject({ max: 8, idle_timeout: 30, prepare: false, host: ['127.0.0.1'], port: [1], user: 'reader', database: 'fixture' });
    if (!selected || typeof selected !== 'object') throw new Error('MISSING_SELECTED_CONNECTION');
    expect(Reflect.get(selected, 'password')()).toBe('neutral');
    assertClosed(sessionClient(connection.database), f.nativeObjects);
    expect(await connection.database.select().from(table)).toEqual([{ id: 7, label: 'neutral' }]);
    await connection.client.end();
  } finally { nativeConstructor.native = undefined; }
});


it('keeps independent root transactions usable after earlier scoped facades retire', async () => {
  const f = fixture();
  for (let index = 0; index < 2; index++) {
    await f.database.transaction(async transaction => {
      expect(await transaction.select().from(table)).toHaveLength(1);
    });
  }
  expect(f.events.map(event => [event.kind, event.scope])).toEqual([
    ['begin', 'transaction-1'], ['values', 'transaction-1'], ['commit', 'transaction-1'],
    ['begin', 'transaction-2'], ['values', 'transaction-2'], ['commit', 'transaction-2'],
  ]);
});


it('refuses socket, malformed multihost or implicit authorities and unknown/accessor options before driver construction', () => {
  nativeConstructor.calls.length = 0; nativeConstructor.native = undefined;
  for (const url of ['file:///fixture', 'postgres:///fixture', 'postgres://reader@host',
    'postgres://reader@%2Ftmp,other/fixture', 'postgres://reader@host:0/fixture',
    'postgres://reader@host-a:5432,/fixture', 'postgres://reader@,host-b:5432/fixture',
    'postgres://reader@host-a:5432,,host-b:5432/fixture', 'postgres://reader@host-a:5432,host-b:/fixture',
    `postgres://reader@${Array.from({ length: 17 }, (_, i) => `h${i}.test:5432`).join(',')}/fixture`]) {
    expect(() => createApplicationPostgresQueryRuntime(url)).toThrow('explicit TCP connection URL');
  }
  let reads = 0;
  for (const options of [{ path: './socket' }, { socket: () => {} }, { max: 0 }, { prepare: 'false' },
    Object.defineProperty({}, 'max', { enumerable: true, get() { reads++; return 2; } })]) {
    expect(() => Reflect.apply(createApplicationPostgresQueryRuntime, undefined, ['postgres://reader@127.0.0.1/fixture', options])).toThrow('pool options are invalid');
  }
  expect(reads).toBe(0); expect(nativeConstructor.calls).toHaveLength(0);
});

it('accepts validated multi-host TCP URLs with a single-host driver list and bounded socket dialer', async () => {
  const f = fixture(); nativeConstructor.native = f.native; nativeConstructor.calls.length = 0;
  try {
    const url = 'postgresql://reader:neutral@ro.example.test:5432,r.example.test:5433/fixture?sslmode=require';
    const connection = createApplicationPostgresQueryRuntime(url, { max: 2, prepare: false });
    expect(nativeConstructor.calls).toHaveLength(1);
    expect(nativeConstructor.calls[0]?.[0]).toBe(url);
    const selected = nativeConstructor.calls[0]?.[1];
    expect(selected).toMatchObject({ host: ['ro.example.test'], port: [5432], user: 'reader', database: 'fixture' });
    if (!selected || typeof selected !== 'object') throw new Error('MISSING_SELECTED_CONNECTION');
    expect(typeof Reflect.get(selected, 'socket')).toBe('function');
    await connection.client.end();
  } finally { nativeConstructor.native = undefined; }
});


it('preserves explicit IPv4, IPv6 and DNS connection selection through the real driver option parser without connecting', async () => {
  const real: unknown = await vi.importActual('postgres');
  if (!real || typeof real !== 'object') throw new Error('MISSING_DRIVER_MODULE');
  const nativeFactory: unknown = Reflect.get(real, 'default');
  if (typeof nativeFactory !== 'function') throw new Error('MISSING_DRIVER_FACTORY');
  const f = fixture(); nativeConstructor.native = f.native;
  try {
    for (const [authority, host] of [['127.0.0.1:1', '127.0.0.1'], ['[::1]:1', '::1'], ['db.example.test:1', 'db.example.test']]) {
      nativeConstructor.calls.length = 0;
      const runtime = createApplicationPostgresQueryRuntime(`postgres://reader:neutral@${authority}/fixture`, { max: 1 });
      const selected = nativeConstructor.calls[0];
      await runtime.client.end();
      if (!selected) throw new Error('MISSING_SELECTED_DRIVER_OPTIONS');
      // Constructor only: native queries remain lazy. No connection/query or
      // network child is started; inspect the real driver's normalized options.
      const native: unknown = Reflect.apply(nativeFactory, undefined, selected);
      if (typeof native !== 'function') throw new Error('MISSING_NATIVE_CONSTRUCTOR_RESULT');
      try {
        expect(Reflect.get(native, 'options')).toMatchObject({ host: [host], port: [1], user: 'reader', database: 'fixture' });
      } finally { await Reflect.get(native, 'end')(); }
    }
  } finally { nativeConstructor.native = undefined; }
});


it('keeps stable JSON parameters encoded under the real driver serializer policy without connecting', async () => {
  const real: unknown = await vi.importActual('postgres');
  if (!real || typeof real !== 'object') throw new Error('MISSING_DRIVER_MODULE');
  const nativeFactory: unknown = Reflect.get(real, 'default');
  if (typeof nativeFactory !== 'function') throw new Error('MISSING_DRIVER_FACTORY');
  const native: unknown = Reflect.apply(nativeFactory, undefined, ['postgres://reader:neutral@127.0.0.1:1/fixture', { max: 1 }]);
  if (typeof native !== 'function') throw new Error('MISSING_NATIVE_CONSTRUCTOR_RESULT');
  nativeConstructor.native = native;
  try {
    const runtime = createApplicationPostgresQueryRuntime('postgres://reader:neutral@127.0.0.1:1/fixture');
    const options: unknown = Reflect.get(native, 'options');
    if (!options || typeof options !== 'object') throw new Error('MISSING_NATIVE_OPTIONS');
    const serializers: unknown = Reflect.get(options, 'serializers');
    if (!serializers || typeof serializers !== 'object') throw new Error('MISSING_NATIVE_SERIALIZERS');
    const poolEncode: unknown = Reflect.get(serializers, '3802');
    if (typeof poolEncode !== 'function') throw new Error('MISSING_NATIVE_JSON_SERIALIZER');
    // A relational query carries Drizzle's codecs; a type they do not name falls back to the pool's serializer.
    const relational = { options: { parsers: {}, serializers: {} } };
    // typecast: the codec installer writes only `options.parsers` and `options.serializers` of the client it is given.
    installApplicationPostgresRelationalCodecs(relational as unknown as Parameters<typeof installApplicationPostgresRelationalCodecs>[0]);
    const own: unknown = Reflect.get(relational.options.serializers, '3802');
    const encode = typeof own === 'function' ? own : poolEncode;
    for (const value of [{ label: 'neutral' }, ['one', 2], 'text', 3, false, null]) {
      const parameter: unknown = runtime.client.json?.(value);
      if (!parameter || typeof parameter !== 'object') throw new Error('MISSING_NATIVE_JSON_PARAMETER');
      const selected: unknown = Reflect.get(parameter, 'value');
      expect(selected === null ? null : encode(selected)).toBe(value === null ? null : JSON.stringify(value));
    }
    await runtime.client.end();
  } finally { nativeConstructor.native = undefined; await Reflect.get(native, 'end')(); }
});

it('opens the shared pool with the URL\'s own connection options and keeps command transaction behavior in mixed gateways', async () => {
  const url = 'postgres://reader:local%2Btest@db.example.test:15432/fixture?sslmode=verify-full';
  const pool = Object.freeze({ max: 4, idle_timeout: 20, connect_timeout: 10, prepare: false });
  const prior = fixture(), mixed = fixture(), read = fixture();
  nativeConstructor.calls.length = 0;
  async function command(factory: typeof createApplicationPostgresMixedGatewayCommandSql, f: ReturnType<typeof fixture>) {
    nativeConstructor.native = f.native;
    const client = factory(url, pool);
    expect(client.json?.({ neutral: true })).toEqual({ type: 3802, value: { neutral: true } });
    await client.begin(async transaction => {
      expect(await transaction.unsafe('select $1', [7])).toEqual([{ id: 7, label: 'neutral' }]);
      const inner = sessionClient(transaction.database);
      expect(typeof inner.unsafe).toBe('function');
      expect(typeof inner.savepoint).toBe('function');
      expect(await inner.unsafe?.('select $1', [7])).toEqual([{ id: 7, label: 'neutral' }]);
    });
    f.fail();
    await expect(client.begin(transaction => transaction.unsafe('select failure'))).rejects.toBe(f.fault);
    await client.end({ timeout: 5 });
  }
  try {
    await command(createApplicationPostgresSql, prior);
    await command(createApplicationPostgresMixedGatewayCommandSql, mixed);
    expect(mixed.events).toEqual(prior.events);
    nativeConstructor.native = read.native;
    const runtime = createApplicationPostgresMixedGatewayQueryRuntime(url, pool);
    assertClosed(sessionClient(runtime.database), read.nativeObjects);
    await runtime.client.end({ timeout: 5 });
    // Each pool ended with its only lease, so each factory opened the shared pool again, with the process's options.
    const shared = { max: 8, idle_timeout: 30, max_lifetime: 1800, connect_timeout: 10, prepare: false };
    expect(nativeConstructor.calls).toEqual([[url, shared], [url, shared], [url, shared]]);
  } finally { nativeConstructor.native = undefined; }
});
