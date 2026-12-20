// Neutral fixture: the handle reaches models held in an array, which has no bindable path. Compilation refuses.
import { feed } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { application, Entry, Tally } from './base.js';
import { apply, type StoreModels } from './store.js';

// typecast: the fixture deliberately hands the helper an array in place of its record, which compilation refuses.
const models = [Entry, Tally] as unknown as StoreModels;

export const Records = feed('neutral.model-array.v1', {
  item: type({ id: 'string', value: 'number' }),
  key: item => item.id,
  poll: { fetch: async () => ({ items: [] }) },
  resync: { page: async () => ({ items: [], done: true }) },
  handle: item => apply(models, item),
});
export const composition = application.composition;
