import { app, Database } from '@archimancy/archimancy';
import { agenticProfilesWith } from '@archimancy/start-agentic';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';

const rows = pgTable('legacy_rows', { id: text('id').primaryKey(), payload: text('payload').notNull() });
export const application = app('pre-native-baseline', {
  spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
  status: type({ ready: 'boolean' }),
});
const providers = application.include(agenticProfilesWith({ schema: { rows },
  migrations: { path: './migrations', afterFramework: { path: './after-framework/0003_private.sql' } },
  starterDatabase: () => Database.postgres.local(),
}));
application.model(rows, { name: 'LegacyRow', database: providers.database });
export const composition = application.composition;
