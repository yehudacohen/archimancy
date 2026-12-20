// Neutral fixture helpers in their own module: they receive the models as a value and call them dynamically.
export interface StoreModel<TRow> {
  get(identity: string): Promise<{ readonly value: TRow } | undefined>;
  findPage(options: { readonly where?: Partial<TRow>; readonly limit: number; readonly cursor?: unknown }): Promise<{
    readonly items: readonly { readonly value: TRow }[]; readonly nextCursor?: unknown }>;
  insert(value: TRow): Promise<unknown>;
  edit<TResult>(identity: string, handler: (target: { update(patch: Partial<TRow>): Promise<void> }) => TResult | Promise<TResult>): Promise<TResult>;
}
export interface StoreModels {
  readonly Entry: StoreModel<{ id: string; value: number }>;
  readonly counters: { readonly Tally: StoreModel<{ id: string; count: number }> };
}

export async function findAll<TRow>(model: StoreModel<TRow>, where: Partial<TRow>): Promise<TRow[]> {
  const rows: TRow[] = [];
  let cursor: unknown;
  do {
    const page = await model.findPage({ where, limit: 1, ...(cursor === undefined ? {} : { cursor }) });
    rows.push(...page.items.map(item => item.value));
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return rows;
}

export async function upsert<TRow extends { id: string }>(model: StoreModel<TRow>, row: TRow): Promise<void> {
  if (await model.get(row.id)) await model.edit(row.id, target => target.update(row));
  else await model.insert(row);
}

export async function apply(models: StoreModels, item: { readonly id: string; readonly value: number }): Promise<void> {
  await upsert(models.Entry, { id: item.id, value: item.value });
  const name = 'Tally' as const;
  const tally = models.counters[name];
  const total = (await findAll(models.Entry, {})).length;
  await upsert(tally, { id: 'total', count: total });
}
