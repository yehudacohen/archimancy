// Neutral fixture: the handle spreads two imported model groups into the record it passes.
import { feed } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { application } from './base.js';
import { entries, tallies } from './groups.js';
import { apply } from './store.js';

export const Records = feed('neutral.model-spread-imported-inline.v1', {
  item: type({ id: 'string', value: 'number' }),
  key: item => item.id,
  poll: { fetch: async () => ({ items: [] }) },
  resync: { page: async () => ({ items: [], done: true }) },
  handle: item => apply({ ...entries, ...tallies }, item),
});
export const composition = application.composition;
