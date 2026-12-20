// Neutral fixture: the handle's record holds a model beside a plain value the generated worker would drop. Refused.
import { feed } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { application, Entry, Tally } from './base.js';
import { apply } from './store.js';

const models = { Entry, counters: { Tally }, pageSize: 1 };

export const Records = feed('neutral.model-mixed.v1', {
  item: type({ id: 'string', value: 'number' }),
  key: item => item.id,
  poll: { fetch: async () => ({ items: [] }) },
  resync: { page: async () => ({ items: [], done: true }) },
  handle: item => apply(models, item),
});
export const composition = application.composition;
