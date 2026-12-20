// Neutral fixture: the handle's record is built by spreading two module-level model groups into one.
import { feed } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { application, Entry, Tally } from './base.js';
import { apply } from './store.js';

const entries = { Entry };
const tallies = { counters: { Tally } };
const models = { ...entries, ...tallies };

export const Records = feed('neutral.model-spread.v1', {
  item: type({ id: 'string', value: 'number' }),
  key: item => item.id,
  poll: { fetch: async () => ({ items: [] }) },
  resync: { page: async () => ({ items: [], done: true }) },
  handle: item => apply(models, item),
});
export const composition = application.composition;
