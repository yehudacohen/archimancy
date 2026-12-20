// A feed with no database option writes a model on the application's default database.
import { feed } from '@archimancy/archimancy';
import { application, Entry, source } from './shared.js';

export const Entries = feed('example.default-database.v1', {
  ...source,
  async handle(event) {
    await Entry.edit(event.entryId, async (entry) => { await entry.update({ value: event.value }); });
  },
});
export const composition = application.composition;
