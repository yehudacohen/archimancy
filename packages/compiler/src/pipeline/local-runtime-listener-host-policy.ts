import { isProxy } from 'node:util/types';

/** API-host capacity policy, never graph/HTTP/environment input or a port map.
 * Exclusion grants no reservation, ownership, freshness or execution authority. */
export interface LocalRuntimeListenerHostPolicy {
  readonly excludedPorts: readonly number[];
}

const empty: LocalRuntimeListenerHostPolicy = Object.freeze({ excludedPorts: Object.freeze([]) });
const maximumExclusions = 256;

/** Snapshot before private writes/awaits; callers cannot mutate a live policy. */
export function resolveLocalRuntimeListenerHostPolicy(value?: LocalRuntimeListenerHostPolicy): LocalRuntimeListenerHostPolicy {
  if (value === undefined) return empty;
  if (!value || typeof value !== 'object' || isProxy(value) || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid();
  const keys = Reflect.ownKeys(value);
  const field = Object.getOwnPropertyDescriptor(value, 'excludedPorts');
  if (keys.length !== 1 || keys[0] !== 'excludedPorts' || !field?.enumerable || !Object.hasOwn(field, 'value')) invalid();
  const ports: unknown = field.value;
  if (!Array.isArray(ports) || isProxy(ports) || Object.getPrototypeOf(ports) !== Array.prototype
    || ports.length > maximumExclusions || Reflect.ownKeys(ports).length !== ports.length + 1) invalid();
  const captured: number[] = [];
  for (let index = 0; index < ports.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(ports, String(index));
    const port: unknown = descriptor?.value;
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')
      || typeof port !== 'number' || !Number.isSafeInteger(port) || port < 1 || port > 65535
      || captured.includes(port)) invalid();
    captured.push(port);
  }
  if (!captured.length) return empty;
  return Object.freeze({ excludedPorts: Object.freeze(captured.sort((left, right) => left - right)) });
}

function invalid(): never { throw new Error('LOCAL_RUNTIME_LISTENER_HOST_POLICY_INVALID'); }
