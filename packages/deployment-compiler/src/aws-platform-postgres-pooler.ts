/** Connections PostgreSQL keeps for superusers (`superuser_reserved_connections`). */
const superuserReserve = 3;
/** The provisioner role's connection limit per product environment, and a shared installation's login role limit. */
const provisionerConnections = 4;
export const applicationPostgresInstallationConnectionLimit = 16;
const installationConnections = applicationPostgresInstallationConnectionLimit;
/** Direct connections one product database may hold at once: its migrations and the runtime role. */
const directConnectionsPerDatabase = 5;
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

export interface ApplicationPostgresPoolerSizing {
  readonly instances: number;
  readonly maxClientConnections: number;
  readonly defaultPoolSize: number;
  /** Server connections one pooler instance may hold to one database. */
  readonly maxDbConnections: number;
  /** Server connections the pooler as a whole may hold to one database; no role can hold more through it. */
  readonly connectionsPerDatabase: number;
}

/**
 * Sizes the platform pooler for the whole server, not per caller. Whatever the server's `max_connections` is, minus
 * what direct connections can hold (superusers, every environment's provisioner, every shared installation, and each
 * database's migrations and runtime role), is divided over the pooler instances and the pooled databases. For small
 * (`< 4Gi`) Postgres containers without explicit pooler overrides, caps `defaultPoolSize` to 12 and `maxDbConnections`
 * to 44 per pooler instance (within the server's `max_connections` budget) so bursty workers avoid client queueing and
 * distinct workload roles avoid eviction thrash while idle backend relcache/syscache RSS stays safely inside the
 * container's memory limit.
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
}): ApplicationPostgresPoolerSizing {
  const instances = input.instances ?? applicationPostgresPoolerDefaultInstances;
  if (!Number.isInteger(instances) || instances < 1) throw new Error('Postgres pooler instances must be a positive integer.');
  if (input.databases < 1) throw new Error('A Postgres pooler serves at least one product database.');
  const direct = superuserReserve + provisionerConnections * input.environments + installationConnections * input.installations
    + directConnectionsPerDatabase * input.databases;
  const budget = input.maxConnections - direct;
  const budgetMaxDbConnections = Math.floor(budget / (instances * input.databases));
  if (budgetMaxDbConnections < 1) {
    throw new Error(`Postgres maxConnections ${input.maxConnections} leaves ${Math.max(budget, 0)} for pooled traffic after ${direct} direct connections, too few for ${input.databases} database(s) across ${instances} pooler instance(s).`);
  }
  const limitMiB = parseMemoryLimitMiB(input.memoryLimit);
  const isSmallInstance = limitMiB !== undefined && limitMiB < smallInstanceMemoryThresholdMiB;

  let maxDbConnections: number;
  if (input.maxDbConnections !== undefined) {
    if (!Number.isInteger(input.maxDbConnections) || input.maxDbConnections < 1) {
      throw new Error('Postgres pooler maxDbConnections must be a positive integer.');
    }
    if (input.maxDbConnections > budgetMaxDbConnections) {
      throw new Error(`Postgres pooler maxDbConnections ${input.maxDbConnections} exceeds available server budget ${budgetMaxDbConnections} per database across ${instances} pooler instance(s).`);
    }
    maxDbConnections = input.maxDbConnections;
  } else {
    maxDbConnections = isSmallInstance
      ? Math.min(budgetMaxDbConnections, smallInstanceMaxDbConnectionsCeiling)
      : budgetMaxDbConnections;
  }

  let defaultPoolSize: number;
  if (input.defaultPoolSize !== undefined) {
    if (!Number.isInteger(input.defaultPoolSize) || input.defaultPoolSize < 1) {
      throw new Error('Postgres pooler defaultPoolSize must be a positive integer.');
    }
    if (input.defaultPoolSize > maxDbConnections) {
      throw new Error(`Postgres pooler defaultPoolSize ${input.defaultPoolSize} cannot exceed maxDbConnections ${maxDbConnections}.`);
    }
    defaultPoolSize = input.defaultPoolSize;
  } else {
    const poolSizeCeiling = isSmallInstance ? smallInstanceDefaultPoolSizeCeiling : defaultPoolSizeCeiling;
    defaultPoolSize = Math.min(maxDbConnections, poolSizeCeiling);
  }

  return {
    instances,
    maxClientConnections: applicationPostgresPoolerMaxClientConnections,
    defaultPoolSize,
    maxDbConnections,
    connectionsPerDatabase: maxDbConnections * instances,
  };
}
