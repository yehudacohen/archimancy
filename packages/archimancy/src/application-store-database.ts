// The `database` option of a framework store (a feed's cursor tables, a Saga's records): which TransactionalDatabase
// holds the store, named the way `application.model` names its own.

import type { ApplicationDatabaseBinding } from './application-builder.js';
import {
  type ApplicationProviderBinding, type ApplicationProviderQualification, type ApplicationTransactionalDatabaseProvider,
  applicationProviderQualificationFor, applicationTransactionalDatabaseImplementation,
} from './application-providers.js';

/** An application.database binding or a TransactionalDatabase provider. */
export type ApplicationStoreDatabaseOption =
  | ApplicationDatabaseBinding
  | ApplicationTransactionalDatabaseProvider
  | ApplicationProviderBinding<ApplicationTransactionalDatabaseProvider>;

/** The qualification a store's database option names; none means the application's default database. */
export function applicationStoreDatabaseQualification(
  owner: string,
  database: ApplicationStoreDatabaseOption | undefined,
): ApplicationProviderQualification | undefined {
  if (database === undefined) return undefined;
  if ('kind' in database && database.kind === 'applicationDatabase' && 'schema' in database) return database.qualification;
  if (!applicationTransactionalDatabaseImplementation(database)) {
    throw new Error(`${owner} database must be an application.database binding or a TransactionalDatabase provider.`);
  }
  return applicationProviderQualificationFor(database);
}
