import { createHash } from 'node:crypto';
import type { ApplicationCommandKey } from './application-models.js';

export function canonicalApplicationCommandKey(value: ApplicationCommandKey): string {
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).sort(([left], [right]) => left.localeCompare(right));
    return entries.map(([key, item]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(item))}`).join('&');
  }
  return String(value);
}

export function applicationCommandScope(bindingId: string, model: string, targetKey: string, idempotencyKey: string, contextDigest: string): string {
  if (!contextDigest.trim()) throw new Error('Application command scope requires an admitted context digest.');
  return `sha256:${createHash('sha256').update(JSON.stringify(['v2', bindingId, model, targetKey, idempotencyKey, contextDigest])).digest('hex')}`;
}

/** The command key of one `Model.deleteMany` call: its rows' single-delete keys, in call order. */
export const applicationModelDeleteManyKeyPrefix = 'archimancy.delete-many.v1:';

export function applicationModelDeleteManyKey(rowKeys: readonly string[]): string {
  return `${applicationModelDeleteManyKeyPrefix}${JSON.stringify(rowKeys)}`;
}

/** The row keys of a `Model.deleteMany` command key, or undefined for any other key. */
export function applicationModelDeleteManyRowKeys(targetKey: string): readonly string[] | undefined {
  if (!targetKey.startsWith(applicationModelDeleteManyKeyPrefix)) return undefined;
  const rowKeys: unknown = JSON.parse(targetKey.slice(applicationModelDeleteManyKeyPrefix.length));
  if (!Array.isArray(rowKeys) || !rowKeys.every((key): key is string => typeof key === 'string' && key.length > 0)) {
    throw new Error('archimancy-model-delete-many-key-invalid: A deleteMany command key must list its rows.');
  }
  return rowKeys;
}
