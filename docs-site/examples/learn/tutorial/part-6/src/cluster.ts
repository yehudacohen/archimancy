// The `cluster` profile: what each capability the program needs is on a Kubernetes cluster you run.
import {
  ContainerRegistry,
  Database,
  EventLog,
  IdentityProvider,
  KubernetesCluster,
  TransactionalDatabase,
  WorkflowEngine,
} from '@archimancy/archimancy';
import { application } from './app';
import { oryIdentity } from './ory-identity';

const namespace = 'my-app-system';

export const clusterProfile = application.profile('cluster', (profile) => {
  KubernetesCluster.current({ namespace });
  // PostgreSQL through CloudNativePG, with two instances.
  profile.provide(TransactionalDatabase.named('main'), Database.postgres({
    name: 'main',
    namespace,
    instances: 2,
    storage: { size: '10Gi' },
  }));
  // NATS JetStream carries commands and events between workloads.
  profile.provide(EventLog, EventLog.jetStream({ name: 'my-app-events', namespace }));
  // Hatchet runs the escalation workflow, with its own CloudNativePG database.
  profile.provide(WorkflowEngine, WorkflowEngine.hatchet({ name: 'my-app-workflows', namespace, database: { storageSize: '5Gi' } }));
  // The same Ory identity as `local-oauth`; on a cluster the deployment runs Kratos and Hydra.
  profile.provide(IdentityProvider, oryIdentity);
  // Where deploy pushes the images it builds, and the Secrets it reads to push and pull.
  profile.provide(ContainerRegistry, ContainerRegistry.oci({
    endpoint: ContainerRegistry.origin('https://registry.example.com'),
    repositoryPrefix: 'my-app',
    pushCredentials: { apiVersion: 'v1', kind: 'Secret', name: 'registry-push', namespace, dockerConfigJsonKey: '.dockerconfigjson' },
    pullSecret: { apiVersion: 'v1', kind: 'Secret', name: 'registry-pull', namespace },
  }));
});
