// Neutral fixture: a signed-out visitor's request is an append-only anonymous intake. Its create reads an operator
// setting that an anonymous query already serves and appends a row to a private journal; a private record model is
// read by no anonymous query. The intake runs in its own command processor group.
import { app, ApplicationHost, Database, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('neutral-anonymous-intake');
const native = Database.postgres.local({ context: 'inert-daemon' });
const provider = application.provide(TransactionalDatabase, native);
const identity = IdentityProvider.from(async () => undefined, {
  authenticateOptional: async request => request.headers.has('authorization') ? { state: 'rejected' } : { state: 'absent' },
});
application.provide(IdentityProvider, identity);
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, native);
  profile.provide(IdentityProvider, identity);
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'neutral-intake-host' }));
  profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-intake-events', namespace: 'default', storageSize: '1Gi' }));
});
const settings = pgTable('intake_settings', { id: text('id').primaryKey(), label: text('label').notNull() });
const requests = pgTable('intake_requests', { id: text('id').primaryKey(), settingId: text('setting_id').notNull() });
const journal = pgTable('intake_journal', { id: text('id').primaryKey(), settingId: text('setting_id').notNull() });
const records = pgTable('intake_private_records', { id: text('id').primaryKey(), owner: text('owner').notNull() });
const database = application.database.bind('intake', { provider, schema: { settings, requests, journal, records } });
export const Setting = application.model(settings, { name: 'IntakeSetting', database });
export const IntakeRequest = application.model(requests, { name: 'IntakeRequest', database });
export const IntakeJournal = application.model(journal, { name: 'IntakeJournal', database });
export const PrivateRecord = application.model(records, { name: 'PrivateRecord', database });

export const PublicSetting = application.query('intake.setting.v1', {
  input: type({ id: 'string' }), output: type({ label: 'string' }), database, reads: [Setting],
  authorize: () => true, run: async () => ({ label: 'neutral' }),
}).public({ anonymous: true });

IntakeRequest.create.beforeCommit({ processor: { group: 'anonymous-intake' }, transaction: { models: [Setting, IntakeJournal] } },
  async function recordIntake(record, input, context) {
    const setting = await context.models.IntakeSetting?.get({ id: input.settingId });
    if (!setting) throw new Error('neutral-setting-missing');
    await context.models.IntakeJournal?.create({ id: `journal-${record.value.id}`, spec: { id: `journal-${record.value.id}`, settingId: input.settingId } });
  });
IntakeRequest.create.public({ anonymous: true });
application.role('authenticated').can(PrivateRecord.create);
application.gateway('public', { visibility: 'public', queries: [PublicSetting], commands: [IntakeRequest.create, PrivateRecord.create],
  authorizeCommand: ({ principal }) => principal.kind !== 'anonymous', deployment: {
  namespace: 'default', cursorSecret: { name: 'intake-cursor', key: 'secret' },
} });
export const composition = application.composition;
