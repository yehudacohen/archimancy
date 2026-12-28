/** Connections PostgreSQL keeps for superusers (`superuser_reserved_connections`). */
const superuserReserve = 3;
/** The provisioner role's connection limit per product environment, and a shared installation's login role limit. */
const provisionerConnections = 4;
export const applicationPostgresInstallationConnectionLimit = 16;
const installationConnections = applicationPostgresInstallationConnectionLimit;
/** Direct connections one product database may hold at once: its migrations and the runtime role. */
export const applicationPostgresDirectConnectionsPerDatabase = 5;
const directConnectionsPerDatabase = applicationPostgresDirectConnectionsPerDatabase;
/** Clients one pooler instance accepts; clients are cheap, server connections are what the pooler bounds. */
export const applicationPostgresPoolerMaxClientConnections = 1000;
/** Server connections one (database, role) pool opens, at most, before its database's cap applies. */
const defaultPoolSizeCeiling = 20;
/** Tighter defaults for `< 4Gi` Postgres containers: enough per-database slots so ~25–35 distinct workload roles and bursty workflow workers avoid both `default_pool_size` queueing and `max_db_connections` eviction thrash, while `server_idle_timeout` reclaims idle backends inside the cgroup memory limit. */
const smallInstanceMemoryThresholdMiB = 4096;
const smallInstanceDefaultPoolSizeCeiling = 12;
const smallInstanceMaxDbConnectionsCeiling = 44;
export const applicationPostgresPoolerDefaultInstances = 2;

function parseMemoryLimitMiB(memoryLimit: string | undefined): number | undefined {
  if (!memoryLimit) return undefined;
  const match = /^(\d+)(Mi|Gi|Ti|M|G)$/u.exec(memoryLimit.trim());
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2];
  const limitMiB = unit === 'Ti' ? amount * 1024 * 1024 : unit === 'Gi' || unit === 'G' ? amount * 1024 : amount;
  return Number.isFinite(limitMiB) ? limitMiB : undefined;
}

export interface ApplicationPostgresPoolerDatabaseOverride {
  /** Server connections one pooler instance may hold to this database. */
  readonly maxDbConnections?: number;
}

export interface ApplicationPostgresPoolerDatabaseLimit {
  readonly maxDbConnections: number;
  /** Server connections the pooler as a whole may hold to this database across all instances. */
  readonly connectionsPerDatabase: number;
  /** Total PostgreSQL `ALTER DATABASE ... CONNECTION LIMIT` (pooled cap + reserved direct connections for this database). */
  readonly databaseConnectionLimit: number;
}

export interface ApplicationPostgresReadPoolerInput {
  /** CNPG 1.30+ Pooler type: `'ro'` (default, standbys only; requires `instances >= 3`) or `'r'` (primary + standbys). */
  readonly type?: 'ro' | 'r';
  readonly instances?: number;
  readonly defaultPoolSize?: number;
  readonly maxDbConnections?: number;
  readonly databaseOverrides?: Readonly<Record<string, ApplicationPostgresPoolerDatabaseOverride>>;
  readonly serverIdleTimeout?: number;
  readonly reservePoolSize?: number;
  readonly reservePoolTimeout?: number;
}

export interface ApplicationPostgresReadPoolerDatabaseLimit {
  readonly maxDbConnections: number;
  /** Server connections the read pooler as a whole may hold to this database across all instances. */
  readonly connectionsPerDatabase: number;
}

export interface ApplicationPostgresReadPoolerSizing {
  readonly type: 'ro' | 'r';
  readonly instances: number;
  readonly maxClientConnections: number;
  readonly defaultPoolSize: number;
  readonly maxDbConnections: number;
  readonly connectionsPerDatabase: number;
  readonly databaseLimits?: Readonly<Record<string, ApplicationPostgresReadPoolerDatabaseLimit>>;
  readonly serverIdleTimeout?: number;
  readonly reservePoolSize?: number;
  readonly reservePoolTimeout?: number;
}

export interface ApplicationPostgresPoolerSizing {
  readonly instances: number;
  readonly maxClientConnections: number;
  readonly defaultPoolSize: number;
  /** Global `max_db_connections` applied to the CNPG `Pooler` resource per pooler instance. */
  readonly maxDbConnections: number;
  /** Server connections the pooler as a whole may hold to one unoverridden database; no role can hold more through it. */
  readonly connectionsPerDatabase: number;
  /**
   * Effective per-database pooler limits for databases listed in `databaseOverrides`,
   * `directReadConnectionsByDatabase`, or when `readPooler` is configured.
   */
  readonly databaseLimits?: Readonly<Record<string, ApplicationPostgresPoolerDatabaseLimit>>;
  /** Joint sizing for an optional CNPG `type: 'ro'` Pooler (requires `clusterInstances >= 3`). */
  readonly readPooler?: ApplicationPostgresReadPoolerSizing;
  /** Optional PgBouncer `server_idle_timeout` in seconds (`0` disables idle close; composition defaults to `60`). */
  readonly serverIdleTimeout?: number;
  /**
   * Optional PgBouncer `reserve_pool_size` (extra server connections a pool may borrow within `maxDbConnections`;
   * composition defaults to `0`). Does not raise `connectionsPerDatabase`, because `max_db_connections` caps total
   * server connections per database across default and reserve pools.
   */
  readonly reservePoolSize?: number;
  /** Optional PgBouncer `reserve_pool_timeout` in seconds before a waiting client may use the reserve pool. */
  readonly reservePoolTimeout?: number;
}

/**
 * Sizes the platform pooler for the whole server, not per caller. Whatever the server's `max_connections` is, minus
 * what direct connections can hold (superusers, every environment's provisioner, every shared installation, and each
 * database's migrations and runtime role), is divided over the pooler instances and the pooled databases. For small
 * (`< 4Gi`) Postgres containers without explicit pooler overrides, caps `defaultPoolSize` to 12 and `maxDbConnections`
 * to 44 per pooler instance (within the server's `max_connections` budget) so bursty workers avoid client queueing and
 * distinct workload roles avoid eviction thrash while idle backend relcache/syscache RSS stays safely inside the
 * container's memory limit.
 *
 * Optional `databaseOverrides` lets low-concurrency databases declare smaller per-instance caps while high-concurrency
 * databases receive larger caps, still strictly bounded by `direct + instances * sum(perDatabaseMaxDb) <= maxConnections`.
 * Because CloudNativePG's `Pooler` CRD exposes only global `[pgbouncer]` parameters, the emitted global
 * `maxDbConnections` is raised to cover the largest overridden cap while exact per-database limits are returned in
 * `databaseLimits` and enforced directly on each database via PostgreSQL `ALTER DATABASE ... CONNECTION LIMIT`
 * (pooled cap plus reserved direct connections) so multiple workload roles sharing a smaller database cannot
 * collectively exceed its allocation or the server's `max_connections` budget. Trade-off: under burst traffic to a
 * smaller-cap database while global `max_db_connections` is higher, PostgreSQL may reject new pooled connections
 * (and potentially compete with reserved direct connections for that database until pooled backends close).
 * When all databases specify explicit overrides and `defaultPoolSize` is omitted, `defaultPoolSize` is clamped to
 * the smallest effective per-database `maxDbConnections` so no database receives a default pool larger than its cap.
 * Per-database `defaultPoolSize` overrides are rejected because CloudNativePG's `Pooler` supports only a global
 * `default_pool_size`.
 *
 * Optional PgBouncer tuning overrides (`serverIdleTimeout`, `reservePoolSize`, `reservePoolTimeout`) are validated
 * and forwarded only when specified. Because PgBouncer enforces `max_db_connections` as a hard cap across both default
 * and reserve pools, `reservePoolSize` does not increase `connectionsPerDatabase`.
 */
export function applicationPostgresPoolerSizing(input: {
  readonly maxConnections: number;
  readonly databases: number;
  readonly environments: number;
  readonly installations: number;
  readonly instances?: number;
  readonly memoryLimit?: string;
  readonly defaultPoolSize?: number;
  readonly maxDbConnections?: number;
  readonly databaseNames?: readonly string[];
  readonly databaseOverrides?: Readonly<Record<string, ApplicationPostgresPoolerDatabaseOverride>>;
  /** Per-database direct `<cluster>-r` client connections (NOT multiplied by pooler instances). */
  readonly directReadConnectionsByDatabase?: Readonly<Record<string, number>>;
  /** Optional CNPG `type: 'ro'` PgBouncer Pooler budgeted jointly with the `rw` pooler. */
  readonly readPooler?: ApplicationPostgresReadPoolerInput;
  readonly serverIdleTimeout?: number;
  readonly reservePoolSize?: number;
  readonly reservePoolTimeout?: number;
}): ApplicationPostgresPoolerSizing {
  const instances = input.instances ?? applicationPostgresPoolerDefaultInstances;
  if (!Number.isInteger(instances) || instances < 1) throw new Error('Postgres pooler instances must be a positive integer.');
  if (input.databases < 1) throw new Error('A Postgres pooler serves at least one product database.');
  const knownDatabases = input.databaseNames ? new Set(input.databaseNames) : undefined;
  let directReadTotal = 0;
  const directReadEntries = Object.entries(input.directReadConnectionsByDatabase ?? {});
  for (const [dbName, count] of directReadEntries) {
    if (!dbName || dbName.trim() !== dbName) {
      throw new Error(`Postgres pooler directReadConnectionsByDatabase key "${dbName}" must be a non-empty database name.`);
    }
    if (knownDatabases && !knownDatabases.has(dbName)) {
      throw new Error(`Postgres pooler directReadConnectionsByDatabase names unknown pooled database "${dbName}".`);
    }
    if (!Number.isInteger(count) || count < 0) {
      throw new Error(`Postgres pooler directReadConnectionsByDatabase["${dbName}"] must be a non-negative integer.`);
    }
    directReadTotal += count;
  }
  const direct = superuserReserve + provisionerConnections * input.environments + installationConnections * input.installations
    + directConnectionsPerDatabase * input.databases;
  const budget = input.maxConnections - direct - directReadTotal;
  if (budget < 1) {
    const reservedLabel = directReadTotal > 0 ? `${direct} direct and ${directReadTotal} direct read` : `${direct} direct`;
    throw new Error(`Postgres maxConnections ${input.maxConnections} leaves ${Math.max(budget, 0)} for pooled traffic after ${reservedLabel} connections, too few for ${input.databases} database(s) across ${instances} pooler instance(s).`);
  }
  const limitMiB = parseMemoryLimitMiB(input.memoryLimit);
  const isSmallInstance = limitMiB !== undefined && limitMiB < smallInstanceMemoryThresholdMiB;
  const poolSizeCeiling = isSmallInstance ? smallInstanceDefaultPoolSizeCeiling : defaultPoolSizeCeiling;

  if (input.maxDbConnections !== undefined && (!Number.isInteger(input.maxDbConnections) || input.maxDbConnections < 1)) {
    throw new Error('Postgres pooler maxDbConnections must be a positive integer.');
  }
  if (input.defaultPoolSize !== undefined && (!Number.isInteger(input.defaultPoolSize) || input.defaultPoolSize < 1)) {
    throw new Error('Postgres pooler defaultPoolSize must be a positive integer.');
  }

  const readPoolerInput = input.readPooler;
  let readPoolerInstances = 0;
  let roOverrideEntries: Array<readonly [string, ApplicationPostgresPoolerDatabaseOverride]> = [];
  let roExplicitOverrideMaxDbSum = 0;
  let roExplicitOverrideCountWithMaxDb = 0;
  let roTotalReserved = 0;
  if (readPoolerInput) {
    if (readPoolerInput.type !== undefined && readPoolerInput.type !== 'ro' && readPoolerInput.type !== 'r') {
      throw new Error(`Postgres readPooler type must be "ro" or "r", received ${JSON.stringify(readPoolerInput.type)}.`);
    }
    readPoolerInstances = readPoolerInput.instances ?? applicationPostgresPoolerDefaultInstances;
    if (!Number.isInteger(readPoolerInstances) || readPoolerInstances < 1) {
      throw new Error('Postgres readPooler instances must be a positive integer.');
    }
    if (readPoolerInput.maxDbConnections !== undefined && (!Number.isInteger(readPoolerInput.maxDbConnections) || readPoolerInput.maxDbConnections < 1)) {
      throw new Error('Postgres readPooler maxDbConnections must be a positive integer.');
    }
    if (readPoolerInput.defaultPoolSize !== undefined && (!Number.isInteger(readPoolerInput.defaultPoolSize) || readPoolerInput.defaultPoolSize < 1)) {
      throw new Error('Postgres readPooler defaultPoolSize must be a positive integer.');
    }
    if (readPoolerInput.serverIdleTimeout !== undefined && (!Number.isInteger(readPoolerInput.serverIdleTimeout) || readPoolerInput.serverIdleTimeout < 0)) {
      throw new Error('Postgres readPooler serverIdleTimeout must be a non-negative integer.');
    }
    if (readPoolerInput.reservePoolSize !== undefined && (!Number.isInteger(readPoolerInput.reservePoolSize) || readPoolerInput.reservePoolSize < 0)) {
      throw new Error('Postgres readPooler reservePoolSize must be a non-negative integer.');
    }
    if (readPoolerInput.reservePoolTimeout !== undefined && (!Number.isInteger(readPoolerInput.reservePoolTimeout) || readPoolerInput.reservePoolTimeout < 1)) {
      throw new Error('Postgres readPooler reservePoolTimeout must be a positive integer.');
    }
    roOverrideEntries = Object.entries(readPoolerInput.databaseOverrides ?? {});
    for (const [dbName, override] of roOverrideEntries) {
      if (!dbName || dbName.trim() !== dbName) {
        throw new Error(`Postgres readPooler databaseOverrides key "${dbName}" must be a non-empty database name.`);
      }
      if (knownDatabases && !knownDatabases.has(dbName)) {
        throw new Error(`Postgres readPooler databaseOverrides names unknown pooled database "${dbName}".`);
      }
      if ('defaultPoolSize' in override && override.defaultPoolSize !== undefined) {
        throw new Error(`Postgres readPooler databaseOverrides["${dbName}"].defaultPoolSize is not supported; CloudNativePG Pooler supports only a global defaultPoolSize.`);
      }
      if (override.maxDbConnections !== undefined) {
        if (!Number.isInteger(override.maxDbConnections) || override.maxDbConnections < 1) {
          throw new Error(`Postgres readPooler databaseOverrides["${dbName}"].maxDbConnections must be a positive integer.`);
        }
        roExplicitOverrideMaxDbSum += override.maxDbConnections;
        roExplicitOverrideCountWithMaxDb += 1;
      }
    }
    if (roOverrideEntries.length > input.databases) {
      throw new Error(`Postgres readPooler databaseOverrides specifies ${roOverrideEntries.length} databases, but only ${input.databases} pooled database(s) exist.`);
    }
    const roUnoverriddenCount = input.databases - roExplicitOverrideCountWithMaxDb;
    if (roUnoverriddenCount > 0 && readPoolerInput.maxDbConnections === undefined) {
      throw new Error('Postgres readPooler requires explicit maxDbConnections (or databaseOverrides for every database) so the joint rw + ro connection budget is deterministic.');
    }
    roTotalReserved = (roExplicitOverrideMaxDbSum + roUnoverriddenCount * (readPoolerInput.maxDbConnections ?? 0)) * readPoolerInstances;
  }

  const overrideEntries = Object.entries(input.databaseOverrides ?? {});
  let explicitOverrideMaxDbSum = 0;
  let explicitOverrideCountWithMaxDb = 0;
  for (const [dbName, override] of overrideEntries) {
    if (!dbName || dbName.trim() !== dbName) {
      throw new Error(`Postgres pooler databaseOverrides key "${dbName}" must be a non-empty database name.`);
    }
    if (knownDatabases && !knownDatabases.has(dbName)) {
      throw new Error(`Postgres pooler databaseOverrides names unknown pooled database "${dbName}".`);
    }
    if ('defaultPoolSize' in override && override.defaultPoolSize !== undefined) {
      throw new Error(`Postgres pooler databaseOverrides["${dbName}"].defaultPoolSize is not supported; CloudNativePG Pooler supports only a global defaultPoolSize.`);
    }
    if (override.maxDbConnections !== undefined) {
      if (!Number.isInteger(override.maxDbConnections) || override.maxDbConnections < 1) {
        throw new Error(`Postgres pooler databaseOverrides["${dbName}"].maxDbConnections must be a positive integer.`);
      }
      explicitOverrideMaxDbSum += override.maxDbConnections;
      explicitOverrideCountWithMaxDb += 1;
    }
  }
  if (overrideEntries.length > input.databases) {
    throw new Error(`Postgres pooler databaseOverrides specifies ${overrideEntries.length} databases, but only ${input.databases} pooled database(s) exist.`);
  }

  const remainingBudget = budget - roTotalReserved - explicitOverrideMaxDbSum * instances;
  const unoverriddenMaxDbCount = input.databases - explicitOverrideCountWithMaxDb;
  let baseMaxDbConnections: number;
  if (unoverriddenMaxDbCount > 0) {
    const budgetMaxDbConnections = Math.floor(remainingBudget / (instances * unoverriddenMaxDbCount));
    if (budgetMaxDbConnections < 1) {
      if (explicitOverrideCountWithMaxDb === 0 && roTotalReserved === 0 && directReadTotal === 0) {
        throw new Error(`Postgres maxConnections ${input.maxConnections} leaves ${Math.max(budget, 0)} for pooled traffic after ${direct} direct connections, too few for ${input.databases} database(s) across ${instances} pooler instance(s).`);
      }
      throw new Error(`Postgres maxConnections ${input.maxConnections} leaves ${Math.max(remainingBudget, 0)} for ${unoverriddenMaxDbCount} remaining pooled database(s) after ${direct} direct, ${directReadTotal} direct read, ${roTotalReserved} read-pooler, and ${explicitOverrideMaxDbSum * instances} overridden pooled connections across ${instances} pooler instance(s).`);
    }
    if (input.maxDbConnections !== undefined) {
      if (input.maxDbConnections > budgetMaxDbConnections) {
        throw new Error(`Postgres pooler maxDbConnections ${input.maxDbConnections} exceeds available server budget ${budgetMaxDbConnections} per database across ${instances} pooler instance(s).`);
      }
      baseMaxDbConnections = input.maxDbConnections;
    } else {
      baseMaxDbConnections = isSmallInstance
        ? Math.min(budgetMaxDbConnections, smallInstanceMaxDbConnectionsCeiling)
        : budgetMaxDbConnections;
    }
  } else {
    if (remainingBudget < 0) {
      const jointLabel = roTotalReserved > 0 || directReadTotal > 0
        ? ` (maxConnections ${input.maxConnections} minus ${direct} direct, ${directReadTotal} direct read, ${roTotalReserved} read-pooler)`
        : ` (maxConnections ${input.maxConnections} minus ${direct} direct)`;
      throw new Error(`Postgres pooler databaseOverrides requires ${explicitOverrideMaxDbSum * instances} pooled connections across ${instances} pooler instance(s), exceeding available server budget ${budget - roTotalReserved}${jointLabel}.`);
    }
    baseMaxDbConnections = 0;
  }

  const roOverridesByDb = new Map(roOverrideEntries);
  const rwOverridesByDb = new Map(overrideEntries);
  const directReadByDb = new Map(directReadEntries);
  const trackedDatabaseNames = new Set<string>([
    ...rwOverridesByDb.keys(),
    ...roOverridesByDb.keys(),
    ...directReadByDb.keys(),
    ...(readPoolerInput && input.databaseNames ? input.databaseNames : []),
  ]);

  let maxOverriddenDbConnections = 0;
  let minOverriddenDbConnections = Number.POSITIVE_INFINITY;
  for (const [, override] of overrideEntries) {
    const effectiveMaxDb = override.maxDbConnections ?? baseMaxDbConnections;
    if (effectiveMaxDb > maxOverriddenDbConnections) maxOverriddenDbConnections = effectiveMaxDb;
    if (effectiveMaxDb < minOverriddenDbConnections) minOverriddenDbConnections = effectiveMaxDb;
  }

  let readPoolerSizing: ApplicationPostgresReadPoolerSizing | undefined;
  const roDatabaseLimits: Record<string, ApplicationPostgresReadPoolerDatabaseLimit> = {};
  if (readPoolerInput) {
    const roBaseMaxDb = readPoolerInput.maxDbConnections ?? 0;
    let roMaxDb = roBaseMaxDb;
    let roMinDb = roOverrideEntries.length === input.databases ? Number.POSITIVE_INFINITY : roBaseMaxDb;
    for (const [dbName, override] of roOverrideEntries) {
      const effective = override.maxDbConnections ?? roBaseMaxDb;
      if (effective > roMaxDb) roMaxDb = effective;
      if (effective < roMinDb) roMinDb = effective;
      const pooledConnections = effective * readPoolerInstances;
      roDatabaseLimits[dbName] = {
        maxDbConnections: effective,
        connectionsPerDatabase: pooledConnections,
      };
    }
    let roDefaultPoolSize: number;
    if (readPoolerInput.defaultPoolSize !== undefined) {
      const roCap = roOverrideEntries.length === input.databases ? roMaxDb : roBaseMaxDb;
      if (readPoolerInput.defaultPoolSize > roCap) {
        throw new Error(`Postgres readPooler defaultPoolSize ${readPoolerInput.defaultPoolSize} cannot exceed maxDbConnections ${roCap}.`);
      }
      roDefaultPoolSize = readPoolerInput.defaultPoolSize;
    } else {
      const roCap = Number.isFinite(roMinDb) ? roMinDb : roMaxDb;
      roDefaultPoolSize = Math.min(roCap, poolSizeCeiling);
    }
    readPoolerSizing = {
      type: readPoolerInput.type ?? 'ro',
      instances: readPoolerInstances,
      maxClientConnections: applicationPostgresPoolerMaxClientConnections,
      defaultPoolSize: roDefaultPoolSize,
      maxDbConnections: roMaxDb,
      connectionsPerDatabase: (roOverrideEntries.length === input.databases ? roMaxDb : roBaseMaxDb) * readPoolerInstances,
      ...(roOverrideEntries.length > 0 ? { databaseLimits: roDatabaseLimits } : {}),
      ...(readPoolerInput.serverIdleTimeout !== undefined ? { serverIdleTimeout: readPoolerInput.serverIdleTimeout } : {}),
      ...(readPoolerInput.reservePoolSize !== undefined ? { reservePoolSize: readPoolerInput.reservePoolSize } : {}),
      ...(readPoolerInput.reservePoolTimeout !== undefined ? { reservePoolTimeout: readPoolerInput.reservePoolTimeout } : {}),
    };
  }

  const databaseLimits: Record<string, ApplicationPostgresPoolerDatabaseLimit> = {};
  for (const dbName of trackedDatabaseNames) {
    const rwEffectiveMaxDb = rwOverridesByDb.get(dbName)?.maxDbConnections ?? baseMaxDbConnections;
    const rwPooledConnections = rwEffectiveMaxDb * instances;
    const roPooledConnections = readPoolerInput
      ? (roOverridesByDb.get(dbName)?.maxDbConnections ?? readPoolerInput.maxDbConnections ?? 0) * readPoolerInstances
      : 0;
    const directReadForDb = directReadByDb.get(dbName) ?? 0;
    databaseLimits[dbName] = {
      maxDbConnections: rwEffectiveMaxDb,
      connectionsPerDatabase: rwPooledConnections,
      databaseConnectionLimit: rwPooledConnections + roPooledConnections + directReadForDb + directConnectionsPerDatabase,
    };
  }

  const maxDbConnections = unoverriddenMaxDbCount > 0
    ? Math.max(baseMaxDbConnections, maxOverriddenDbConnections)
    : maxOverriddenDbConnections;
  const connectionsPerDatabase = (unoverriddenMaxDbCount > 0 ? baseMaxDbConnections : maxDbConnections) * instances;

  let defaultPoolSize: number;
  if (input.defaultPoolSize !== undefined) {
    const defaultCap = unoverriddenMaxDbCount > 0 ? baseMaxDbConnections : maxDbConnections;
    if (input.defaultPoolSize > defaultCap) {
      throw new Error(`Postgres pooler defaultPoolSize ${input.defaultPoolSize} cannot exceed maxDbConnections ${defaultCap}.`);
    }
    defaultPoolSize = input.defaultPoolSize;
  } else {
    const defaultCap = unoverriddenMaxDbCount > 0
      ? baseMaxDbConnections
      : (Number.isFinite(minOverriddenDbConnections) ? minOverriddenDbConnections : maxDbConnections);
    defaultPoolSize = Math.min(defaultCap, poolSizeCeiling);
  }

  if (input.serverIdleTimeout !== undefined && (!Number.isInteger(input.serverIdleTimeout) || input.serverIdleTimeout < 0)) {
    throw new Error('Postgres pooler serverIdleTimeout must be a non-negative integer.');
  }
  if (input.reservePoolSize !== undefined && (!Number.isInteger(input.reservePoolSize) || input.reservePoolSize < 0)) {
    throw new Error('Postgres pooler reservePoolSize must be a non-negative integer.');
  }
  if (input.reservePoolTimeout !== undefined && (!Number.isInteger(input.reservePoolTimeout) || input.reservePoolTimeout < 1)) {
    throw new Error('Postgres pooler reservePoolTimeout must be a positive integer.');
  }

  return {
    instances,
    maxClientConnections: applicationPostgresPoolerMaxClientConnections,
    defaultPoolSize,
    maxDbConnections,
    connectionsPerDatabase,
    ...(trackedDatabaseNames.size > 0 ? { databaseLimits } : {}),
    ...(readPoolerSizing ? { readPooler: readPoolerSizing } : {}),
    ...(input.serverIdleTimeout !== undefined ? { serverIdleTimeout: input.serverIdleTimeout } : {}),
    ...(input.reservePoolSize !== undefined ? { reservePoolSize: input.reservePoolSize } : {}),
    ...(input.reservePoolTimeout !== undefined ? { reservePoolTimeout: input.reservePoolTimeout } : {}),
  };
}
