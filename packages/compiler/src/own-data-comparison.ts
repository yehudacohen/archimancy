import { isProxy } from 'node:util/types';

interface CapturedObject {
  readonly input: object;
  readonly prototype: object | null;
  readonly keys: readonly string[];
  readonly values: readonly unknown[];
}
interface CapturedArray {
  readonly input: readonly unknown[];
  readonly values: readonly unknown[];
}
/** An enumerable getter canonical JSON reads with Reflect.get. Both primitive-
 * returning getters and memoized object-returning getters are comparable: the
 * same getter must return the identical value/reference (`Object.is`) again,
 * and for objects every mutable descendant visited beneath it must remain
 * unchanged, so its canonical bytes are guaranteed identical. */
interface CapturedAccessor {
  readonly input: object;
  readonly key: string;
  readonly get: () => unknown;
  readonly value: string | number | boolean | null | object;
}
const accessorField = Symbol('accessor-field');
/** Objects proven to be irreversibly `Object.isFrozen`, non-Proxy, plain-object
 * or dense-array values with zero getters and all descendants likewise deeply
 * frozen pure data. Because `Object.isFrozen` cannot be undone, their own data
 * and canonical JSON bytes can never change. */
const deeplyFrozenPureValues = new WeakSet<object>();
/** Latest pure-data own-data checker per root object (zero getters). Reused
 * ONLY when a live check proves every mutable descendant is still identical to
 * the cached snapshot, eliminating duplicate multi-megabyte snapshots when many
 * query/stage owners bind to the same ApplicationGraph. */
const pureObjectCheckers = new WeakMap<object, () => boolean>();
const alwaysTrue = () => true;
const read = (input: object, key: string): { readonly value: unknown } | undefined => {
  try { return { value: Reflect.get(input, key) }; } catch { return undefined; }
};
const primitive = (value: unknown): value is string | number | boolean | null =>
  value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

function createUnchangedChecker(
  objects: readonly CapturedObject[],
  arrays: readonly CapturedArray[],
  accessors: readonly CapturedAccessor[],
): () => boolean {
  // Separate function so `seen` and `inProgress` traversal state can never be
  // retained inside the returned closure's V8 FunctionContext.
  if (objects.length === 0 && arrays.length === 0 && accessors.length === 0) return alwaysTrue;
  return () => {
    for (let index = 0; index < objects.length; index++) {
      const entry = objects[index];
      if (!entry) continue;
      const { input, prototype, keys, values } = entry;
      if (Object.getPrototypeOf(input) !== prototype || Object.keys(input).length !== keys.length) return false;
      for (let cursor = 0; cursor < keys.length; cursor++) {
        const value = values[cursor];
        if (value === accessorField) continue;
        const key = keys[cursor];
        if (key === undefined) return false;
        const field = Object.getOwnPropertyDescriptor(input, key);
        if (field?.enumerable !== true || !Object.hasOwn(field, 'value') || !Object.is(field.value, value)) return false;
      }
    }
    for (let index = 0; index < arrays.length; index++) {
      const entry = arrays[index];
      if (!entry) continue;
      const { input, values } = entry;
      if (Object.getPrototypeOf(input) !== Array.prototype || Object.keys(input).length !== values.length) return false;
      if (Object.getOwnPropertyDescriptor(input, 'length')?.value !== values.length) return false;
      for (let cursor = 0; cursor < values.length; cursor++) {
        const value = values[cursor];
        if (value === accessorField) continue;
        const field = Object.getOwnPropertyDescriptor(input, String(cursor));
        if (field?.enumerable !== true || !Object.hasOwn(field, 'value') || !Object.is(field.value, value)) return false;
      }
    }
    for (let index = 0; index < accessors.length; index++) {
      const entry = accessors[index];
      if (!entry) continue;
      const field = Object.getOwnPropertyDescriptor(entry.input, entry.key);
      if (field?.enumerable !== true || field.get !== entry.get) return false;
      const current = read(entry.input, entry.key);
      if (current === undefined || !Object.is(current.value, entry.value)) return false;
    }
    return true;
  };
}

function collectMutableOwnData(root: unknown): {
  readonly pure: boolean;
  readonly objects: CapturedObject[];
  readonly arrays: CapturedArray[];
  readonly accessors: CapturedAccessor[];
} | undefined {
  const seen = new Set<object>();
  const inProgress: object[] = [];
  const objects: CapturedObject[] = [];
  const arrays: CapturedArray[] = [];
  const accessors: CapturedAccessor[] = [];
  // Returns `undefined` on refusal, `true` when the visited value is deeply
  // frozen pure data (no mutable objects or getters anywhere beneath it), and
  // `false` when valid but containing mutable objects or getters.
  function visit(value: unknown): boolean | undefined {
    if (value === null || value === undefined || typeof value === 'string'
      || typeof value === 'number' || typeof value === 'boolean') return true;
    if (typeof value !== 'object') return false;
    if (deeplyFrozenPureValues.has(value)) return true;
    if (inProgress.includes(value)) return undefined;
    if (seen.has(value)) return false;
    if (isProxy(value)) return undefined;
    const prototype: object | null = Object.getPrototypeOf(value);
    const keys = Object.keys(value);
    const array = Array.isArray(value);
    if (array ? prototype !== Array.prototype || keys.length !== value.length
      || keys.some((key, index) => key !== String(index)) : prototype !== null && prototype !== Object.prototype) return undefined;
    // Frozen own data cannot change. Still inspect every descriptor and
    // traverse all descendants, since a frozen parent may contain mutable data.
    const frozen = Object.isFrozen(value);
    const capturedKeys: string[] | undefined = frozen || array ? undefined : [];
    const capturedValues: unknown[] | undefined = frozen ? undefined : [];
    let pure = frozen;
    seen.add(value);
    inProgress.push(value);
    for (const key of keys) {
      const field = Object.getOwnPropertyDescriptor(value, key);
      if (!field?.enumerable) { inProgress.pop(); return undefined; }
      if (!Object.hasOwn(field, 'value')) {
        // Frozen or not, a getter can return a different value later.
        pure = false;
        if (typeof field.get !== 'function') { inProgress.pop(); return undefined; }
        const current = read(value, key);
        if (!current) { inProgress.pop(); return undefined; }
        if (primitive(current.value)) {
          accessors.push({ input: value, key, get: field.get, value: current.value });
        } else if (typeof current.value === 'object' && current.value !== null) {
          if (visit(current.value) === undefined) { inProgress.pop(); return undefined; }
          accessors.push({ input: value, key, get: field.get, value: current.value });
        } else {
          inProgress.pop();
          return undefined;
        }
        capturedKeys?.push(key);
        capturedValues?.push(accessorField);
        continue;
      }
      const childPure = visit(field.value);
      if (childPure === undefined) { inProgress.pop(); return undefined; }
      if (!childPure) pure = false;
      capturedKeys?.push(key);
      capturedValues?.push(field.value);
    }
    inProgress.pop();
    if (pure) deeplyFrozenPureValues.add(value);
    if (capturedValues) {
      if (array) arrays.push({ input: value, values: capturedValues });
      else if (capturedKeys) objects.push({ input: value, prototype, keys: capturedKeys, values: capturedValues });
    }
    return pure;
  }
  const pure = visit(root);
  if (pure === undefined) return undefined;
  return { pure, objects, arrays, accessors };
}

/**
 * Check the exact own data traversed by canonical JSON without re-encoding
 * it. A refusal or mismatch requires the caller's original canonical check.
 */
export function captureUnchangedOwnData(root: unknown): (() => boolean) | undefined {
  if (root !== null && typeof root === 'object') {
    if (deeplyFrozenPureValues.has(root)) return alwaysTrue;
    const cached = pureObjectCheckers.get(root);
    if (cached?.()) return cached;
  }
  const collected = collectMutableOwnData(root);
  if (!collected) return undefined;
  if (collected.pure) return alwaysTrue;
  const checker = createUnchangedChecker(collected.objects, collected.arrays, collected.accessors);
  if (root !== null && typeof root === 'object' && collected.accessors.length === 0) {
    pureObjectCheckers.set(root, checker);
  }
  return checker;
}
