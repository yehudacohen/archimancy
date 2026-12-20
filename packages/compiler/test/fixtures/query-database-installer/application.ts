import { application } from './app';
import { Dashboard, ReadItems, Status } from './model';
import { ExternalItems, SnapshotItems } from './records';

application.gateway('web', {
  queries: [ReadItems, Dashboard, Status, ExternalItems, SnapshotItems],
  deployment: {
    namespace: 'neutral-query-capture-system',
    cursorSecret: { name: 'neutral-query', key: 'cursor' },
  },
});

export const ReadItemsApi = application.http('record-product')
  .postQuery('read-items', '/v1/items/read', ReadItems);
export { Dashboard, ReadItems, Status } from './model';
export const composition = application.composition;
