// Neutral public-authoring fixture: two feeds built by one factory. Each feed's source adapters are closures the
// factory creates over its parameter and passes through an options helper, so `feed(...)` receives them as
// property values rather than function literals. They call provider-private operations imported from a module.
import { type ApplicationFeedOptions, feed } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { application, type Entry } from './feed-factory-source-application.js';
import { readPartitionPage, readPartitionSnapshot } from './feed-factory-source-operations.js';


type Adapters = Pick<ApplicationFeedOptions<Entry>['poll'], 'fetch'> & Pick<ApplicationFeedOptions<Entry>['resync'], 'page'>;

/** The options helper: the adapters arrive as values. */
function partitionOptions(adapters: Adapters): ApplicationFeedOptions<Entry> {
  return {
    item: type({ id: 'string', value: 'string' }),
    key: entry => entry.id,
    poll: { fetch: adapters.fetch },
    resync: { page: adapters.page },
    async handle() {},
  };
}

function partitionFeed(partition: 'north' | 'south') {
  return feed(`neutral.partition.${partition}.v1`, partitionOptions({
    fetch: request => readPartitionPage(partition, { cursor: request.cursor }),
    page: request => readPartitionSnapshot(partition, { cursor: request.cursor }),
  }));
}

export const North = partitionFeed('north');
export const South = partitionFeed('south');
export const composition = application.composition;
