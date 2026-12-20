// Neutral fixture: a feed declared in its own module and imported by the routes that call it.
import { feed } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
export const Entries = feed('neutral.helper-entries.v1', {
  item: type({ id: 'string' }),
  key: entry => entry.id,
  poll: { fetch: async () => ({ items: [] }) },
  resync: { page: async () => ({ items: [], done: true }) },
  async handle() {},
});
