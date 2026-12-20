// Neutral fixture: two lifecycle handlers of one model share a named processor group, so they run in one process.
// Each writes its own model, so each needs its own database role's grants.
import { app, Database, EventLog, TransactionalDatabase } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('neutral-stream-processor-group');
const native = Database.postgres.local({ context: 'inert-daemon' });
const provider = application.provide(TransactionalDatabase, native);
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, native);
  profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-group-events', namespace: 'default', storageSize: '1Gi' }));
});
const requests = pgTable('group_requests', { id: text('id').primaryKey(), note: text('note').notNull() });
const leftMarks = pgTable('group_left_marks', { id: text('id').primaryKey() });
const rightMarks = pgTable('group_right_marks', { id: text('id').primaryKey() });
const database = application.database.bind('group', { provider, schema: { requests, leftMarks, rightMarks } });
export const Request = application.model(requests, { name: 'GroupRequest', database });
const LeftMark = application.model(leftMarks, { name: 'GroupLeftMark', database });
const RightMark = application.model(rightMarks, { name: 'GroupRightMark', database });

Request.on.create({ processor: { group: 'neutral-pair', replicas: 1, concurrency: 1 } }, async function markLeft(created) {
  await LeftMark.insert({ id: created.value.id });
});
Request.on.create({ processor: { group: 'neutral-pair', replicas: 1, concurrency: 1 } }, async function markRight(created) {
  // A request whose note is a later time ends this handler's thread with an uncaught error, until that time.
  const until = Date.parse(created.value.note);
  if (Number.isFinite(until) && until > Date.now()) {
    setTimeout(() => { throw new Error('neutral-right-crash'); }, 0);
    await new Promise(resolve => setTimeout(resolve, 1_000));
  }
  await RightMark.insert({ id: created.value.id });
});

export const composition = application.composition;
