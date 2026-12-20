// Neutral public-authoring fixture: two feeds declared by one factory with their options written at the feed(...)
// call. The source adapters and handler close over the factory's parameter and call imported functions.
import { feed } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { application } from './feed-factory-source-application.js';
import { readPartitionPage, readPartitionSnapshot } from './feed-factory-source-operations.js';


function partitionFeed(partition: 'north' | 'south') {
  return feed(`neutral.inline.${partition}.v1`, {
    item: type({ id: 'string', value: 'string' }),
    key: entry => entry.id,
    poll: { fetch: request => readPartitionPage(partition, { cursor: request.cursor }) },
    resync: { page: request => readPartitionSnapshot(partition, { cursor: request.cursor }) },
    async handle() {},
  });
}

export const North = partitionFeed('north');
export const South = partitionFeed('south');
export const composition = application.composition;
