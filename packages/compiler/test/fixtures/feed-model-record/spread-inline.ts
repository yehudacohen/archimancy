// Neutral fixture: the handle spreads two module-level model groups into the record it passes.
import { feed } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { application, Entry, Tally } from './base.js';
import { apply } from './store.js';

const entries = { Entry };
const tallies = { counters: { Tally } };

export const Records = feed('neutral.model-spread-inline.v1', {
  item: type({ id: 'string', value: 'number' }),
  key: item => item.id,
  poll: { fetch: async () => ({ items: [] }) },
  resync: { page: async () => ({ items: [], done: true }) },
  handle: item => apply({ ...entries, ...tallies }, item),
});
export const composition = application.composition;
