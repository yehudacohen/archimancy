import { app, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { applicationAnalyticsSchema } from '@archimancy/usage/analytics-schema';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));
export const database = application.database.bind('support', {
  provider,
  schema: { ...applicationAnalyticsSchema },
  migrations: '../drizzle',
});
