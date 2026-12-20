// The support inbox on a Kubernetes cluster you already run, with one custom resource that the
// Archimancy operator reconciles: a team's inbox routing.
import {
  app,
  ApplicationHost,
  Database,
  EventLog,
  KubernetesCluster,
  TransactionalDatabase,
  type,
} from '@archimancy/archimancy';

export const application = app('support-inbox', { namespace: 'support-inbox' });

// A custom resource your cluster users create with kubectl or GitOps.
export const TeamInbox = application.crd('TeamInbox', {
  apiVersion: 'support.example.com/v1alpha1',
  spec: type({ team: 'string', escalateAfterMinutes: 'number.integer > 0' }),
  status: type({ phase: "'Pending' | 'Ready'" }),
});

// The profile: every capability bound to something that runs in the cluster.
export const clusterProfile = application.profile('cluster', (profile) => {
  const cluster = KubernetesCluster.current({ namespace: 'support-inbox' });
  const support = Database.postgres({
    name: 'support',
    namespace: 'support-inbox',
    ownership: 'direct-provisioned',
    lifecycle: { deletionPolicy: 'retain' },
    instances: 3,
    storage: { size: '20Gi' },
  });
  profile.provide(TransactionalDatabase, support);
  profile.provide(TransactionalDatabase.named('support'), support);
  profile.provide(EventLog, EventLog.jetStream({ name: 'support-inbox-events', namespace: 'support-inbox', replicas: 3 }));
  profile.provide(ApplicationHost, ApplicationHost.kubernetes({ cluster, namespace: 'support-inbox', name: 'support-inbox', replicas: 2 }));
});

// Runs in the operator host each time a TeamInbox changes, and again on resync.
TeamInbox.on.reconcile(async (inbox, context) => {
  await inbox.status.update({ phase: 'Ready' });
  await inbox.conditions.set({
    type: 'Ready',
    status: 'True',
    reason: 'Routed',
    message: `Routing tickets for ${inbox.value.team}.`,
  });
  return context.requeueAfter('10m');
});

export const composition = application.composition;
