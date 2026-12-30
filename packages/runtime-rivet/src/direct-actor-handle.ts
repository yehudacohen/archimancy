/**
 * Bounded direct-ID actor handle cache for `rivetkit@3.1.3+`.
 *
 * In `rivetkit@3.1.3`, handles created via `getOrCreate(key)` / `get(key)` mark
 * `isDynamicActorQuery === true`, causing `#resolveActionTarget` to route RPCs
 * through the dynamic gateway key target (`pegboard.actor.create`) on every call
 * instead of reusing a resolved actor ID. Calling `resolve()` once and caching
 * the ID for `getForId(actorId)` (`isDynamicActorQuery === false`) bypasses
 * per-RPC gateway key resolution while keeping worker memory strictly bounded.
 */

export const DEFAULT_DIRECT_ACTOR_ID_CACHE_MAX_ENTRIES = 4_096;

export interface DirectActorHandleLike {
  readonly resolve?: () => Promise<string>;
}

export interface DirectActorAccessor<THandle extends DirectActorHandleLike> {
  getOrCreate(key: string[]): THandle;
  getForId?(actorId: string): THandle;
}

export interface ExistingActorAccessor<THandle extends DirectActorHandleLike> {
  get(key: string[]): THandle;
  getForId?(actorId: string): THandle;
}

const directActorCachesByClient = new WeakMap<object, BoundedDirectActorIdCache>();

/**
 * Matches Rivet actor-lifecycle routing errors indicating a cached direct actor
 * ID no longer points to a live target (`not_found`, `not_configured`, `stopping`,
 * `destroying`, `destroyed_*`).
 *
 * Intentionally excludes:
 * - Infrastructure groups (`namespace`, `pool`, `runner`)
 * - Ambiguous post-dispatch errors such as `dropped_reply`
 * - In-progress startup (`starting`)
 * - Application/user errors and network/timeout failures
 */
export function isRivetStaleActorHandleError(cause: unknown): boolean {
  const seen = new Set<object>();
  let current: unknown = cause;
  for (let depth = 0; depth < 6 && current !== null && typeof current === 'object'; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);
    const group = Reflect.get(current, 'group');
    const code = Reflect.get(current, 'code');
    if (group === 'namespace' || group === 'pool' || group === 'runner') {
      return false;
    }
    if (
      group === 'actor'
      && (
        code === 'not_found'
        || code === 'not_configured'
        || code === 'stopping'
        || code === 'destroying'
        || (typeof code === 'string' && code.startsWith('destroyed_'))
      )
    ) {
      return true;
    }
    if (code === 'actor.not_found' || code === 'actor_not_found') {
      return true;
    }
    current = Reflect.get(current, 'cause');
  }
  return false;
}

/**
 * Bounded LRU cache of resolved Rivet actor IDs with per-key single-flight
 * resolution coalescing and compare-and-evict invalidation.
 */
export class BoundedDirectActorIdCache {
  readonly #maxEntries: number;
  readonly #ids = new Map<string, string>();
  readonly #inFlight = new Map<string, Promise<string | undefined>>();

  constructor(maxEntries: number = DEFAULT_DIRECT_ACTOR_ID_CACHE_MAX_ENTRIES) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new Error('Direct actor ID cache maxEntries must be a positive safe integer.');
    }
    this.#maxEntries = maxEntries;
  }

  get size(): number {
    return this.#ids.size;
  }

  get(cacheKey: string): string | undefined {
    const existing = this.#ids.get(cacheKey);
    if (existing === undefined) return undefined;
    // Promote to most-recently-used.
    this.#ids.delete(cacheKey);
    this.#ids.set(cacheKey, existing);
    return existing;
  }

  set(cacheKey: string, actorId: string): void {
    if (this.#ids.has(cacheKey)) {
      this.#ids.delete(cacheKey);
    }
    this.#ids.set(cacheKey, actorId);
    while (this.#ids.size > this.#maxEntries) {
      const oldestKey = this.#ids.keys().next().value;
      if (oldestKey === undefined) break;
      this.#ids.delete(oldestKey);
    }
  }

  /** Evicts `cacheKey` only if it still maps to `expectedActorId`. */
  evictIfMatches(cacheKey: string, expectedActorId: string): boolean {
    if (this.#ids.get(cacheKey) !== expectedActorId) return false;
    this.#ids.delete(cacheKey);
    return true;
  }

  clear(): void {
    this.#ids.clear();
    this.#inFlight.clear();
  }

  /**
   * Returns a cached actor ID or coalesces concurrent resolution attempts into
   * one in-flight call. Returning `undefined` leaves the cache untouched so
   * minimal test doubles without `resolve()` fall back cleanly.
   */
  async resolve(cacheKey: string, resolver: () => Promise<string | undefined>): Promise<string | undefined> {
    const cached = this.get(cacheKey);
    if (cached !== undefined) return cached;

    let pending = this.#inFlight.get(cacheKey);
    if (!pending) {
      pending = resolver()
        .then((actorId) => {
          if (typeof actorId === 'string' && actorId.length > 0) {
            this.set(cacheKey, actorId);
            return actorId;
          }
          return undefined;
        })
        .finally(() => {
          if (this.#inFlight.get(cacheKey) === pending) {
            this.#inFlight.delete(cacheKey);
          }
        });
      this.#inFlight.set(cacheKey, pending);
    }
    return pending;
  }
}

export function directActorCacheForClient(client: object): BoundedDirectActorIdCache {
  let cache = directActorCachesByClient.get(client);
  if (!cache) {
    cache = new BoundedDirectActorIdCache();
    directActorCachesByClient.set(client, cache);
  }
  return cache;
}

export function directActorCacheKey(actorName: string, keySegments: readonly string[]): string {
  return JSON.stringify([actorName, keySegments]);
}

export interface InvokeDirectActorOptions<THandle extends DirectActorHandleLike, TResult> {
  readonly client: object;
  readonly cache?: BoundedDirectActorIdCache;
  readonly accessor: DirectActorAccessor<THandle>;
  readonly key: string[];
  readonly cacheKey: string;
  readonly invoke: (handle: THandle) => Promise<TResult>;
  readonly retryOnStale?: boolean;
}

/**
 * Invokes an RPC against a cached `getForId(actorId)` handle, resolving via
 * `getOrCreate(key).resolve()` once per key (coalesced across concurrent callers).
 *
 * On a verified stale-actor lifecycle error (`isRivetStaleActorHandleError`),
 * evicts the matching stale `actorId`, re-resolves once, and retries once.
 * Falls back transparently to `getOrCreate(key)` when `getForId` or `resolve`
 * is absent (for example on minimal test doubles).
 */
export async function invokeDirectActor<THandle extends DirectActorHandleLike, TResult>(
  options: InvokeDirectActorOptions<THandle, TResult>,
): Promise<TResult> {
  const { client, accessor, key, cacheKey, invoke, retryOnStale = true } = options;
  const getForId = accessor.getForId;
  if (typeof getForId !== 'function') {
    return invoke(accessor.getOrCreate(key));
  }

  const cache = options.cache ?? directActorCacheForClient(client);
  const attempt = async (allowRetry: boolean): Promise<TResult> => {
    let fallbackHandle: THandle | undefined;
    const actorId = await cache.resolve(cacheKey, async () => {
      const created = accessor.getOrCreate(key);
      if (typeof created.resolve !== 'function') {
        fallbackHandle = created;
        return undefined;
      }
      const resolved = await created.resolve();
      if (typeof resolved !== 'string' || resolved.length === 0) {
        fallbackHandle = created;
        return undefined;
      }
      return resolved;
    });

    if (actorId === undefined) {
      return invoke(fallbackHandle ?? accessor.getOrCreate(key));
    }

    try {
      return await invoke(getForId.call(accessor, actorId));
    } catch (cause) {
      if (!allowRetry || !retryOnStale || !isRivetStaleActorHandleError(cause)) {
        throw cause;
      }
      cache.evictIfMatches(cacheKey, actorId);
      return attempt(false);
    }
  };

  return attempt(true);
}

/**
 * Resolves an existing actor via `get(key).resolve()` and routes the RPC through
 * `getForId(actorId)` so a single lookup is never followed by a redundant second
 * dynamic gateway lookup. Does not create actors or populate the long-lived cache.
 */
export async function resolveAndCallExistingActor<THandle extends DirectActorHandleLike, TResult>(
  accessor: ExistingActorAccessor<THandle>,
  key: string[],
  invoke: (handle: THandle) => Promise<TResult>,
): Promise<TResult> {
  const actor = accessor.get(key);
  if (typeof actor.resolve === 'function') {
    const actorId = await actor.resolve();
    const getForId = accessor.getForId;
    if (typeof getForId === 'function' && typeof actorId === 'string' && actorId.length > 0) {
      return invoke(getForId.call(accessor, actorId));
    }
  }
  return invoke(actor);
}
