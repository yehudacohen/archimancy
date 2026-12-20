/** The import that gives a generated module the process's shared PostgreSQL pool. */
export const generatedSharedPostgresImport = "import { leaseApplicationPostgresClient } from '@archimancy/runtime-postgres/sql';";

/**
 * Generated source leasing the process's shared PostgreSQL pool for a database URL expression. Every subsystem of a
 * workload leases the same pool, sized by the workload (`ARCHIMANCY_POSTGRES_POOL_MAX`). A client that Drizzle wraps
 * leases a relational view of the same pool, whose queries carry the codecs Drizzle requires.
 */
export function generatedSharedPostgresClient(urlExpression: string, codecs: 'native' | 'relational' = 'native'): string {
  return `leaseApplicationPostgresClient(${urlExpression}${codecs === 'relational' ? ", { codecs: 'relational' }" : ''})`;
}
