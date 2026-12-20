import { createHash, type Hash } from 'node:crypto';
import { types } from 'node:util';
import { canonicalJsonV1String } from '@archimancy/core/canonical-json';
import { applicationDeploymentCanonicalJsonV1Policy, sha256Hex as portableSha256Hex } from './serialization.js';
export { digestApplicationImplementationConfiguration } from './serialization.js';

const surrogateCodeUnit = /[\uD800-\uDFFF]/;
const deeplyFrozenPlainValues = new WeakSet<object>();
const frozenCanonicalTexts = new WeakMap<object, string>();
const frozenDigests = new WeakMap<object, string>();

function isDeeplyFrozenPlainData(root: object): boolean {
  if (deeplyFrozenPlainValues.has(root)) return true;
  const completed = new Set<object>();
  const inProgress = new Set<object>();
  const visited: object[] = [];
  const visit = (current: object): boolean => {
    if (deeplyFrozenPlainValues.has(current) || completed.has(current)) return true;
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
      if (child === undefined) continue;
      if (typeof child !== 'object' || !visit(child)) { inProgress.delete(current); return false; }
    }
    inProgress.delete(current);
    completed.add(current);
    visited.push(current);
    return true;
  };
  if (!visit(root)) return false;
  for (const item of visited) deeplyFrozenPlainValues.add(item);
  return true;
}

function frozenCanonicalText(node: object): string {
  const cached = frozenCanonicalTexts.get(node);
  if (cached !== undefined) return cached;
  const computed = canonicalJsonV1String(node, applicationDeploymentCanonicalJsonV1Policy);
  frozenCanonicalTexts.set(node, computed);
  return computed;
}

function streamCanonicalHash(value: unknown, hash: Hash, ancestors: Set<object>): boolean {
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
  if (Object.isFrozen(value) && isDeeplyFrozenPlainData(value)) {
    hash.update(frozenCanonicalText(value));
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
        hash.update('null');
      } else if (!streamCanonicalHash(item, hash, ancestors)) {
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
    if (child === undefined) continue;
    if (written) hash.update(',');
    hash.update(JSON.stringify(key));
    hash.update(':');
    if (!streamCanonicalHash(child, hash, ancestors)) {
      ancestors.delete(value);
      return false;
    }
    written = true;
  }
  hash.update('}');
  ancestors.delete(value);
  return true;
}

/** Same SHA-256 bytes as the portable implementation, accelerated with Node's
 * native SHA-256 whenever the input has no UTF-16 surrogate code units. Inputs
 * containing surrogates fall back to the portable legacy UTF-8 encoder so lone
 * surrogates remain bit-for-bit identical across runtimes. */
export function sha256Hex(value: string): string {
  if (surrogateCodeUnit.test(value)) return portableSha256Hex(value);
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function hashDeeplyFrozenValue(value: unknown, hash: Hash, depth: number): void {
  if (value === null) { hash.update('null'); return; }
  if (typeof value === 'boolean') { hash.update(value ? 'true' : 'false'); return; }
  if (typeof value === 'string') { hash.update(JSON.stringify(value)); return; }
  if (typeof value === 'number') { hash.update(Object.is(value, -0) ? '0' : JSON.stringify(value)); return; }
  if (typeof value !== 'object') return;
  const cachedText = frozenCanonicalTexts.get(value);
  if (cachedText !== undefined) { hash.update(cachedText); return; }
  if (depth <= 0) { hash.update(frozenCanonicalText(value)); return; }
  if (Array.isArray(value)) {
    hash.update('[');
    for (let index = 0; index < value.length; index++) {
      if (index > 0) hash.update(',');
      const item: unknown = value[index];
      if (item === undefined) hash.update('null');
      else hashDeeplyFrozenValue(item, hash, depth - 1);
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
    hashDeeplyFrozenValue(child, hash, depth - 1);
    written = true;
  }
  hash.update('}');
}

/** Same canonical bytes and refusals as the portable digest, with Node's SHA
 * implementation. Verified deeply-frozen plain subtrees reuse their exact
 * canonical JSON encoding; any proxy, getter, cycle or unsupported value falls
 * back to the full canonical serializer so errors stay bit-for-bit identical. */
export function digestApplicationDeploymentValue(value: unknown): string {
  if (value !== null && typeof value === 'object') {
    if (Object.isFrozen(value) && isDeeplyFrozenPlainData(value)) {
      const cached = frozenDigests.get(value);
      if (cached !== undefined) return cached;
      const hash = createHash('sha256');
      hashDeeplyFrozenValue(value, hash, 3);
      const computed = `sha256:${hash.digest('hex')}`;
      frozenDigests.set(value, computed);
      return computed;
    }
    const hash = createHash('sha256');
    if (streamCanonicalHash(value, hash, new Set())) {
      return `sha256:${hash.digest('hex')}`;
    }
  }
  return `sha256:${createHash('sha256').update(canonicalJsonV1String(
    value, applicationDeploymentCanonicalJsonV1Policy,
  )).digest('hex')}`;
}
