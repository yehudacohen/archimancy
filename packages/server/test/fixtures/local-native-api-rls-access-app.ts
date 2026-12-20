import { app, Database, postgres, trustedContext, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from 'arktype';
export const application = app('native-required-access-api');
const image = `registry.example/postgres@sha256:${'a'.repeat(64)}`;
const Workspace = trustedContext('workspace', { schema: type('string') });
const primary = Database.postgres.local({ context: 'selected-daemon', image,
  physical: { port: 24421, containerName: 'access-primary', volumeName: 'access-primary-data' } });
const rights = Database.postgres.local({ context: 'selected-daemon', image,
  physical: { port: 24422, containerName: 'access-rights', volumeName: 'access-rights-data' },
  access: postgres.rls({ context: Workspace, column: 'tenantId', default: 'required' }) });
const Primary = TransactionalDatabase.named('primary'), Rights = TransactionalDatabase.named('rights');
const primaryBinding = application.provide(Primary, primary);
application.model('Record', { spec: type({ id: 'string' }), database: primaryBinding });
application.profile('local', profile => { profile.provide(Primary, primary); profile.provide(Rights, rights); });
export const composition = application.composition;
