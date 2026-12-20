// The Local PostgreSQL privileged setup resource.
//
// Declared next to each owned Local PostgreSQL container in the application's
// Alchemy program, and before the migrations and workloads that use it. Its
// Local provider runs the framework's versioned privileged setup script (from
// @archimancy/operations) as the database administrator, through `docker exec
// psql` with the script on stdin. Alchemy starts it on create, on every reopen
// (a new lifetime has no running instance) and on an update whose script
// changed; the script itself records the applied version, so a rerun with
// nothing new changes nothing.
//
// Props carry only the container and a digest of the script. The script holds
// the runtime secret request keys and the workload role passwords, and stays
// in memory.
import { createHash } from 'node:crypto';
import { applicationPostgresPrivilegedSetupScript, type ApplicationRuntimeSecretRequestKeyRow, type PostgresPrivilegedSetupRoles, type PostgresWorkloadRole } from '@archimancy/operations/postgres-privileged-setup';
import type { Input } from 'alchemy/Input';
import * as LocalProvider from 'alchemy/Local/LocalProvider';
import { Resource } from 'alchemy/Resource';
import * as Effect from 'effect/Effect';
import { executeApplicationLocalPostgresPrivilegedSetupPsql } from './postgres-retained-migration-psql.js';

interface LocalPostgresPrivilegedSetup extends Resource<'Archimancy.Local.PostgresPrivilegedSetup', {
  readonly implementationId: string;
  readonly containerId: string;
  readonly configurationDigest: string;
}, { readonly containerId: string }> {}

/** @internal Declared only by the Local application program. */
export const LocalPostgresPrivilegedSetup = Resource<LocalPostgresPrivilegedSetup>('Archimancy.Local.PostgresPrivilegedSetup');

/** @internal The scripts declared in the current program, by digest. */
export function createApplicationLocalPostgresPrivilegedSetups(application: string) {
  const scripts = new Map<string, { readonly implementationId: string; readonly script: string }>();
  return Object.freeze({
    /** Renders one database's script and returns the props that name it. */
    declare(implementationId: string, containerId: Input<string>, roles: PostgresPrivilegedSetupRoles,
      keys: readonly ApplicationRuntimeSecretRequestKeyRow[], workloadRoles: readonly PostgresWorkloadRole[]) {
      const script = applicationPostgresPrivilegedSetupScript({ application, roles, runtimeSecretRequestKeys: keys, workloadRoles });
      const configurationDigest = `sha256:${createHash('sha256').update(implementationId).update('\0').update(script).digest('hex')}`;
      scripts.set(configurationDigest, { implementationId, script });
      return { implementationId, containerId, configurationDigest };
    },
    script(implementationId: string, configurationDigest: string): string {
      const declared = scripts.get(configurationDigest);
      if (!declared || declared.implementationId !== implementationId) throw new Error('LOCAL_POSTGRES_PRIVILEGED_SETUP_AUTHORITY_INVALID');
      return declared.script;
    },
  });
}

/** @internal Runs the declared script inside the exact retained container. */
export function applicationLocalPostgresPrivilegedSetupProvider(options: {
  readonly assertCurrent: () => Promise<void>;
  readonly setups: ReturnType<typeof createApplicationLocalPostgresPrivilegedSetups>;
  /** The Docker context and retained container id of an owned database. */
  readonly container: (implementationId: string) => { readonly context: string; readonly containerId: string } | undefined;
  readonly execute?: typeof executeApplicationLocalPostgresPrivilegedSetupPsql;
}) {
  const execute = options.execute ?? executeApplicationLocalPostgresPrivilegedSetupPsql;
  return LocalProvider.make(LocalPostgresPrivilegedSetup, import.meta.url, Effect.succeed({
    start: ({ news }: LocalProvider.StartContext<LocalPostgresPrivilegedSetup, LocalProvider.DefaultLocalConfig<LocalPostgresPrivilegedSetup>>) =>
      Effect.gen(function* () {
        yield* Effect.promise(options.assertCurrent);
        const script = options.setups.script(news.implementationId, news.configurationDigest);
        const container = options.container(news.implementationId);
        if (!container || container.containerId !== news.containerId) throw new Error('LOCAL_POSTGRES_PRIVILEGED_SETUP_CONTAINER_CHANGED');
        yield* Effect.promise(() => execute(script, container.context, container.containerId));
        yield* Effect.promise(options.assertCurrent);
        return { containerId: news.containerId };
      }),
  }));
}
