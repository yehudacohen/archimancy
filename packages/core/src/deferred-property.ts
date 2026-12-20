/**
 * Deferred definition members.
 *
 * Contract definitions (models, commands, events, operations) carry validators
 * that are expensive to build: a schema library may parse and compile code for
 * each one. A deferred member is an ordinary enumerable property whose value is
 * built on its first read and memoized, so declaring a definition builds
 * nothing and every reader sees one stable value.
 */

/** Returns a thunk that runs `build` once, on its first call, and returns that value afterwards. */
export function deferredValue<T>(build: () => T): () => T {
  let state: { readonly value: T } | undefined;
  return () => {
    state ??= { value: build() };
    return state.value;
  };
}

/** Defines each builder as an enumerable property of `target` built on first read and memoized. */
export function defineDeferredProperties<T extends object>(
  target: T,
  builders: { readonly [key: string]: () => unknown },
): T {
  for (const [key, build] of Object.entries(builders)) {
    const value = deferredValue(build);
    Object.defineProperty(target, key, { get: value, enumerable: true, configurable: true });
  }
  return target;
}

/** A frozen record whose members are built on first read and memoized. */
export function deferredRecord<T extends object>(builders: { readonly [K in keyof T]: () => T[K] }): T {
  // typecast: every key of T is defined below as a memoized accessor of its own builder.
  return Object.freeze(defineDeferredProperties({}, builders as { readonly [key: string]: () => unknown })) as T;
}

/**
 * Copies `keys` from `source` onto `target`. A value is copied as is. An
 * accessor (for example `get input() { ... }`) is not read: it becomes a
 * memoized accessor of `target`, so a definition built from options keeps the
 * author's deferral. Missing keys are skipped.
 */
export function copyDeferredProperties<T extends object, S extends object, K extends keyof S & string>(
  target: T,
  source: S,
  keys: readonly K[],
): T & Pick<S, K> {
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (!descriptor) {
      if (key in source) Object.defineProperty(target, key, { value: Reflect.get(source, key), enumerable: true, configurable: true, writable: true });
      continue;
    }
    if (descriptor.get) {
      const read = descriptor.get;
      const value = deferredValue(() => read.call(source));
      Object.defineProperty(target, key, { get: value, enumerable: true, configurable: true });
    } else {
      Object.defineProperty(target, key, { value: descriptor.value, enumerable: true, configurable: true, writable: true });
    }
  }
  // typecast: each selected key of S was defined on target above, as its value or as its memoized accessor.
  return target as T & Pick<S, K>;
}
