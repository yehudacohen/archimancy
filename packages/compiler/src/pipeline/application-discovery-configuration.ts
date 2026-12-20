import { isProxy } from 'node:util/types';

/** Snapshot the existing nonsecret string-record transport before structured
 * cloning can invoke an accessor or erase its original descriptor/prototype.
 * This is DATA validation, never selected-profile or identity authority. */
export function snapshotApplicationDiscoveryConfiguration(
  value: unknown,
): Readonly<Record<string, string | undefined>> | undefined {
  if (value === undefined) return undefined;
  const unavailable = (): never => { throw new Error('APPLICATION_DISCOVERY_CONFIGURATION_INVALID'); };
  if (!value || typeof value !== 'object' || isProxy(value) || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return unavailable();
  const snapshot: Record<string, string | undefined> = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') return unavailable();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor) return unavailable();
    // Like structured cloning, hidden fields are not transported or read.
    if (!descriptor.enumerable) continue;
    if (!Object.hasOwn(descriptor, 'value')
      || descriptor.value !== undefined && typeof descriptor.value !== 'string') return unavailable();
    Object.defineProperty(snapshot, key, { value: descriptor.value, enumerable: true });
  }
  return Object.freeze(snapshot);
}
