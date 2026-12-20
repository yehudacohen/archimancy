// Neutral fixture: the handle's record spreads two model groups imported from another module.
import { feed } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { application } from './base.js';
import { entries, tallies } from './groups.js';
import { apply } from './store.js';

const models = { ...entries, ...tallies };

export const Records = feed('neutral.model-spread-imported.v1', {
  item: type({ id: 'string', value: 'number' }),
  key: item => item.id,
  poll: { fetch: async () => ({ items: [] }) },
  resync: { page: async () => ({ items: [], done: true }) },
  handle: item => apply(models, item),
});
export const composition = application.composition;
