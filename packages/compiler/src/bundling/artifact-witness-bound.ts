import { isProxy } from 'node:util/types';

/** Closed path-free first-bound DATA only; never a capacity override or proof. */
const limits = Object.freeze({
  'session-count': 16384, 'session-bytes': 256 * 1024 * 1024,
  'native-file-count': 16384, 'native-file-bytes': 16 * 1024 * 1024,
  'native-build-bytes': 256 * 1024 * 1024,
  'native-resolution-query-bytes': 16 * 1024, 'native-resolution-outcome-bytes': 16 * 1024,
  'native-resolution-metadata-bytes': 16 * 1024 * 1024, 'native-resolution-count': 16384,
  'native-resolution-dictionary-count': 65536, 'resolution-frame-dictionary-count': 65536,
  'resolution-frame-parts': 16, 'resolution-frame-bytes': 16 * 1024,
  'resolution-frame-metadata-bytes': 16 * 1024 * 1024,
});
export type ArtifactWitnessBoundLimit = keyof typeof limits;
export interface ArtifactWitnessBound {
  readonly limit: ArtifactWitnessBoundLimit;
  readonly observed: number; readonly incoming: number; readonly maximum: number;
}
export interface LocalDevDiscoveryWitnessBound extends ArtifactWitnessBound { readonly origin: 'resolver' | 'retained'; }
export function readArtifactWitnessBound(value: unknown): ArtifactWitnessBound | undefined {
  if (!value || typeof value !== 'object' || isProxy(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return;
  const keys = Reflect.ownKeys(value), fields = ['limit', 'observed', 'incoming', 'maximum'];
  if (keys.length !== fields.length || keys.some(key => typeof key !== 'string' || !fields.includes(key))) return;
  const row: Record<string, unknown> = Object.create(null);
  for (const key of fields) { const field = Object.getOwnPropertyDescriptor(value, key); if (!field?.enumerable || !Object.hasOwn(field, 'value')) return; row[key] = field.value; }
  const limit = Object.keys(limits).find(key => key === row.limit);
  // Lookup through the fixed vector rather than accepting an arbitrary property.
  const selected = Object.entries(limits).find(([key]) => key === limit);
  if (!selected || typeof row.observed !== 'number' || typeof row.incoming !== 'number' || typeof row.maximum !== 'number'
    || ![row.observed, row.incoming, row.maximum].every(value => Number.isSafeInteger(value) && value >= 0)
    || row.maximum > selected[1] || row.observed + row.incoming <= row.maximum) return;
  const known = Object.keys(limits).find((key): key is ArtifactWitnessBoundLimit => key === limit);
  return known ? Object.freeze({ limit: known, observed: row.observed, incoming: row.incoming, maximum: row.maximum }) : undefined;
}
export function readLocalDevDiscoveryWitnessBound(value: unknown): LocalDevDiscoveryWitnessBound | undefined {
  if (!value || typeof value !== 'object' || isProxy(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return;
  const fields = ['origin', 'limit', 'observed', 'incoming', 'maximum'], keys = Reflect.ownKeys(value);
  if (keys.length !== fields.length || keys.some(key => typeof key !== 'string' || !fields.includes(key))) return;
  const row: Record<string, unknown> = Object.create(null);
  for (const key of fields) { const field = Object.getOwnPropertyDescriptor(value, key); if (!field?.enumerable || !Object.hasOwn(field, 'value')) return; row[key] = field.value; }
  const bound = readArtifactWitnessBound({ limit: row.limit, observed: row.observed, incoming: row.incoming, maximum: row.maximum });
  return bound && (row.origin === 'resolver' || row.origin === 'retained') ? Object.freeze({ ...bound, origin: row.origin }) : undefined;
}
