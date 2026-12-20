import { app, ContainerRegistry, config, Database, secret, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from 'arktype';

export const application = app('trusted-native-api');
const image = `registry.example/postgres@sha256:${'a'.repeat(64)}`;
const primary = Database.postgres.local({ context: config.env('C1791_CONTEXT'), image,
  physical: { port: 24331, containerName: 'trusted-primary', volumeName: 'trusted-primary-data' },
  administratorCredential: secret.env('C1791_ADMIN'), runtimeCredential: secret.env('C1791_RUNTIME') });
const audit = Database.postgres.local({ context: 'audit', image,
  physical: { port: 24332, containerName: 'trusted-audit', volumeName: 'trusted-audit-data' } });
const Primary = TransactionalDatabase.named('primary');
const primaryBinding = application.provide(Primary, primary);
application.model('Record', { spec: type({ id: 'string' }), database: primaryBinding });

application.profile('local', profile => {
  profile.provide(Primary, primary);
  profile.provide(TransactionalDatabase.named('primary-alias'), primary);
  profile.provide(TransactionalDatabase.named('audit'), audit);
  profile.provide(ContainerRegistry, ContainerRegistry.local());
});
application.profile('alternate', profile => {
  profile.provide(TransactionalDatabase.named('primary'), audit);
});
export const composition = application.composition;
