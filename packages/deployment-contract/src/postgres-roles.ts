// PostgreSQL role names of one application environment (docs/per-workload-postgres-roles.md). Roles are
// server-wide, so every name carries the application and its environment (on Local, the profile). The Local
// lowering and the shared-cluster lowering name roles here, so both name the same workload the same way.
import { sha256Hex } from './serialization.js';

export interface ApplicationPostgresRoleNames {
  /** NOLOGIN role that owns privileged framework objects. */
  readonly ownerRole: string;
  /** The role migrations, framework setup and deferred workloads connect as. */
  readonly runtimeRole: string;
}

/** The owner and runtime role names of one application environment. */
export function applicationPostgresRoleNames(application: string, environment: string): ApplicationPostgresRoleNames {
  if (!application || application.length > 512 || !environment || environment.length > 512) throw new Error('POSTGRES_PRIVILEGED_SETUP_ROLES_INVALID');
  const digest = sha256Hex(JSON.stringify(['archimancy.postgres-roles/v1', application, environment])).slice(0, 20);
  return Object.freeze({ ownerRole: `archimancy_o_${digest}`, runtimeRole: `archimancy_r_${digest}` });
}

/**
 * A stable, short login role name for one workload's connection to one database in one environment. `workload`
 * is the connection's role workload (`applicationLocalConnectionRoleWorkload`) and `database` its selected
 * database implementation.
 */
export function applicationPostgresWorkloadRoleName(application: string, environment: string, workload: string, database: string): string {
  if (!application || !environment) throw new Error('POSTGRES_WORKLOAD_ROLE_INVALID');
  return `archimancy_w_${sha256Hex(JSON.stringify(['archimancy.workload-role/v2', application, environment, workload, database])).slice(0, 24)}`;
}

/**
 * The login role that sets up one application environment's workload roles on a shared server: it may create roles
 * (on PostgreSQL 16 and later, only its own) and is a member of the owner and runtime roles, never a superuser.
 * Local runs that setup as the database administrator and has no such role.
 */
export function applicationPostgresProvisionerRoleName(application: string, environment: string): string {
  return applicationPostgresRoleNames(application, environment).ownerRole.replace(/^archimancy_o_/u, 'archimancy_p_');
}

/** True for a role name the framework issues (owner, runtime, provisioner, workload or the Local runtime role); never a secret. */
export function isApplicationPostgresRoleName(name: string): boolean {
  return /^archimancy_(?:runtime|[oprw]_[0-9a-f]{20,24})$/u.test(name);
}
