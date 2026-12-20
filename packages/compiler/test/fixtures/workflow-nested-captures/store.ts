// Neutral fixture helper in its own module: it receives its models inside one ports record and writes each.
export interface StoreModel<TRow> {
  get(identity: string): Promise<{ readonly value: TRow } | undefined>;
  insert(value: TRow): Promise<unknown>;
}
export interface SettlePorts {
  readonly entries: { readonly Entry: StoreModel<{ id: string; value: number }> };
  readonly tally: StoreModel<{ id: string; count: number }>;
  readonly audits: readonly StoreModel<{ id: string; note: string }>[];
}

export async function settle(ports: SettlePorts, item: { readonly id: string; readonly value: number }): Promise<number> {
  await ports.entries.Entry.insert({ id: item.id, value: item.value });
  if (!await ports.tally.get(item.id)) await ports.tally.insert({ id: item.id, count: 1 });
  for (const audit of ports.audits) await audit.insert({ id: item.id, note: `settled ${item.value}` });
  return item.value;
}
export async function archive(audit: StoreModel<{ id: string; note: string }>, id: string): Promise<void> {
  await audit.insert({ id, note: `archived ${id}` });
}
export function describeWith(ports: { readonly ledger: { describe(value: number): string } }, id: string): string {
  return ports.ledger.describe(id.length);
}
export function columnLabels(columns: { readonly [key: string]: { readonly name: string } }): string {
  return Object.values(columns).map(column => column.name).join(',');
}
export function columnLabel(column: { readonly name: string }): string {
  return column.name;
}
