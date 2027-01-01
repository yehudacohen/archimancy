// One PostgreSQL pool per database per process.
//
// Every runtime subsystem of a process (commands, tasks, authority, feeds,
// streams, signals, queries, providers, tool servers) leases the same pool for
// a database URL instead of opening its own, so the process holds at most the
// shared ceiling (`ARCHIMANCY_POSTGRES_POOL_MAX`) plus one LISTEN connection,
// instead of the sum of every subsystem's maximum. A lease ends with `end()`;
// the last lease ends the pool.
//
// Drizzle installs its own value codecs on the client it wraps (temporal
// values stay text, JSON parameters pass through). A `codecs: 'relational'`
// lease is a view of the same pool whose queries carry those codecs (the owned
// postgres.js patch applies a query's own parsers and serializers), so they
// never reach raw SQL users and never need connections of their own. A pool is
// never shared across driver copies, so a separately scoped copy keeps its own.
//
// Nothing that pins a session uses a shared pool for long: the pool's LISTEN
// connection is the driver's own, a dedicated channel listener has its own
// connection (`listenApplicationPostgresChannel`), and advisory locks are
// transaction-scoped inside `begin()`.
import {
  applicationPostgresIdleTimeoutSeconds,
  applicationPostgresProcessMaxLifetimeSeconds,
  applicationPostgresProcessPoolMax,
} from '@archimancy/archimancy/postgres-runtime-contract';
import type postgres from 'postgres';
import {
  createApplicationPostgresMultiHostSocket,
  tryParseApplicationPostgresMultiHost,
} from './multihost-connection.js';

type PostgresDriver = typeof postgres;
type PostgresClient = ReturnType<PostgresDriver>;
type PostgresOptions = NonNullable<Parameters<PostgresDriver>[1]>;

/** Value codecs a leased pool uses: the driver's own, or the ones Drizzle installs on its client. */
export type ApplicationPostgresPoolCodecs = 'native' | 'relational';

export interface ApplicationPostgresPoolLeaseOptions {
  readonly codecs?: ApplicationPostgresPoolCodecs;
  /**
   * Connection fields that replace the URL's own (the closed query runtime's exact host, port and credentials).
   * Their pool is keyed separately from the URL's.
   */
  readonly connection?: Readonly<Record<string, unknown>>;
  readonly connectionKey?: string;
}

interface SharedPool {
  readonly client: PostgresClient;
  leases: number;
}

/** A query's own value codecs, by type OID; types it does not name use the pool's. */
interface QueryCodecs {
  readonly parsers: Record<number, (value: string) => unknown>;
  readonly serializers: Record<number, (value: unknown) => unknown>;
}

const pools = new WeakMap<PostgresDriver, Map<string, SharedPool>>();

/** Client members that only build parameter values and never reach a connection. */
const pureMembers = new Set(['json', 'array', 'typed']);

/** PostgreSQL temporal and array OIDs whose text Drizzle maps itself, and the JSON serializers it bypasses. */
const relationalTransparentOids = [1184, 1082, 1083, 1114, 1182, 1185, 1115, 1231] as const;

const transparentCodec = (value: unknown) => value;
const relationalCodecs: QueryCodecs = {
  parsers: {},
  serializers: { 114: transparentCodec, 3802: transparentCodec },
};
for (const oid of relationalTransparentOids) {
  relationalCodecs.parsers[oid] = transparentCodec;
  relationalCodecs.serializers[oid] = transparentCodec;
}

/** Wrap a transaction/savepoint driver view so every Drizzle query carries relational codecs without mutating the pool. */
export function withApplicationPostgresRelationalCodecs<T extends object>(transaction: T): T {
  // typecast: view() forwards unsafe/begin/savepoint/reserve while attaching Drizzle's per-query codecs.
  return view(transaction as unknown as PostgresClient, (run) => run(), relationalCodecs, new Set()) as unknown as T;
}

/** Install Drizzle's postgres-js value codecs on a client, as `drizzle(client)` does. */
export function installApplicationPostgresRelationalCodecs(client: PostgresClient): void {
  Object.assign(client.options.parsers, relationalCodecs.parsers);
  Object.assign(client.options.serializers, relationalCodecs.serializers);
}

/** Whether a postgres.js driver applies a query's own parsers and serializers (the owned patch marks it). */
export function applicationPostgresDriverCarriesQueryCodecs(driver: PostgresDriver): boolean {
  return Reflect.get(driver, 'archimancyQueryCodecs') === true;
}

/** The options every shared pool opens with. */
export function applicationPostgresSharedPoolOptions(): PostgresOptions {
  return {
    max: applicationPostgresProcessPoolMax(),
    idle_timeout: applicationPostgresIdleTimeoutSeconds,
    max_lifetime: applicationPostgresProcessMaxLifetimeSeconds(),
    connect_timeout: 10,
    prepare: false,
  };
}

function ended(): Error {
  return Object.assign(new Error('This PostgreSQL pool lease has ended.'), { code: 'CONNECTION_ENDED' });
}

type Operation = (run: () => unknown) => unknown;

/**
 * A forwarding client over `sql` (a pool, transaction or reserved connection): every query it starts runs through
 * `guard`, and, with `codecs`, carries them; transactions, savepoints and reservations are viewed the same way.
 */
function view(sql: PostgresClient, guard: Operation, codecs: QueryCodecs | undefined, skip: ReadonlySet<string>): PostgresClient {
  const withCodecs = (query: unknown) => {
    // A query is thenable and carries its options until it runs; helpers (identifiers, fragments) carry none.
    if (codecs && query && typeof query === 'object' && 'then' in query && 'options' in query) {
      const options: unknown = Reflect.get(query, 'options');
      if (options && typeof options === 'object') Object.assign(options, codecs);
    }
    return query;
  };
  const viewCallback = (value: unknown) => typeof value === 'function'
    ? (inner: PostgresClient) => value(view(inner, run => run(), codecs, new Set()))
    : value;
  const forwarded: Record<string, (member: (...args: unknown[]) => unknown) => (...args: unknown[]) => unknown> = {
    unsafe: member => (query, args, options) => {
      // As the driver reads `unsafe(query, options)`: a second argument that is not a parameter list is the options.
      const [values, given]: [unknown, object] = options === undefined && args !== undefined && !Array.isArray(args)
        ? [[], typeof args === 'object' && args !== null ? args : {}]
        : [args ?? [], typeof options === 'object' && options !== null ? options : {}];
      return guard(() => member(query, values, codecs ? { ...given, ...codecs } : given));
    },
    begin: member => (...args) => guard(() => member(...args.map(viewCallback))),
    savepoint: member => (...args) => guard(() => member(...args.map(viewCallback))),
    // typecast: the driver's reserve() resolves to a client of the same shape as the pool's.
    reserve: member => () => guard(async () => view(await member() as PostgresClient, run => run(), codecs, new Set())),
  };
  // typecast: a forwarding function carries the viewed client's members; postgres-js declares them on one callable.
  const client = ((...args: Parameters<PostgresClient>) => guard(() => withCodecs(sql(...args)))) as unknown as PostgresClient;
  for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(sql))) {
    if (name === 'length' || name === 'name' || name === 'prototype' || skip.has(name)) continue;
    if (typeof descriptor.value === 'function') {
      // typecast: a client member is a function of the viewed client; the view forwards its arguments.
      const member = (descriptor.value as (...memberArgs: unknown[]) => unknown).bind(sql);
      const forward = forwarded[name];
      Object.defineProperty(client, name, {
        ...descriptor,
        value: forward ? forward(member) : pureMembers.has(name) ? member : (...memberArgs: unknown[]) => guard(() => member(...memberArgs)),
      });
    } else if (name === 'options' && codecs) {
      // Drizzle installs its codecs on `options`; on a view they land in the view's own codecs, never the pool's.
      Object.defineProperty(client, name, { ...descriptor, value: { ...descriptor.value, ...codecs } });
    } else {
      Object.defineProperty(client, name, descriptor);
    }
  }
  return client;
}

/**
 * Lease this process's shared pool for `url` through `driver`. The returned client is the driver's own client for
 * queries, transactions and reservations; its `end()` ends only this lease, and the pool closes when its last lease
 * ends. A relational lease's queries carry Drizzle's codecs over the same connections.
 */
export function leaseApplicationPostgresPool(
  driver: PostgresDriver,
  url: string,
  options: ApplicationPostgresPoolLeaseOptions = {},
): PostgresClient {
  if (typeof url !== 'string' || !url.trim()) throw new Error('A shared PostgreSQL pool requires a connection URL.');
  const codecs = options.codecs ?? 'native';
  if (codecs !== 'native' && codecs !== 'relational') throw new Error('A shared PostgreSQL pool requires native or relational codecs.');
  if (options.connection && !options.connectionKey) throw new Error('A shared PostgreSQL pool with replaced connection fields requires a key.');
  let byKey = pools.get(driver);
  if (!byKey) {
    byKey = new Map();
    pools.set(driver, byKey);
  }
  // A driver that cannot carry a query's own codecs (one without the owned postgres.js patch, such as an application's
  // own unpatched install) would apply the pool's codecs to a relational query: a relational lease then has a pool of
  // its own with Drizzle's codecs installed, as before views existed.
  const separate = codecs === 'relational' && !applicationPostgresDriverCarriesQueryCodecs(driver);
  const key = JSON.stringify([separate ? 'relational' : null, options.connectionKey ?? null, url]);
  let pool = byKey.get(key);
  if (!pool) {
    const baseOptions = applicationPostgresSharedPoolOptions();
    const multiHost = options.connection ? undefined : tryParseApplicationPostgresMultiHost(url);
    const multiHostOverride = multiHost && multiHost.hosts[0] !== undefined && multiHost.ports[0] !== undefined
      ? {
        // typecast: postgres.js parseOptions supports paired host/port arrays, but its public Options type does not.
        host: [multiHost.hosts[0]] as unknown as string,
        // typecast: postgres.js parseOptions supports paired host/port arrays, but its public Options type does not.
        port: [multiHost.ports[0]] as unknown as number,
        socket: createApplicationPostgresMultiHostSocket({
          hosts: multiHost.hosts,
          ports: multiHost.ports,
          connectTimeoutSeconds: baseOptions.connect_timeout,
        }),
      }
      : undefined;
    pool = { client: driver(url, { ...baseOptions, ...multiHostOverride, ...options.connection }), leases: 0 };
    if (separate) installApplicationPostgresRelationalCodecs(pool.client);
    byKey.set(key, pool);
  }
  const shared = pool;
  const registry = byKey;
  shared.leases += 1;
  let released: Promise<void> | undefined;
  // After its end, a lease's queries and transactions reject, as the driver's do after its own end.
  const guard: Operation = (run) => released ? Promise.reject(ended()) : run();
  const end: PostgresClient['end'] = async (endOptions) => {
    if (released) return released;
    shared.leases -= 1;
    if (shared.leases > 0) {
      released = Promise.resolve();
      return released;
    }
    if (registry.get(key) === shared) registry.delete(key);
    released = shared.client.end(endOptions);
    return released;
  };
  const queryCodecs: QueryCodecs | undefined = codecs === 'relational' && !separate ? { parsers: {}, serializers: {} } : undefined;
  // The lease has no `close` (which would close every lease's connections) and its own `end`.
  const lease = view(shared.client, guard, queryCodecs, new Set(['end', 'close']));
  if (queryCodecs) installApplicationPostgresRelationalCodecs(lease);
  Object.defineProperty(lease, 'end', { configurable: true, enumerable: true, writable: true, value: end });
  return lease;
}
