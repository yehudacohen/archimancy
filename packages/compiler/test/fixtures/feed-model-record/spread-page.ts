// Neutral fixture: page.complete and a block-bodied handle spread two imported, typed model groups into the record
// they pass to helpers.
import { feed } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { application } from './base.js';
import { entries, tallies } from './groups.js';
import { apply, findAll } from './store.js';

export const Records = feed('neutral.model-spread-page.v1', {
  item: type({ id: 'string', value: 'number' }),
  key: item => item.id,
  poll: { fetch: async () => ({ items: [] }) },
  resync: { page: async () => ({ items: [], done: true }) },
  page: {
    state: () => ({ seen: 0 }),
    complete: async ({ page }) => { await findAll({ ...entries, ...tallies }.counters.Tally, { count: page.state.seen }); },
  },
  handle: async (item) => {
    if (item.value > 0) {
      await apply({ ...entries, ...tallies }, item);
      return;
    }
  },
});
export const composition = application.composition;
