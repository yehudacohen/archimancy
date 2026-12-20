import { app, EventLog, IdentityProvider } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { admittedOwner, normalizeOwnedReference } from './native-before-commit-closure-support.js';

const serverOwnedFields: readonly string[] = ['ownerId'];

function assertReference(value: string): string {
  if ([...value].some((character) => /\p{Cc}/u.test(character))) {
    throw new Error('Record reference cannot contain control characters.');
  }
  return normalizeOwnedReference(value);
}

const application = app('native-before-commit-closure');
application.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter',
  application: 'native-before-commit-closure',
  subject: 'fixture-user',
  audience: ['native-before-commit-closure'],
  catalogRevision: 'fixture-v1',
  authorityRevision: 'fixture-v1',
}));
application.provide(EventLog, {
  kind: 'nats-jetstream',
  name: 'events',
  namespace: 'native-before-commit-closure',
});
const records = pgTable('records', {
  id: text('id').primaryKey(),
  relatedId: text('related_id').notNull(),
  ownerId: text('owner_id').notNull(),
  revision: text('revision').notNull(),
});
const related = pgTable('related', {
  id: text('id').primaryKey(),
  revision: text('revision').notNull(),
});
const database = application.database.postgres('records', {
  schema: { records, related },
});
const RecordModel = application.model(records, { name: 'Record', database });
const Related = application.model(related, { name: 'Related', database });

const installRecordPolicy = () => {
  const CurrentAuthority = RecordModel.view({
    input: type({ principalId: 'string' }),
    output: type({ allowed: 'boolean', principalId: 'string' }),
    database,
    authorize: ({ principal }) => principal.kind !== 'anonymous',
  }, async function currentAuthority(input) {
    return { allowed: true, principalId: input.principalId };
  });

  RecordModel.create.beforeCommit(
    { history: true, transaction: { models: [Related] } },
    async function admitRecord(record, input, context) {
      if (serverOwnedFields.some((field) => field in input)) {
        throw new Error('Record ownership is server-owned.');
      }
      const id = assertReference(record.value.id);
      const authority = await CurrentAuthority({
        principalId: context.principal?.id ?? 'anonymous',
      });
      const relatedRecord = await Related.get(record.value.relatedId);
      if (!relatedRecord) throw new Error('Related record is required.');
      record.patch({ spec: { ownerId: admittedOwner(authority), id } });
    },
  );
  return CurrentAuthority;
};

export const CurrentAuthority = installRecordPolicy();
export const nativeBeforeCommitClosureApplication = application.composition;
