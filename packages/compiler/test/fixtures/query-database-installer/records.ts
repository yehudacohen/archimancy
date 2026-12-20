import { module } from '@archimancy/archimancy';
import { application } from './app';
import { type } from 'arktype';
import { database, providers } from './providers';
import { listExternalItems, listSnapshotItems } from './queries';
import { Item, Retention } from './schema';

const records = module('neutral-records', { schema: { Item, Retention } }, () => {
  const ExternalItems = Item.view({
    database,
    input: type({ id: 'string' }),
    output: type({ id: 'string' }).array(),
    authorize: ({ principal }) => principal.id.length > 0,
  }, listExternalItems);
  const SnapshotItems = Item.view({
    database: providers.database,
    input: type({ id: 'string' }),
    output: type({ id: 'string' }).array(),
    authorize: ({ principal }) => principal.id.length > 0,
  }, listSnapshotItems);
  application.role('authenticated').can(ExternalItems, SnapshotItems);
  return { Item, Retention, ExternalItems, SnapshotItems };
});

export const installedRecords = application.include(records);
export const { Item: PromotedItem, Retention: PromotedRetention, ExternalItems, SnapshotItems } = installedRecords;
