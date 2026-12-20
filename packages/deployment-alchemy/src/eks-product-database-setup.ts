import { type ApplicationTypeKroPlatformComposition, eksProductDatabaseSetupComposition } from '@archimancy/deployment-typekro';
import {
  applicationPostgresWorkloadGrantScript,
  applicationPostgresWorkloadRolePsqlScript,
  type PostgresWorkloadRoleAccess,
} from '@archimancy/operations/postgres-privileged-setup';
import { type } from 'arktype';

const Table = type({ schema: 'string', table: 'string', access: "'read' | 'append' | 'write'", 'columns?': 'string[]' });
const PlanSpec = type({
  namespace: 'string',
  phase: "'roles' | 'grants'",
  application: 'string > 0',
  ownerRole: 'string > 0',
  image: 'string',
  'migrationRevision?': /^sha256:[a-f0-9]{64}$/u,
  databases: type({
    id: 'string',
    host: 'string',
    port: 'number.integer > 0',
    database: 'string',
    provisionerSecret: 'string',
    roles: type({ role: 'string', tables: Table.array(), functions: 'string[]', secret: 'string', 'connectionLimit?': 'number.integer >= 1' }).array().atLeastLength(1),
  }).array().atLeastLength(1),
});

/**
 * The product database setup Jobs with the framework's own scripts: the role sync (`roles`, passwords read inside
 * psql from each workload role's Secret) or the grants (`grants`), rendered by `@archimancy/operations` from the
 * same workload access the Local lowering grants, so a cluster and Local give each workload the same privileges.
 */
export const applicationEksProductDatabaseSetupComposition: ApplicationTypeKroPlatformComposition = {
  render(input) {
    const spec = PlanSpec(input.spec);
    if (spec instanceof type.errors) throw new Error(`Product composition ${input.resourceId} spec is invalid: ${spec.summary}`);
    const databases = spec.databases.map(({ roles, ...database }) => {
      const access: readonly PostgresWorkloadRoleAccess[] = roles.map(({ role, tables, functions, connectionLimit }) => ({ role, tables, functions,
        ...(connectionLimit === undefined ? {} : { connectionLimit }) }));
      const passwords = roles.map(({ secret }, index) => ({ environment: `ARCHIMANCY_WORKLOAD_PASSWORD_${index}`, secret }));
      const script = spec.phase === 'roles'
        ? applicationPostgresWorkloadRolePsqlScript({ application: spec.application, ownerRole: spec.ownerRole,
          roles: access.map((role, index) => ({ ...role, passwordEnvironment: `ARCHIMANCY_WORKLOAD_PASSWORD_${index}` })) })
        : applicationPostgresWorkloadGrantScript({ application: spec.application, ownerRole: spec.ownerRole, roles: access }).script;
      return { ...database, script, passwords: spec.phase === 'roles' ? passwords : [] };
    });
    return eksProductDatabaseSetupComposition.render({ ...input, spec: {
      namespace: spec.namespace, phase: spec.phase, image: spec.image, databases,
      ...(spec.migrationRevision ? { migrationRevision: spec.migrationRevision } : {}),
    } });
  },
};
