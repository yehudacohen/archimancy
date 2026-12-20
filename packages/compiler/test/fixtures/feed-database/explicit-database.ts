// A feed that names its database writes a model on that (non-default) database.
import { feed } from '@archimancy/archimancy';
import { Archived, application, secondaryDatabase, source } from './shared.js';

export const Archive = feed('example.explicit-database.v1', {
  ...source,
  database: secondaryDatabase,
  async handle(event) {
    await Archived.edit(event.entryId, async (entry) => { await entry.update({ value: event.value }); });
  },
});
export const composition = application.composition;
