// An example of the bindings document a shared EKS platform publishes for one product environment.
// `archimancy deploy` writes the real one; this copy lets you see what the AWS EKS runtime selects from it.
import type { ApplicationEksProductBindings } from '@archimancy/deployment-contract';

export const stagingBindings: ApplicationEksProductBindings = {
  apiVersion: 'archimancy.eksProductBindings/v1alpha1',
  application: 'support-inbox',
  environment: 'staging',
  namespace: 'support-inbox-staging',
  hostname: 'support-inbox.staging.example.com',
  gateway: { name: 'internal', namespace: 'platform-gateway', listener: 'https' },
  databases: [{
    id: 'support',
    cluster: 'platform-postgres',
    host: 'platform-postgres-rw.platform-postgres.svc.cluster.local',
    port: 5432,
    database: 'support_inbox_staging_support',
    connectionSecret: { name: 'support-inbox-db-support', key: 'uri' },
    workloads: [],
  }],
  secrets: [{ id: 'webhook-signing', name: 'support-inbox-webhook-signing', keys: ['key'] }],
  actorRuntime: {
    kind: 'rivet',
    endpoint: 'http://rivet-engine.platform-rivet.svc.cluster.local:6420',
    namespace: 'support-inbox-staging',
    pool: 'actors',
    tokenSecret: { name: 'support-inbox-rivet-token', key: 'token' },
  },
  eventLog: {
    kind: 'rivet',
    endpoint: 'http://rivet-engine.platform-rivet.svc.cluster.local:6420',
    namespace: 'support-inbox-staging',
    stream: 'support-inbox-staging',
    pool: 'events',
    tokenSecret: { name: 'support-inbox-rivet-token', key: 'token' },
  },
  workflows: {
    kind: 'rivet',
    endpoint: 'http://rivet-engine.platform-rivet.svc.cluster.local:6420',
    namespace: 'support-inbox-staging',
    pool: 'workflows',
    tokenSecret: { name: 'support-inbox-rivet-token', key: 'token' },
  },
  placement: {
    stateless: { topologySpreadConstraints: [] },
    stateful: { tolerations: [], nodeSelector: {} },
  },
};
