import { types } from 'node:util';
import type { ApplicationPostgresClientOptions } from '@archimancy/archimancy/postgres-runtime-contract';
import postgres from 'postgres';
import { createClosedPostgresQueryRuntime } from './closed-query-client.js';
import {
  createApplicationPostgresMultiHostSocket,
  parseApplicationPostgresTcpConnection,
} from './multihost-connection.js';
import { createApplicationPostgresSqlFromNative } from './native-sql.js';
import {
  applicationPostgresSharedPoolOptions,
  leaseApplicationPostgresPool,
} from './shared-pool.js';

function poolOptions(value: ApplicationPostgresClientOptions): ApplicationPostgresClientOptions {
  const invalid = () => new Error('PostgreSQL query runtime pool options are invalid.');
  if (!value || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw invalid();
  const result: { -readonly [K in keyof ApplicationPostgresClientOptions]: ApplicationPostgresClientOptions[K] } = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') throw invalid();
    const field = Object.getOwnPropertyDescriptor(value, key), option: unknown = field?.value;
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) throw invalid();
    if (key === 'prepare') {
      if (typeof option !== 'boolean') throw invalid();
      result.prepare = option;
    } else if (key === 'max' || key === 'idle_timeout' || key === 'connect_timeout') {
      if (typeof option !== 'number' || !Number.isFinite(option) || option < 0
        || key === 'max' && (!Number.isSafeInteger(option) || option < 1)) throw invalid();
      result[key] = option;
    } else throw invalid();
  }
  return Object.freeze(result);
}

/** Maintained generated-query connection boundary. The compiler scopes this
 * factory's driver dependency to a deny-only filesystem port; ordinary SQL
 * factories keep their existing capabilities. This function alone grants no
 * module-resolution, retained-output or process-reuse authority. */
export function createApplicationPostgresQueryRuntime(url: string, options: ApplicationPostgresClientOptions = {}) {
  const selected = parseApplicationPostgresTcpConnection(url);
  poolOptions(options);
  const firstHost = selected.hosts[0];
  const firstPort = selected.ports[0];
  if (firstHost === undefined || firstPort === undefined) {
    throw new Error('PostgreSQL query runtime requires an explicit TCP connection URL.');
  }
  // Explicit TCP/credential fields prevent socket/path options or ambient host,
  // port, user, database and password from replacing the selected connection.
  // Always hand postgres.js a single-element host/port array: IPv6 stays intact
  // without re-splitting on colons, and multi-host failover runs inside our
  // bounded `socket` factory to avoid postgres.js's ECONNREFUSED spin loop and
  // shared-retries backoff storm on `max > 1`.
  // typecast: postgres.js parseOptions supports paired host/port arrays, but its public Options declaration exposes only string/number.
  const host = [firstHost] as unknown as string;
  // typecast: postgres.js option types are wider than the single selected host and port.
  const port = [firstPort] as unknown as number;
  const socket = selected.hosts.length > 1
    ? createApplicationPostgresMultiHostSocket({
      hosts: selected.hosts,
      ports: selected.ports,
      connectTimeoutSeconds: applicationPostgresSharedPoolOptions().connect_timeout,
    })
    : undefined;
  // A relational lease of the process's pool for exactly these selected fields.
  return createClosedPostgresQueryRuntime(leaseApplicationPostgresPool(postgres, url, {
    codecs: 'relational',
    connection: {
      host,
      port,
      user: selected.user,
      database: selected.database,
      password: selected.password,
      ...(socket ? { socket } : {}),
    },
    connectionKey: 'selected-tcp',
  }));
}

/** Connection compatibility for generated mixed query/command gateways. The
 * same private driver edge denies file queries. Preserve the existing
 * postgres.js URL, pool and TLS interpretation. */
export function createApplicationPostgresMixedGatewayQueryRuntime(url: string, _options: ApplicationPostgresClientOptions = {}) {
  return createClosedPostgresQueryRuntime(leaseApplicationPostgresPool(postgres, url, { codecs: 'relational' }));
}

/** Keep the same driver and transaction adapter used by the ordinary
 * command gateway, with the generated gateway's private filesystem port. */
export function createApplicationPostgresMixedGatewayCommandSql(url: string, _options: ApplicationPostgresClientOptions = {}) {
  return createApplicationPostgresSqlFromNative(leaseApplicationPostgresPool(postgres, url));
}
