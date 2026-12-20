import { createHash, type Hash } from 'node:crypto';
import { types } from 'node:util';
import { canonicalJsonV1String, type CanonicalJsonV1Policy } from '@archimancy/core/canonical-json';

const deeplyFrozenValues = new WeakSet<object>();
const policyDigestCaches = new WeakMap<CanonicalJsonV1Policy, WeakMap<object, string>>();
const policyTextCaches = new WeakMap<CanonicalJsonV1Policy, WeakMap<object, string>>();

function isDeeplyFrozenPlainData(root: object, policy: CanonicalJsonV1Policy): boolean {
  if (deeplyFrozenValues.has(root)) return true;
  const completed = new Set<object>();
  const inProgress = new Set<object>();
  const visited: object[] = [];
  let hasUndefined = false;
  const visit = (current: object): boolean => {
    if (completed.has(current) || deeplyFrozenValues.has(current)) return true;
    if (inProgress.has(current)) return false;
    if (types.isProxy(current) || !Object.isFrozen(current)) return false;
    const prototype: unknown = Object.getPrototypeOf(current);
    const array = Array.isArray(current);
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return false;
    const keys = Reflect.ownKeys(current);
    if (array && keys.length !== current.length + 1) return false;
    inProgress.add(current);
    for (const key of keys) {
      if (typeof key !== 'string') { inProgress.delete(current); return false; }
      if (array && key === 'length') continue;
      const descriptor = Object.getOwnPropertyDescriptor(current, key);
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) { inProgress.delete(current); return false; }
      const child: unknown = descriptor.value;
      if (child === null || typeof child === 'string' || typeof child === 'boolean') continue;
      if (typeof child === 'number') {
        if (!Number.isFinite(child)) { inProgress.delete(current); return false; }
        continue;
      }
      if (child === undefined) {
        hasUndefined = true;
        if (array ? policy.arrayUndefined === 'reject' : policy.objectUndefined === 'reject') {
          inProgress.delete(current);
          return false;
        }
        continue;
      }
      if (typeof child !== 'object' || !visit(child)) { inProgress.delete(current); return false; }
    }
    inProgress.delete(current);
    completed.add(current);
    visited.push(current);
    return true;
  };
  if (!visit(root)) return false;
  if (!hasUndefined) {
    for (const item of visited) deeplyFrozenValues.add(item);
  }
  return true;
}

function frozenCanonicalText(node: object, policy: CanonicalJsonV1Policy): string {
  let cache = policyTextCaches.get(policy);
  const cached = cache?.get(node);
  if (cached !== undefined) return cached;
  const computed = canonicalJsonV1String(node, policy);
  if (!cache) { cache = new WeakMap(); policyTextCaches.set(policy, cache); }
  cache.set(node, computed);
  return computed;
}

function streamCanonicalHash(value: unknown, policy: CanonicalJsonV1Policy, hash: Hash, ancestors: Set<object>): boolean {
  if (value === null) { hash.update('null'); return true; }
  if (typeof value === 'boolean') { hash.update(value ? 'true' : 'false'); return true; }
  if (typeof value === 'string') { hash.update(JSON.stringify(value)); return true; }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return false;
    hash.update(Object.is(value, -0) ? '0' : JSON.stringify(value));
    return true;
  }
  if (typeof value !== 'object') return false;
  if (ancestors.has(value) || types.isProxy(value)) return false;
  if (Object.isFrozen(value) && isDeeplyFrozenPlainData(value, policy)) {
    hash.update(frozenCanonicalText(value, policy));
    return true;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  const array = Array.isArray(value);
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return false;
  ancestors.add(value);
  if (array) {
    hash.update('[');
    for (let index = 0; index < value.length; index++) {
      if (index > 0) hash.update(',');
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (descriptor && !Object.hasOwn(descriptor, 'value')) { ancestors.delete(value); return false; }
      const item: unknown = descriptor ? descriptor.value : undefined;
      if (item === undefined) {
        if (policy.arrayUndefined === 'reject') { ancestors.delete(value); return false; }
        hash.update('null');
      } else if (!streamCanonicalHash(item, policy, hash, ancestors)) {
        ancestors.delete(value);
        return false;
      }
    }
    hash.update(']');
    ancestors.delete(value);
    return true;
  }
  const keys = Object.keys(value);
  if (keys.length > 1) keys.sort();
  hash.update('{');
  let written = false;
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    if (key === undefined) continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) { ancestors.delete(value); return false; }
    const child: unknown = descriptor.value;
    if (child === undefined) {
      if (policy.objectUndefined === 'reject') { ancestors.delete(value); return false; }
      continue;
    }
    if (written) hash.update(',');
    hash.update(JSON.stringify(key));
    hash.update(':');
    if (!streamCanonicalHash(child, policy, hash, ancestors)) {
      ancestors.delete(value);
      return false;
    }
    written = true;
  }
  hash.update('}');
  ancestors.delete(value);
  return true;
}

function hashDeeplyFrozenValue(value: unknown, policy: CanonicalJsonV1Policy, hash: Hash, depth: number): void {
  if (value === null) { hash.update('null'); return; }
  if (typeof value === 'boolean') { hash.update(value ? 'true' : 'false'); return; }
  if (typeof value === 'string') { hash.update(JSON.stringify(value)); return; }
  if (typeof value === 'number') { hash.update(Object.is(value, -0) ? '0' : JSON.stringify(value)); return; }
  if (typeof value !== 'object') return;
  const cachedText = policyTextCaches.get(policy)?.get(value);
  if (cachedText !== undefined) { hash.update(cachedText); return; }
  if (depth <= 0) { hash.update(frozenCanonicalText(value, policy)); return; }
  if (Array.isArray(value)) {
    hash.update('[');
    for (let index = 0; index < value.length; index++) {
      if (index > 0) hash.update(',');
      const item: unknown = value[index];
      if (item === undefined) hash.update('null');
      else hashDeeplyFrozenValue(item, policy, hash, depth - 1);
    }
    hash.update(']');
    return;
  }
  const keys = Object.keys(value);
  if (keys.length > 1) keys.sort();
  hash.update('{');
  let written = false;
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    if (key === undefined) continue;
    const child: unknown = Object.getOwnPropertyDescriptor(value, key)?.value;
    if (child === undefined) continue;
    if (written) hash.update(',');
    hash.update(JSON.stringify(key));
    hash.update(':');
    hashDeeplyFrozenValue(child, policy, hash, depth - 1);
    written = true;
  }
  hash.update('}');
}

/** Node-only native-owner digest. Re-enter the SAME portable canonical policy
 * on every call; verified deeply-frozen plain subtrees reuse their exact
 * canonical JSON text so re-hashing wrapped plans/workloads stays O(changed). */
export function digestLocalNativeValue(value: unknown, policy: CanonicalJsonV1Policy): string {
  if (value !== null && typeof value === 'object'
    && policy.version === 'archimancy.canonical-json/v1' && policy.name.trim().length > 0) {
    if (Object.isFrozen(value) && isDeeplyFrozenPlainData(value, policy)) {
      let cache = policyDigestCaches.get(policy);
      const cached = cache?.get(value);
      if (cached !== undefined) return cached;
      const hash = createHash('sha256');
      hashDeeplyFrozenValue(value, policy, hash, 3);
      const computed = `sha256:${hash.digest('hex')}`;
      if (!cache) { cache = new WeakMap(); policyDigestCaches.set(policy, cache); }
      cache.set(value, computed);
      return computed;
    }
    const hash = createHash('sha256');
    if (streamCanonicalHash(value, policy, hash, new Set())) {
      return `sha256:${hash.digest('hex')}`;
    }
  }
  return `sha256:${createHash('sha256').update(canonicalJsonV1String(
    value, policy,
  )).digest('hex')}`;
}
