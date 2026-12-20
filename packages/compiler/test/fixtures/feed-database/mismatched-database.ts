// A feed on the default database whose handler writes a model in another database: one transaction cannot span both.
import { feed } from '@archimancy/archimancy';
import { Archived, application, source } from './shared.js';

export const Archive = feed('example.mismatched-database.v1', {
  ...source,
  async handle(event) {
    await Archived.edit(event.entryId, async (entry) => { await entry.update({ value: event.value }); });
  },
});
export const composition = application.composition;
