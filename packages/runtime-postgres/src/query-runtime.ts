import { types } from 'node:util';
import type { ApplicationPostgresClientOptions } from '@archimancy/archimancy/postgres-runtime-contract';
import postgres from 'postgres';
import { createClosedPostgresQueryRuntime } from './closed-query-client.js';
import { createApplicationPostgresSqlFromNative } from './native-sql.js';
import { leaseApplicationPostgresPool } from './shared-pool.js';

function connection(url: string) {
  if (typeof url !== 'string' || !url.trim()) throw new Error('PostgreSQL query runtime requires an explicit connection URL.');
  try {
    const parsed = new URL(url), host = decodeURIComponent(parsed.hostname).replace(/^\[|\]$/gu, '');
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || !host || /[/\\,\0\r\n]/u.test(host)
      || !parsed.username || parsed.pathname.length <= 1) throw new Error('invalid');
    const port = parsed.port ? Number(parsed.port) : 5432; // PostgreSQL's protocol port, not an inferred provider binding.
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid');
    const password = decodeURIComponent(parsed.password);
    return { host: [host], port: [port], user: decodeURIComponent(parsed.username), database: parsed.pathname.slice(1), password: () => password };
  } catch { throw new Error('PostgreSQL query runtime requires an explicit single-host TCP connection URL.'); }
}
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
  const selected = connection(url);
  poolOptions(options);
  // Explicit TCP/credential fields prevent socket/path options or ambient host,
  // port, user, database and password from replacing the selected connection.
  // typecast: postgres.js parseOptions supports paired host/port arrays, but
  // its public Options declaration exposes only string/number. Exact one-element
  // arrays keep IPv6 intact instead of re-splitting it on colons as host text.
  // typecast: postgres.js option types are wider than the single selected host and port.
  const host = selected.host as unknown as string;
  // typecast: postgres.js option types are wider than the single selected host and port.
  const port = selected.port as unknown as number;
  // A relational lease of the process's pool for exactly these selected fields.
  return createClosedPostgresQueryRuntime(leaseApplicationPostgresPool(postgres, url, {
    codecs: 'relational', connection: { ...selected, host, port }, connectionKey: 'selected-tcp',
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
