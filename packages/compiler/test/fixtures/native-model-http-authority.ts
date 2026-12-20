import { app } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('native-http-authority');
const entries = pgTable('entries', {
  id: text('id').primaryKey(),
  revision: text('revision').notNull(),
});
const database = application.database.postgres('entries', { schema: { entries } });
const Entry = application.model(entries, { name: 'Entry', database });
application.http('entries').post('create', '/entries', { internal: true,
  input: type({ id: 'string', revision: 'string' }),
  output: Entry.schema.select,
  authorize: (_request, context) => context.principal.roles?.includes('writer') === true,
}, async ({ input }) => (await Entry.create(input)).value);

export const httpAuthority = application.composition;
