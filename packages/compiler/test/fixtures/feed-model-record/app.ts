// Neutral fixture: the feed handle and resync.complete pass a module-level record of models (one nested) to helpers
// in another module, which call findPage, get, insert and edit on its entries. A route does the same.
import { feed } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { application, Entry, Tally } from './base.js';
import { apply, findAll } from './store.js';

const models = { Entry, counters: { Tally } };

export const Records = feed('neutral.model-record.v1', {
  item: type({ id: 'string', value: 'number' }),
  key: item => item.id,
  poll: { fetch: async () => ({ items: [] }) },
  resync: {
    page: async () => ({ items: [], done: true }),
    complete: async () => { await findAll(models.counters.Tally, {}); },
  },
  handle: item => apply(models, item),
});
const api = application.http('api');
export const Touch = api.post('touch', '/touch', { input: type({ id: 'string', value: 'number' }), output: type({ ok: 'boolean' }), authorize: () => true },
  async request => { await apply(models, request.input); return { ok: true }; });
export const composition = application.composition;
