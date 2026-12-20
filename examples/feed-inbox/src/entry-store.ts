// The inbox's storage helpers, in their own module. They receive the application's models as a plain record and
// call them dynamically, as a larger application's projection code does; the framework binds each model in the
// record to the feed's page transaction.
export interface StoredEntry { readonly id: string; readonly value: number; readonly generation: number }
export interface EntryModel {
  get(identity: string): Promise<{ readonly value: StoredEntry } | undefined>;
  find(options: { readonly where?: Partial<StoredEntry>; readonly limit: number }): Promise<readonly { readonly value: StoredEntry }[]>;
  findPage(options: { readonly where?: Partial<StoredEntry>; readonly limit: number; readonly cursor?: never }): Promise<{
    readonly items: readonly { readonly value: StoredEntry }[]; readonly nextCursor?: unknown }>;
  insert(value: StoredEntry): Promise<unknown>;
  edit<TResult>(identity: string, handler: (target: {
    update(patch: Partial<StoredEntry>): Promise<void>; delete(): Promise<void> }) => TResult | Promise<TResult>): Promise<TResult>;
}
export interface InboxModels { readonly entries: { readonly Entry: EntryModel } }

/** Every entry matching an equality filter, one row per page, so a walk over two or more rows crosses pages. */
export async function entriesWhere(model: EntryModel, where: Partial<StoredEntry>): Promise<StoredEntry[]> {
  const rows: StoredEntry[] = [];
  let cursor: unknown;
  do {
    // typecast: the cursor is the opaque value the previous page returned.
    const page = await model.findPage({ where, limit: 1, ...(cursor === undefined ? {} : { cursor: cursor as never }) });
    rows.push(...page.items.map(item => item.value));
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return rows;
}

/** Applies one source event in the page's transaction: insert a new entry, edit a known one. */
export async function applyEntryEvent(models: InboxModels, event: { readonly entryId: string; readonly value: number }, generation: number) {
  const { Entry } = models.entries;
  // The page's transaction sees the rows it already wrote: paging and a bounded find agree.
  const current = await entriesWhere(Entry, { generation });
  const bounded = await Entry.find({ where: { generation }, limit: 101 });
  if (current.length !== bounded.length) throw new Error('Paged and bounded reads of the page transaction disagree.');
  // An entry the feed has not seen yet is inserted; a known one is edited (edit refuses a missing row).
  if (!await Entry.get(event.entryId)) {
    await Entry.insert({ id: event.entryId, value: event.value, generation });
    return;
  }
  await Entry.edit(event.entryId, async (entry) => { await entry.update({ value: event.value, generation }); });
}

/** After a resync, drops every entry of an older generation, paging through the table in the same transaction. */
export async function dropOlderGenerations(models: InboxModels, generation: number) {
  for (const entry of await entriesWhere(models.entries.Entry, {})) {
    if (entry.generation < generation) await models.entries.Entry.edit(entry.id, async (stale) => { await stale.delete(); });
  }
}
