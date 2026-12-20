// Neutral fixture: the feed handle hands a model itself (not a record) to a helper in another module, which may write it.
import { feed } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { application, Entry } from './base.js';
import { upsert } from './store.js';

export const Bare = feed('neutral.model-bare.v1', {
  item: type({ id: 'string', value: 'number' }),
  key: item => item.id,
  poll: { fetch: async () => ({ items: [] }) },
  resync: { page: async () => ({ items: [], done: true }) },
  handle: item => upsert(Entry, { id: item.id, value: item.value }),
});
export const composition = application.composition;
