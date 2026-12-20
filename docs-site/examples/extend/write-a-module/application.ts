import { app, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { cannedRepliesModule } from './features/canned-replies/index.js';
import { tickets } from './schema.js';

export const application = app('support-inbox', { namespace: 'support-inbox' });

application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));
export const database = application.database.bind('support', { provider, schema: { tickets }, migrations: '../drizzle' });
export const Ticket = application.model(tickets, { name: 'Ticket', database });

// One include adds the module's table, model and route to this application's graph.
export const { CannedReply, addCannedReply } = application.include(cannedRepliesModule);

export const composition = application.composition;
