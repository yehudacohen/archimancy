import {
  app,
  config,
  Database,
  EventLog,
  profileFragment,
  Scheduler,
  secret,
  TransactionalDatabase,
} from '@archimancy/archimancy';

export const application = app('support-inbox', { namespace: 'support-inbox' });

// The capability: a transactional database named `support`.
export const SupportDatabase = TransactionalDatabase.named('support');

// A fragment: a named, reusable group of bindings. A profile includes it explicitly.
const localScheduling = profileFragment('support-inbox.local-scheduling', profile => {
  profile.provide(Scheduler, Scheduler.local());
});

// Development: PostgreSQL in a local container.
application.profile('local', profile => {
  profile.provide(SupportDatabase, Database.postgres.local());
  profile.include(localScheduling);
});

// Create: Archimancy provisions a CloudNativePG cluster and a NATS JetStream stream in your Kubernetes cluster.
application.profile('cluster', profile => {
  profile.provide(SupportDatabase, Database.postgres({ instances: 3, storage: { size: '50Gi' } }));
  profile.provide(EventLog, EventLog.jetStream({ replicas: 3 }));
  profile.provide(Scheduler, Scheduler.cronJob());
});

// Connect: bind a PostgreSQL server someone else runs. Each value is a reference, resolved by the provider.
application.profile('connected', profile => {
  profile.provide(SupportDatabase, Database.externalPostgres({
    host: config.env('SUPPORT_DB_HOST'),
    port: config.env.integer('SUPPORT_DB_PORT', { default: 5432 }),
    database: config.env('SUPPORT_DB_NAME'),
    user: secret.env('SUPPORT_DB_USER'),
    password: secret.env('SUPPORT_DB_PASSWORD'),
    tls: { mode: 'verify-full', ca: secret.env('SUPPORT_DB_CA') },
  }));
  profile.provide(Scheduler, Scheduler.cronJob());
});

// The program injects the capability. It is resolved by whichever profile is selected.
export const supportDatabase = application.inject(SupportDatabase);
