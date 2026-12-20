import type { ApplicationModelViewContext } from '@archimancy/archimancy';
import { eq } from 'drizzle-orm';
import { database as selectedDatabase } from './providers';
import { Item } from './schema';

export async function listExternalItems(input: { id: string }, context: ApplicationModelViewContext) {
  return context.database(selectedDatabase).select({ id: Item.id }).from(Item)
    .where(eq(Item.id, input.id)).limit(1);
}

export async function listSnapshotItems(input: { id: string }, context: ApplicationModelViewContext) {
  const snapshot = await context.snapshot(selectedDatabase, async () => {
    const client = context.database(selectedDatabase);
    return client.select({ id: Item.id }).from(Item).where(eq(Item.id, input.id)).limit(1);
  });
  return snapshot.value;
}
