// The Local PostgreSQL workload grants resource (docs/per-workload-postgres-roles.md).
//
// Declared once per owned Local PostgreSQL database, after its migrations, and
// before the workloads that use it. Its Local provider grants each workload's
// login role exactly its declared tables and revokes everything else, as the
// database administrator over `docker exec psql` with the statements on
// stdin, and then checks each role's own flags by logging in as it. Alchemy
// starts it on create, on every reopen and whenever the declared roles or the
// migrations it follows change; a rerun with nothing new changes nothing.
//
// Props carry only the container, a digest of the statements and the migration
// receipts it follows. Workloads that keep the shared runtime role because a
// store they use still creates its schema at startup are named at readiness.
//
// Before granting, one single-line statement per declared table checks that
// it exists. psql reports only a SQLSTATE and the failing statement's line, so
// that line names the missing table: usually a model no migration creates.
import { createHash } from 'node:crypto';
import { applicationPostgresBookkeepingOwnerRoleName, applicationPostgresWorkloadGrantScript, type PostgresWorkloadRole } from '@archimancy/operations/postgres-privileged-setup';
import type { Input } from 'alchemy/Input';
import * as LocalProvider from 'alchemy/Local/LocalProvider';
import { Resource } from 'alchemy/Resource';
import * as Effect from 'effect/Effect';
import { applicationPostgresMigrationFailure, inheritApplicationFirstFailureDiagnostic } from './application-failure-diagnostics.js';
import { assertApplicationLocalPostgresWorkloadRole } from './local-postgres-connection.js';
import { executeApplicationLocalPostgresPrivilegedSetupPsql } from './postgres-retained-migration-psql.js';

interface LocalPostgresWorkloadGrants extends Resource<'Archimancy.Local.PostgresWorkloadGrants', {
  readonly implementationId: string;
  readonly containerId: string;
  readonly configurationDigest: string;
  /** Receipts of the migrations these grants follow. */
  readonly migrations: readonly Input<string>[];
}, { readonly containerId: string }> {}

/** @internal Declared only by the Local application program. */
export const LocalPostgresWorkloadGrants = Resource<LocalPostgresWorkloadGrants>('Archimancy.Local.PostgresWorkloadGrants');

/** @internal The grants declared in the current program, by digest. */
export function createApplicationLocalPostgresWorkloadGrants(application: string) {
  const declared = new Map<string, { readonly implementationId: string; readonly script: string;
    readonly roles: readonly { readonly role: string; readonly allowedBookkeepingOwnerRole?: string }[];
    readonly deferred: readonly { readonly workload: string; readonly stores: readonly string[] }[];
    /** The declared table each table check's script line checks. */
    readonly tableCheckLines: ReadonlyMap<number, string> }>();
  return Object.freeze({
    declare(implementationId: string, containerId: Input<string>, ownerRole: string, roles: readonly PostgresWorkloadRole[],
      deferred: readonly { readonly workload: string; readonly stores: readonly string[] }[], migrations: readonly Input<string>[]) {
      const { script, tableCheckLines } = applicationPostgresWorkloadGrantScript({ application, ownerRole, roles });
      const bookkeepingOwnerRole = applicationPostgresBookkeepingOwnerRoleName(ownerRole);
      const configurationDigest = `sha256:${createHash('sha256').update(JSON.stringify([implementationId, script, deferred])).digest('hex')}`;
      declared.set(configurationDigest, {
        implementationId,
        script,
        roles: roles.map(role => ({
          role: role.role,
          ...(role.functions?.includes('archimancy_finalize_detached_bookkeeping_partition')
            ? { allowedBookkeepingOwnerRole: bookkeepingOwnerRole }
            : {}),
        })),
        deferred,
        tableCheckLines,
      });
      return { implementationId, containerId, configurationDigest, migrations };
    },
    get(implementationId: string, configurationDigest: string) {
      const entry = declared.get(configurationDigest);
      if (!entry || entry.implementationId !== implementationId) throw new Error('LOCAL_POSTGRES_WORKLOAD_GRANTS_AUTHORITY_INVALID');
      return entry;
    },
  });
}

/**
 * @internal Runs one database's grant script as administrator. A declared
 * table the database does not have is refused by name.
 */
export async function executeApplicationLocalPostgresWorkloadGrantScript(
  entry: { readonly script: string; readonly tableCheckLines: ReadonlyMap<number, string> }, context: string, containerId: string,
  execute: typeof executeApplicationLocalPostgresPrivilegedSetupPsql = executeApplicationLocalPostgresPrivilegedSetupPsql,
): Promise<void> {
  try {
    await execute(entry.script, context, containerId, 'apply-workload-grants');
  } catch (cause) {
    const failure = applicationPostgresMigrationFailure(cause);
    const table = failure?.sqlState === '42P01' && failure.statementLine !== undefined ? entry.tableCheckLines.get(failure.statementLine) : undefined;
    if (table === undefined) throw cause;
    // A workload declares a table its database does not have after migrations,
    // usually a model no migration creates.
    const refusal = Object.assign(new Error(`LOCAL_POSTGRES_WORKLOAD_GRANT_TABLE_MISSING:table=${table}`, { cause }), { code: 'LOCAL_POSTGRES_WORKLOAD_GRANT_TABLE_MISSING' });
    inheritApplicationFirstFailureDiagnostic(refusal, cause);
    throw refusal;
  }
}

/** @internal Grants in the exact retained container, then checks each role by logging in as it. */
export function applicationLocalPostgresWorkloadGrantsProvider(options: {
  readonly assertCurrent: () => Promise<void>;
  readonly grants: ReturnType<typeof createApplicationLocalPostgresWorkloadGrants>;
  readonly container: (implementationId: string) => { readonly context: string; readonly containerId: string } | undefined;
  /** The workload role's connection URL, held in memory by the Local environment. */
  readonly roleUrl: (implementationId: string, role: string) => string;
  readonly authorityLost?: AbortSignal;
  readonly execute?: typeof executeApplicationLocalPostgresPrivilegedSetupPsql;
}) {
  const execute = options.execute ?? executeApplicationLocalPostgresPrivilegedSetupPsql;
  return LocalProvider.make(LocalPostgresWorkloadGrants, import.meta.url, Effect.succeed({
    start: ({ news }: LocalProvider.StartContext<LocalPostgresWorkloadGrants, LocalProvider.DefaultLocalConfig<LocalPostgresWorkloadGrants>>) =>
      Effect.gen(function* () {
        yield* Effect.promise(options.assertCurrent);
        const entry = options.grants.get(news.implementationId, news.configurationDigest);
        const container = options.container(news.implementationId);
        if (!container || container.containerId !== news.containerId) throw new Error('LOCAL_POSTGRES_WORKLOAD_GRANTS_CONTAINER_CHANGED');
        yield* Effect.promise(() => executeApplicationLocalPostgresWorkloadGrantScript(entry, container.context, container.containerId, execute));
        for (const role of entry.roles) {
          yield* Effect.promise(options.assertCurrent);
          yield* Effect.promise(() => assertApplicationLocalPostgresWorkloadRole(
            options.roleUrl(news.implementationId, role.role),
            role.role,
            options.authorityLost,
            role.allowedBookkeepingOwnerRole
              ? { allowedBookkeepingOwnerRole: role.allowedBookkeepingOwnerRole }
              : undefined,
          ));
        }
        // Nothing stays over-privileged quietly: name every workload that keeps the runtime role.
        for (const { workload, stores } of entry.deferred) {
          console.info(`POSTGRES_WORKLOAD_ROLE_DEFERRED store=${stores.join(',')} workload=${workload.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?')}`);
        }
        yield* Effect.promise(options.assertCurrent);
        return { containerId: news.containerId };
      }),
  }));
}
