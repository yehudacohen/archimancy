// A runtime for any Kubernetes cluster you already run: CloudNativePG for the databases, NATS JetStream for
// events and Deployments for the application. It plugs into defineEnvironments like the maintained runtimes.
import {
  ApplicationHost,
  type ApplicationAssemblyProfileBuilder,
  type ApplicationProfileFragment,
  Database,
  EventLog,
  KubernetesCluster,
  profileFragment,
  TransactionalDatabase,
} from '@archimancy/archimancy';
import {
  combineProfileFragments,
  formatRuntimeEnvironmentExplanation,
  type ResolvedRuntimeEnvironmentBinding,
  type RuntimeEnvironmentExplanation,
  type RuntimeEnvironmentRecipe,
  shallowMergeSection,
} from '@archimancy/runtimes';

export interface ClusterRuntimeOptions {
  readonly postgres?: { readonly instances?: number; readonly storageSize?: string };
  readonly replicas?: number;
  readonly fragments?: readonly ApplicationProfileFragment[];
  readonly providers?: (profile: ApplicationAssemblyProfileBuilder) => void;
}

const postgresDefaults = { instances: 2, storageSize: '20Gi' };

export function defineClusterRuntime(options: ClusterRuntimeOptions = {}): RuntimeEnvironmentRecipe {
  return {
    kind: 'cluster' as RuntimeEnvironmentRecipe['kind'],
    bind(environmentName, shared, registerProfile): ResolvedRuntimeEnvironmentBinding {
      const namespace = `${shared.application}-${environmentName}`;
      const postgres = shallowMergeSection(postgresDefaults, options.postgres);

      // 1. One fragment that selects a provider for each capability this runtime covers.
      const core = profileFragment(`runtime.cluster.${shared.application}.${environmentName}`, (profile) => {
        const cluster = KubernetesCluster.current({ namespace });
        for (const [index, id] of shared.databases.entries()) {
          const database = Database.postgres({
            name: id,
            clusterName: `${shared.application}-${id}`,
            namespace,
            ownership: 'direct-provisioned',
            lifecycle: { deletionPolicy: 'retain' },
            instances: postgres.resolved.instances,
            storage: { size: postgres.resolved.storageSize },
          });
          if (index === 0) profile.provide(TransactionalDatabase, database);
          profile.provide(TransactionalDatabase.named(id), database);
        }
        profile.provide(EventLog, EventLog.jetStream({ name: `${shared.application}-events`, namespace, replicas: 3 }));
        profile.provide(ApplicationHost, ApplicationHost.kubernetes({
          cluster,
          namespace,
          name: `${shared.application}-app`,
          replicas: options.replicas ?? 2,
        }));
        options.providers?.(profile);
      });

      // 2. Register the profile under the environment's name, with the caller's extra fragments after yours.
      const fragments = [core, ...(options.fragments ?? [])];
      const registered = registerProfile(environmentName, fragments);

      // 3. Say what you selected, so `environments.explain(name)` works for your runtime too.
      const explain = (): RuntimeEnvironmentExplanation => {
        const base: Omit<RuntimeEnvironmentExplanation, 'formatText'> = {
          apiVersion: 'archimancy.runtimeExplain/v1alpha1',
          application: shared.application,
          environment: environmentName,
          target: 'cluster' as RuntimeEnvironmentExplanation['target'],
          releaseTrain: 'cluster-2026.12',
          pins: {},
          databases: shared.databases,
          secrets: shared.secrets.map(({ id, keys, kind }) => ({ id, keys, kind })),
          providers: [
            { token: 'TransactionalDatabase', kind: 'postgres (cnpg)', detail: `namespace=${namespace}, instances=${postgres.resolved.instances}` },
            { token: 'EventLog', kind: 'nats-jetstream', detail: `name=${shared.application}-events, replicas=3` },
            { token: 'ApplicationHost', kind: 'kubernetes', detail: `name=${shared.application}-app, namespace=${namespace}` },
          ],
          defaults: { postgres: postgresDefaults },
          overrides: { postgres: postgres.overriddenKeys },
          fragments: fragments.map((fragment) => fragment.id),
          branching: { backend: 'cnpg-snapshot' },
        };
        return { ...base, formatText: () => formatRuntimeEnvironmentExplanation(base) };
      };

      return {
        name: environmentName,
        target: 'cluster' as ResolvedRuntimeEnvironmentBinding['target'],
        fragments,
        fragment: combineProfileFragments(`runtime.cluster.${shared.application}.${environmentName}.bundle`, fragments),
        profile: registered,
        // 4. Database branching: refuse plainly when your runtime cannot copy a database.
        database: {
          backend: 'cnpg-snapshot',
          branch() {
            throw new Error(`Database branching is not supported by the cluster runtime (${environmentName}).`);
          },
        },
        explain,
      };
    },
  };
}
