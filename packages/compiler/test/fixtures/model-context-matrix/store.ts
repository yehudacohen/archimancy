// Neutral fixture helpers: they receive the models as a captured record and call every public model operation.
export interface MatrixModel<TRow> {
  get(identity: string): Promise<{ readonly value: TRow } | undefined>;
  require(identity: string): Promise<{ readonly value: TRow }>;
  find(options: { readonly where?: Partial<TRow>; readonly limit: number }): Promise<readonly { readonly value: TRow }[]>;
  findPage(options: { readonly where?: Partial<TRow>; readonly limit: number; readonly cursor?: unknown }): Promise<{
    readonly items: readonly { readonly value: TRow }[]; readonly nextCursor?: unknown }>;
  insert(value: TRow): Promise<unknown>;
  edit<TResult>(identity: string, handler: (target: { readonly value: TRow; update(patch: Partial<TRow>): Promise<void>; delete(): Promise<void> }) => TResult | Promise<TResult>): Promise<TResult>;
}
export interface MatrixModels {
  readonly Item: MatrixModel<{ id: string; group: string; value: number }>;
  readonly tallies: { readonly Tally: MatrixModel<{ id: string; count: number }> };
}

/** Pages one row at a time, so a group of more than one row takes more than one page. */
async function pageAll<TRow>(model: MatrixModel<TRow>, where: Partial<TRow>): Promise<{ rows: TRow[]; pages: number }> {
  const rows: TRow[] = [];
  let cursor: unknown;
  let pages = 0;
  do {
    const page = await model.findPage({ where, limit: 1, ...(cursor === undefined ? {} : { cursor }) });
    pages += 1;
    rows.push(...page.items.map(item => item.value));
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return { rows, pages };
}

/**
 * Inserts `id` (or updates it when present), deletes `remove` when given, then counts the group by paging and by
 * find, and records the count in another model: insert, get, require, find, findPage, edit/update and edit/delete.
 */
export async function touch(models: MatrixModels, input: { readonly id: string; readonly group: string; readonly remove?: string }) {
  if (await models.Item.get(input.id)) await models.Item.edit(input.id, target => target.update({ value: 2 }));
  else await models.Item.insert({ id: input.id, group: input.group, value: 1 });
  if (input.remove) await models.Item.edit(input.remove, target => target.delete());
  const { rows, pages } = await pageAll(models.Item, { group: input.group });
  const found = await models.Item.find({ where: { group: input.group }, limit: 100 });
  const tally = await models.tallies.Tally.get(input.group);
  if (tally) await models.tallies.Tally.edit(input.group, target => target.update({ count: rows.length }));
  else await models.tallies.Tally.insert({ id: input.group, count: rows.length });
  const required = await models.tallies.Tally.require(input.group);
  return { paged: rows.length, pages, found: found.length, tally: required.value.count };
}

/**
 * In one edit of the group's tally: inserts `id`, pages the group (the page must see the insert, in the same
 * transaction), records the count, then fails when asked, which must roll back the insert and the count.
 */
export async function touchInEdit(models: MatrixModels, input: { readonly id: string; readonly group: string; readonly fail?: boolean }) {
  return models.tallies.Tally.edit(input.group, async (target) => {
    await models.Item.insert({ id: input.id, group: input.group, value: 1 });
    const { rows, pages } = await pageAll(models.Item, { group: input.group });
    await target.update({ count: rows.length });
    if (input.fail) throw new Error('neutral-matrix-failure-after-page');
    return { paged: rows.length, pages, found: rows.filter(row => row.id === input.id).length, tally: rows.length };
  });
}

/** Edits one row once per step, adding the step to its value: each edit is a different write to the same row. */
export async function editRepeatedly(models: MatrixModels, input: { readonly id: string; readonly steps: readonly number[] }) {
  let value = 0;
  for (const step of input.steps) {
    value = await models.Item.edit(input.id, async (target) => {
      await target.update({ value: target.value.value + step });
      return target.value.value;
    });
  }
  return { value };
}

/** Inserts the same row twice: the second insert is a new write, so it must refuse the existing row. */
export async function insertTwice(models: MatrixModels, input: { readonly id: string; readonly group: string }) {
  await models.Item.insert({ id: input.id, group: input.group, value: 1 });
  await models.Item.insert({ id: input.id, group: input.group, value: 1 });
  return { value: 1 };
}
