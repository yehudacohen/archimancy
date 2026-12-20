import {
  ActorRuntime,
  AnalyticalDatabase,
  Analytics,
  Database,
  EventLog,
  IdentityProvider,
  IndexStore,
  Scheduler,
  TransactionalDatabase,
  WorkflowEngine,
  WorkflowGateway,
} from '@archimancy/archimancy';
import { defineEnvironments } from '@archimancy/runtimes';
import { defineAwsEksRuntime } from '@archimancy/runtimes/aws-eks';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application, namespace } from './app';
import { identitySchema } from './identity-schema';

export const MainDatabase = TransactionalDatabase.named('main');
export const EditorialAnalytics = AnalyticalDatabase.named('analytics');

/**
 * Standard v0.9 environment declaration: Local (PostgreSQL + Rivet in Docker)
 * alongside AWS EKS (shared platform bindings). Analytical projections run on
 * PostgreSQL locally (`Analytics.postgres`) and swap to ClickHouse in
 * production (`Analytics.clickHouse`) without changing any handler code.
 */
export const environments = defineEnvironments(application, {
  databases: ['main'],
  identity: { schema: identitySchema },
  local: defineLocalRuntime({
    providers(profile) {
      const localDb = Database.postgres.local();
      profile.provide(MainDatabase, localDb);
      profile.provide(Scheduler, Scheduler.local());
      profile.provide(IndexStore, IndexStore.valkey());
      const localAnalytics = Analytics.postgres({ database: localDb, schema: 'analytics' });
      profile.provide(EditorialAnalytics, localAnalytics);
      profile.provide(AnalyticalDatabase, localAnalytics);
    },
  }),
  production: defineAwsEksRuntime({
    environment: 'production',
    providers(profile) {
      profile.provide(IndexStore, IndexStore.valkey({
        provisioner: 'hyperspike',
        name: 'editorial-online-index',
        namespace,
        host: `editorial-online-index.${namespace}.svc.cluster.local`,
        port: 6379,
        provision: true,
        authentication: { mode: 'anonymous' },
      }));
      const productionAnalytics = Analytics.clickHouse({
        name: 'editorial-analytics',
        namespace,
      });
      profile.provide(EditorialAnalytics, productionAnalytics);
      profile.provide(AnalyticalDatabase, productionAnalytics);
    },
  }),
});

/**
 * Explicit low-level profile assembly: useful when you run your own Kubernetes
 * cluster and want to wire every provider directly without a runtime recipe.
 */
export const customKubernetesProfile = application.profile('custom-k8s', (profile) => {
  const k8sDb = Database.postgres({
    name: 'editorial-posts',
    clusterName: 'editorial-posts-db',
    namespace,
    database: 'editorial_posts',
    ownership: 'direct-provisioned',
    lifecycle: { deletionPolicy: 'retain' },
  });
  const rivetActors = ActorRuntime.rivet({
    endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
    namespace: 'editorial-posts-k8s',
    pool: 'actors',
    token: {
      secret: { apiVersion: 'v1', kind: 'Secret', name: 'editorial-rivet-token', namespace },
      key: 'token',
    },
  });
  profile.provide(MainDatabase, k8sDb);
  profile.provide(ActorRuntime, rivetActors);
  profile.provide(EventLog, EventLog.rivet({
    stream: 'editorial-posts',
    pool: 'events',
    actorRuntime: rivetActors,
  }));
  profile.provide(WorkflowEngine, WorkflowEngine.rivet({
    namespace: 'editorial-posts-k8s',
    pool: 'workflows',
    actorRuntime: rivetActors,
  }));
  profile.provide(WorkflowGateway, WorkflowGateway.kubernetes());
  profile.provide(Scheduler, Scheduler.rivet({
    namespace: 'editorial-posts-k8s',
    pool: 'schedules',
    actorRuntime: rivetActors,
  }));
  profile.provide(IndexStore, IndexStore.valkey({
    provisioner: 'hyperspike',
    name: 'editorial-online-index',
    namespace,
    host: `editorial-online-index.${namespace}.svc.cluster.local`,
    port: 6379,
    provision: true,
    authentication: { mode: 'anonymous' },
  }));
  const k8sAnalytics = Analytics.clickHouse({
    name: 'editorial-analytics',
    namespace,
  });
  profile.provide(EditorialAnalytics, k8sAnalytics);
  profile.provide(AnalyticalDatabase, k8sAnalytics);
  profile.provide(
    IdentityProvider,
    IdentityProvider.deterministic({
      mode: 'starter',
      application: 'editorial-posts',
      subject: 'editorial-local-editor',
      audience: ['editorial-posts'],
      catalogRevision: 'k8s-dev',
      authorityRevision: 'k8s-dev',
    }),
  );
});

/** Injected capability handles consumed by domain models and projections after profiles are declared. */
export const mainDatabaseProvider = application.inject(MainDatabase);
application.provide(AnalyticalDatabase, application.inject(EditorialAnalytics));
