import type { KubernetesEffectDecision, KubernetesEffectMutation } from 'typekro/alchemy';

/** Kinds whose deletion destroys product data. An unclassified kind is treated the same way. */
const dataKinds: ReadonlySet<string> = new Set(['Namespace', 'PersistentVolume', 'PersistentVolumeClaim', 'Cluster', 'Database']);

/** Observe one object by identity: `undefined` only when the cluster proves it absent. */
export type ProductDataLiveRead = (resource: {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}) => Promise<unknown | undefined>;

/**
 * A CloudNativePG Database object whose removal drops nothing: it is declared absent, the operator has applied that
 * (the database is already gone) and it retains the database on removal. Anything else, including a present or
 * not-yet-applied object, may own a live database and is not removable here.
 */
export function isDroppedRetainedDatabase(live: unknown): boolean {
  if (!live || typeof live !== 'object') return false;
  const spec: unknown = Reflect.get(live, 'spec');
  const status: unknown = Reflect.get(live, 'status');
  const metadata: unknown = Reflect.get(live, 'metadata');
  if (!spec || typeof spec !== 'object' || !status || typeof status !== 'object') return false;
  const generation = metadata && typeof metadata === 'object' ? Reflect.get(metadata, 'generation') : undefined;
  const observed = Reflect.get(status, 'observedGeneration');
  return Reflect.get(spec, 'ensure') === 'absent'
    && Reflect.get(spec, 'databaseReclaimPolicy') === 'retain'
    && Reflect.get(status, 'applied') === true
    // The operator applied the current spec, not an earlier one.
    && (typeof generation !== 'number' || observed === generation);
}

/**
 * Product deploys never delete product data. A delete of a data kind is refused
 * unless a live read proves the object is already absent: then there is nothing
 * to delete, and the effect is skipped as `already-absent` so Alchemy forgets
 * the record. The one exception is a Database object that is absent, applied and
 * retaining ({@link isDroppedRetainedDatabase}): its removal drops nothing. An object that exists, an unclassified kind, a failed read or a
 * missing reader are all refused.
 */
export async function guardProductDataDelete(
  mutation: KubernetesEffectMutation,
  readLive: ProductDataLiveRead | undefined,
): Promise<KubernetesEffectDecision> {
  const kind = mutation.resource.kind;
  if (mutation.method !== 'delete' || (kind && !dataKinds.has(kind))) return undefined;
  const name = mutation.resource.metadata?.name;
  const apiVersion = mutation.resource.apiVersion;
  const namespace = mutation.resource.metadata?.namespace;
  if (kind && apiVersion && name && readLive) {
    const live = await readLive({ apiVersion, kind, name, ...(namespace ? { namespace } : {}) });
    if (live === undefined) return { skip: 'already-absent' };
    if (kind === 'Database' && isDroppedRetainedDatabase(live)) return undefined;
  }
  throw new Error(`PRODUCT_DATA_DELETE_REFUSED: product deploy cannot delete ${kind ?? 'an unclassified resource'}.`);
}
