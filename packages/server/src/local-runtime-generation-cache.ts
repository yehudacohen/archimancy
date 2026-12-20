import { invokeApplicationObserver } from './observer-callback.js';

/** @internal One active issuer, current generation plus one prior generation.
 * This bounds retained entries, not the memory of already accepted operations.
 * It stores emitted results only; callers still rediscover/reprove the complete
 * input key and validate every result before any execution authority is issued. */
export function createLocalRuntimeGenerationCache<T>() {
  const entries = new Map<string, { readonly result: Promise<T>; value?: T }>();
  const active = new Set<Promise<unknown>>();
  const maximumEntries = 2;
  let closed = false, closing: Promise<void> | undefined;
  // Joining is lifetime bookkeeping, never caching, validation or execution
  // authority. Every caller records any sticky custody failure before rejecting.
  const track = <U>(result: Promise<U>): Promise<U> => {
    active.add(result);
    void result.then(() => active.delete(result), () => active.delete(result));
    return result;
  };
  return Object.freeze({
    /** Non-cached prospective compiler work, joined by this SAME issuer owner.
     * Refuse before invoking a queued callback if close has already begun; an
     * accepted active callback must settle before close can release storage.
     * Its own signal/custody checks remain the caller's responsibility. */
    run<U>(build: () => Promise<U>): Promise<U> {
      if (closed) return Promise.reject(new Error('LOCAL_RUNTIME_GENERATION_CACHE_CLOSED'));
      return track(Promise.resolve().then(async () => {
        if (closed) throw new Error('LOCAL_RUNTIME_GENERATION_CACHE_CLOSED');
        const value = await build();
        if (closed) throw new Error('LOCAL_RUNTIME_GENERATION_CACHE_CLOSED');
        return value;
      }));
    },
    get(key: string, build: () => Promise<T>, validate: (value: T, reused: boolean) => Promise<void>,
      observe?: (reused: boolean) => void): Promise<T> {
      if (closed) return Promise.reject(new Error('LOCAL_RUNTIME_GENERATION_CACHE_CLOSED'));
      if (!/^sha256:[a-f0-9]{64}$/u.test(key)) return Promise.reject(new Error('LOCAL_RUNTIME_GENERATION_CACHE_KEY_INVALID'));
      const previous = entries.get(key);
      const entry: { readonly result: Promise<T>; value?: T } = previous ?? { result: Promise.resolve().then(build) };
      entries.delete(key); entries.set(key, entry);
      while (entries.size > maximumEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      const result = (async () => {
        try {
          const value = await entry.result;
          // No validation callback/result is cached or shared between requests.
          await validate(value, previous !== undefined);
          if (closed) throw new Error('LOCAL_RUNTIME_GENERATION_CACHE_CLOSED');
          entry.value = value; return value;
        } catch (cause) {
          // A failed older request must not remove a later replacement entry.
          if (entries.get(key) === entry) entries.delete(key);
          throw cause;
        }
      })();
      // Register accepted work before even a diagnostic callback can re-enter
      // close(); otherwise its all-settled snapshot can miss this build.
      track(result);
      invokeApplicationObserver(observe, previous !== undefined);
      return result;
    },
    /** Source-owner retirement boundary only: remove lookup entries, never
     * cancel accepted work, discard files or bypass a future cold validation. */
    retainOnly(value: T): void {
      if (closed) throw new Error('LOCAL_RUNTIME_GENERATION_CACHE_CLOSED');
      for (const [key, entry] of entries) if (entry.value !== value) entries.delete(key);
    },
    close(): Promise<void> {
      if (closing) return closing;
      closed = true; entries.clear();
      closing = Promise.allSettled([...active]).then(() => undefined);
      return closing;
    },
  });
}
