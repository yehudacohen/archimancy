import {
  type CanonicalJsonV1Policy,
  canonicalJsonStrictV1Policy,
  canonicalJsonV1String,
} from '@archimancy/core/canonical-json';
import { invokeApplicationClientObserver, normalizeApplicationClientStreamError } from './error-normalization.js';
import type { ApplicationQueryEvent, ApplicationQuerySnapshot, ApplicationQueryTransport } from './protocol.js';

const applicationQueryClientResolversKey = Symbol.for('@archimancy/client/query-client-resolvers');
const applicationQueryClientBrand = Symbol.for('@archimancy/client/ApplicationQueryClient');
type ApplicationQueryClientResolver = () => ApplicationQueryClient | undefined;

function applicationQueryClientResolvers(): ApplicationQueryClientResolver[] {
  // typecast: Symbol.for provides the cross-bundle registry key; this narrows globalThis only to that optional, framework-owned slot.
  const state = globalThis as typeof globalThis & {
    [applicationQueryClientResolversKey]?: ApplicationQueryClientResolver[];
  };
  const existing = state[applicationQueryClientResolversKey];
  if (existing) return existing;
  const resolvers: ApplicationQueryClientResolver[] = [];
  state[applicationQueryClientResolversKey] = resolvers;
  return resolvers;
}

export const applicationQueryInputCanonicalJsonV1Policy: CanonicalJsonV1Policy = Object.freeze({
  ...canonicalJsonStrictV1Policy,
  name: 'application-query-input',
});

export interface ApplicationQueryState<TValue = unknown> {
  readonly phase: 'idle' | 'loading' | 'ready' | 'reconnecting' | 'error';
  readonly value?: TValue;
  readonly cursor?: string;
  /** The last read failed. A read error replaces nothing that was confirmed. */
  readonly error?: Error;
  /**
   * The live-update channel failed after a confirmed read. The value stays the
   * last confirmed answer and `stale` is true while the client reconnects; this
   * is not a read error.
   */
  readonly updatesError?: Error;
  readonly stale: boolean;
  readonly revision: number;
}

export interface ApplicationQueryExternalStore<TValue> {
  getSnapshot(): ApplicationQueryState<TValue>;
  subscribe(listener: () => void): () => void;
  refresh(): Promise<void>;
  dispose(): void;
}

/** Per-subscription options controlling live transport delivery and cache freshness. */
export interface ApplicationQuerySubscriptionOptions {
  /**
   * Whether this subscriber requests live transport updates (for example, SSE
   * invalidations). Defaults to `true`. When `false`, the subscriber still
   * uses initial snapshots, SSR hydration, manual `refresh()`, and
   * `staleTimeMs` freshness checks without opening a live subscription.
   */
  readonly live?: boolean;
  /**
   * Per-query override for how long a confirmed snapshot counts as fresh (in
   * milliseconds). Must be a finite number >= 0. Defaults to the client's
   * `staleTimeMs`.
   */
  readonly staleTimeMs?: number;
}

export interface ApplicationQueryClientOptions {
  readonly maxEntries?: number;
  /**
   * How long a confirmed snapshot counts as fresh without a live subscription
   * vouching for it. While a snapshot (hydrated from a server render or read
   * earlier) is younger than this, mounting it again does not re-read it: a
   * snapshot-only query shows it as is, and a subscribed one resumes from its
   * server-issued cursor. A subscription reset that only refuses the cursor
   * (`cursorExpired`, `cursorInvalid`) defers the re-read until the snapshot
   * reaches this age. Defaults to 0: every such mount or reset re-reads.
   */
  readonly staleTimeMs?: number;
  readonly reconnect?: { readonly initialMs?: number; readonly maxMs?: number; readonly factor?: number };
}

interface SubscriberRecord {
  readonly listener: () => void;
  readonly live: boolean;
  readonly staleTimeMs: number | undefined;
}

interface StoreEntry<TInput = unknown, TValue = unknown> {
  readonly key: string;
  readonly query: string;
  input: TInput;
  readonly listeners: Map<() => void, number>;
  readonly subscribers: Set<SubscriberRecord>;
  liveSubscriberCount: number;
  readonly seenEvents: Set<string>;
  state: ApplicationQueryState<TValue>;
  /** Latest transport cursor (updated silently on steady keepalives without mutating published snapshots). */
  cursor: string | undefined;
  controller: AbortController | undefined;
  refresh: Promise<void> | undefined;
  reconnectAttempt: number;
  lastEventSequence: number;
  reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  /** Target timestamp (ms) of a pending stale-refresh timer; undefined when idle or backing off a reconnect. */
  staleRefreshDueAt: number | undefined;
  lastUsed: number;
  snapshotGeneratedAt: number;
  /** Local time the snapshot's answer dates from: the earlier of its receipt and its generatedAt. */
  confirmedAt: number;
  subscriptionBehavior: ApplicationQuerySnapshot['subscriptionBehavior'];
  invalidationEpoch: number;
  activated: boolean;
}

export class ApplicationQueryClient {
  readonly #entries = new Map<string, StoreEntry>();
  readonly #maxEntries: number;
  readonly #staleTimeMs: number;
  readonly #reconnect: { readonly initialMs: number; readonly maxMs: number; readonly factor: number };
  #clock = 0;

  constructor(readonly transport: ApplicationQueryTransport, options: ApplicationQueryClientOptions = {}) {
    Object.defineProperty(this, applicationQueryClientBrand, { value: true });
    this.#maxEntries = options.maxEntries ?? 100;
    this.#staleTimeMs = options.staleTimeMs ?? 0;
    this.#reconnect = {
      initialMs: options.reconnect?.initialMs ?? 250,
      maxMs: options.reconnect?.maxMs ?? 10_000,
      factor: options.reconnect?.factor ?? 2,
    };
    if (this.#maxEntries < 1) throw new Error('ApplicationQueryClient maxEntries must be at least 1.');
    validateStaleTimeMs(this.#staleTimeMs, 'ApplicationQueryClient');
  }

  // typecast-boundary: cache keys preserve the query/input generic association inside the private heterogeneous store map.
  query<TInput, TValue>(
    query: string,
    input: TInput,
    options?: ApplicationQuerySubscriptionOptions,
  ): ApplicationQueryExternalStore<TValue> {
    const live = options?.live ?? true;
    const requestedStaleTimeMs = validateStaleTimeMs(options?.staleTimeMs, 'ApplicationQueryClient');
    const effectiveStaleTimeMs = requestedStaleTimeMs ?? this.#staleTimeMs;
    const key = queryCacheKey(query, input);
    let entry = this.#entries.get(key) as StoreEntry<TInput, TValue> | undefined;
    if (!entry) {
      entry = { key, query, input, listeners: new Map(), subscribers: new Set(), liveSubscriberCount: 0, seenEvents: new Set(), state: { phase: 'idle', stale: true, revision: 0 }, cursor: undefined, controller: undefined, refresh: undefined, reconnectAttempt: 0, lastEventSequence: 0, reconnectTimer: undefined, staleRefreshDueAt: undefined, lastUsed: ++this.#clock, snapshotGeneratedAt: 0, confirmedAt: 0, subscriptionBehavior: undefined, invalidationEpoch: 0, activated: false };
      this.#entries.set(key, entry);
      this.#evict();
    }
    entry.input = input;
    entry.lastUsed = ++this.#clock;
    const selected = entry;
    return {
      getSnapshot: () => selected.state,
      subscribe: (listener) => {
        const subscription: SubscriberRecord = { listener, live, staleTimeMs: requestedStaleTimeMs };
        const firstListener = selected.subscribers.size === 0;
        const firstLiveSubscriber = live && selected.liveSubscriberCount === 0;
        selected.subscribers.add(subscription);
        if (live) selected.liveSubscriberCount += 1;
        selected.listeners.set(listener, (selected.listeners.get(listener) ?? 0) + 1);
        // A dormant entry missed its invalidations, and a snapshot-only preload
        // or subscriber (`live: false`) has no resume handoff: each re-reads
        // once its snapshot is older than the effective staleTimeMs. Younger, a
        // live subscriber resumes from its server-issued cursor and a
        // snapshot-only subscriber stays as it is.
        const snapshotOnly = !live || selected.subscriptionBehavior === 'unsupported';
        const revalidate = firstListener
          && (selected.activated || snapshotOnly)
          && !this.#fresh(selected, effectiveStaleTimeMs);
        selected.activated = true;
        if (selected.state.phase === 'idle' || revalidate) void this.#refresh(selected).catch(() => undefined);
        else if (live && selected.cursor && !selected.controller) this.#connect(selected);
        else if (live && !selected.cursor && selected.subscriptionBehavior !== 'unsupported' && (firstLiveSubscriber || selected.staleRefreshDueAt !== undefined)) {
          this.#refreshWhenStale(selected);
        }
        return () => {
          if (!selected.subscribers.delete(subscription)) return;
          if (subscription.live) selected.liveSubscriberCount -= 1;
          const count = selected.listeners.get(listener) ?? 0;
          if (count <= 1) selected.listeners.delete(listener);
          else selected.listeners.set(listener, count - 1);
          if (selected.subscribers.size === 0 || selected.liveSubscriberCount === 0) this.#disconnect(selected);
          else if (subscription.live && selected.staleRefreshDueAt !== undefined) this.#refreshWhenStale(selected);
        };
      },
      refresh: () => this.#refresh(selected),
      dispose: () => {
        this.#disconnect(selected);
        this.#entries.delete(selected.key);
      },
    };
  }

  hydrate(snapshots: readonly ApplicationQuerySnapshot[]): void {
    for (const snapshot of snapshots) {
      const key = `${snapshot.query}:${snapshot.inputKey}`;
      const existing = this.#entries.get(key);
      const generatedAt = snapshotTimestamp(snapshot);
      if (existing?.state.phase === 'ready' && existing.snapshotGeneratedAt >= generatedAt) continue;
      const entry: StoreEntry = existing ?? { key, query: snapshot.query, input: undefined, listeners: new Map(), subscribers: new Set(), liveSubscriberCount: 0, seenEvents: new Set(), state: { phase: 'idle', stale: true, revision: 0 }, cursor: undefined, controller: undefined, refresh: undefined, reconnectAttempt: 0, lastEventSequence: 0, reconnectTimer: undefined, staleRefreshDueAt: undefined, lastUsed: ++this.#clock, snapshotGeneratedAt: 0, confirmedAt: 0, subscriptionBehavior: undefined, invalidationEpoch: 0, activated: false };
      entry.cursor = snapshot.cursor;
      entry.state = { phase: 'ready', value: snapshot.value, cursor: snapshot.cursor, stale: false, revision: entry.state.revision + 1 };
      entry.snapshotGeneratedAt = generatedAt;
      entry.confirmedAt = Math.min(Date.now(), generatedAt);
      this.#setSubscriptionBehavior(entry, snapshot.subscriptionBehavior);
      this.#entries.set(key, entry);
      this.#notify(entry);
    }
    this.#evict();
  }

  dehydrate(): readonly ApplicationQuerySnapshot[] {
    return [...this.#entries.values()].filter((entry) => entry.state.phase === 'ready' && (entry.cursor ?? entry.state.cursor)).map((entry) => ({
      kind: 'snapshot',
      protocol: 'archimancy.query/v1alpha1',
      query: entry.query,
      inputKey: entry.key.slice(entry.query.length + 1),
      value: entry.state.value,
      // typecast: the preceding filter requires a truthy cursor for every dehydrated ready entry.
      cursor: (entry.cursor ?? entry.state.cursor) as string,
      capability: 'resumableInvalidation',
      ...(entry.subscriptionBehavior ? { subscriptionBehavior: entry.subscriptionBehavior } : {}),
      generatedAt: new Date(entry.snapshotGeneratedAt).toISOString(),
    }));
  }

  async #refresh(entry: StoreEntry): Promise<void> {
    if (entry.refresh) return entry.refresh;
    if (entry.reconnectTimer) {
      clearTimeout(entry.reconnectTimer);
      entry.reconnectTimer = undefined;
      entry.staleRefreshDueAt = undefined;
    }
    const { error: _error, ...stateWithoutError } = entry.state;
    entry.state = { ...stateWithoutError, phase: entry.state.value === undefined ? 'loading' : 'ready', stale: true, revision: entry.state.revision + 1 };
    this.#notify(entry);
    const refresh = (async () => {
      // An invalidate can arrive while its authoritative requery is in flight.
      // A snapshot started before that invalidate is not allowed to clear the
      // stale bit or replace the newer resume cursor. Requery until one snapshot
      // spans a stable invalidation epoch; this closes the snapshot/SSE handoff
      // without relying on timing or a page reload.
      while (true) {
        const epoch = entry.invalidationEpoch;
        const eventCursor = entry.cursor ?? entry.state.cursor;
        const snapshot = await this.transport.snapshot(entry.query, entry.input);
        if (snapshot.query !== entry.query || snapshot.inputKey !== entry.key.slice(entry.query.length + 1)) throw new Error('Application query snapshot identity does not match the requested query/input.');
        const superseded = entry.invalidationEpoch !== epoch;
        const nextCursor = superseded ? (entry.cursor ?? eventCursor ?? snapshot.cursor) : snapshot.cursor;
        entry.cursor = nextCursor;
        entry.state = {
          phase: 'ready',
          value: snapshot.value,
          cursor: nextCursor,
          stale: superseded,
          revision: entry.state.revision + 1,
        };
        entry.snapshotGeneratedAt = snapshotTimestamp(snapshot);
        entry.confirmedAt = superseded ? entry.confirmedAt : Math.min(Date.now(), entry.snapshotGeneratedAt);
        this.#setSubscriptionBehavior(entry, snapshot.subscriptionBehavior);
        entry.reconnectAttempt = 0;
        this.#notify(entry);
        if (!superseded) {
          if (entry.liveSubscriberCount > 0) this.#connect(entry);
          return;
        }
      }
    })().catch((error: unknown) => {
      const normalized = normalizeApplicationClientStreamError(error);
      entry.state = {
        ...entry.state,
        phase: entry.listeners.size > 0 ? 'reconnecting' : 'error',
        stale: true,
        error: normalized,
        revision: entry.state.revision + 1,
      };
      this.#notify(entry);
      this.#scheduleSnapshotRefresh(entry);
      throw normalized;
    }).finally(() => { entry.refresh = undefined; });
    entry.refresh = refresh;
    return refresh;
  }

  /** The entry holds a confirmed answer younger than the effective staleTimeMs. */
  #fresh(entry: StoreEntry, staleTimeMs = this.#staleTimeMs): boolean {
    return entry.state.phase === 'ready' && !entry.state.stale && entry.state.value !== undefined
      && Date.now() - entry.confirmedAt < staleTimeMs;
  }

  #effectiveLiveStaleTimeMs(entry: StoreEntry): number {
    let minimum = Number.POSITIVE_INFINITY;
    for (const subscriber of entry.subscribers) {
      if (!subscriber.live) continue;
      const value = subscriber.staleTimeMs ?? this.#staleTimeMs;
      if (value < minimum) minimum = value;
    }
    return Number.isFinite(minimum) ? minimum : this.#staleTimeMs;
  }

  /** Re-reads a fresh live entry that has no cursor to resume once it reaches the effective staleTimeMs. */
  #refreshWhenStale(entry: StoreEntry, staleTimeMs = this.#effectiveLiveStaleTimeMs(entry)): void {
    if (entry.refresh || entry.liveSubscriberCount === 0) return;
    const dueAt = entry.confirmedAt + staleTimeMs;
    const delay = Math.max(0, dueAt - Date.now());
    if (entry.reconnectTimer) {
      // Never disturb a backoff reconnect timer, and keep an existing stale timer whose deadline already matches.
      if (entry.staleRefreshDueAt === undefined || entry.staleRefreshDueAt === dueAt) return;
      clearTimeout(entry.reconnectTimer);
      entry.reconnectTimer = undefined;
      entry.staleRefreshDueAt = undefined;
    }
    if (delay === 0) {
      void this.#refresh(entry).catch(() => undefined);
      return;
    }
    entry.staleRefreshDueAt = dueAt;
    entry.reconnectTimer = setTimeout(() => {
      entry.reconnectTimer = undefined;
      entry.staleRefreshDueAt = undefined;
      void this.#refresh(entry).catch(() => undefined);
    }, delay);
  }

  #setSubscriptionBehavior(entry: StoreEntry, behavior: StoreEntry['subscriptionBehavior']): void {
    entry.subscriptionBehavior = behavior;
    if (behavior === 'unsupported') this.#disconnect(entry);
  }

  #connect(entry: StoreEntry): void {
    const cursor = entry.cursor ?? entry.state.cursor;
    if (entry.subscriptionBehavior === 'unsupported' || entry.controller || !cursor || entry.liveSubscriberCount === 0) return;
    const controller = new AbortController();
    entry.controller = controller;
    try {
      const subscribed = this.transport.subscribe(entry.query, entry.input, cursor, {
        signal: controller.signal,
        onEvent: (event) => {
          if (entry.controller === controller && !controller.signal.aborted) this.#event(entry, event);
        },
        onError: (error) => this.#subscriptionError(entry, controller, normalizeApplicationClientStreamError(error)),
      });
      void Promise.resolve(subscribed).catch((error: unknown) => this.#subscriptionError(entry, controller, normalizeApplicationClientStreamError(error)));
    } catch (error) {
      this.#subscriptionError(entry, controller, normalizeApplicationClientStreamError(error));
    }
  }

  #event(entry: StoreEntry, event: ApplicationQueryEvent): void {
    if (event.query !== entry.query || entry.seenEvents.has(event.id)) return;
    const sequence = event.kind === 'reset' ? undefined : event.sequence;
    // A query cursor may carry more than one independently advancing frontier.
    // Projection-backed queries, for example, can first invalidate for database
    // sequence N and later invalidate again when their provider revision catches
    // up while the database sequence is still N. Event ids deduplicate the same
    // frontier observation; only a *strictly* older database sequence is stale.
    if (sequence !== undefined && sequence < entry.lastEventSequence) return;
    if (sequence !== undefined) entry.lastEventSequence = sequence;
    entry.seenEvents.add(event.id);
    // typecast: size > 1000 proves the Set iterator yields a string value.
    if (entry.seenEvents.size > 1_000) entry.seenEvents.delete(entry.seenEvents.values().next().value as string);
    if (event.kind === 'reset') {
      this.#disconnect(entry);
      entry.cursor = undefined;
      const { cursor: _cursor, ...stateWithoutCursor } = entry.state;
      // A refused cursor says nothing about the answer. A snapshot younger
      // than staleTimeMs stays the answer and is re-read when it reaches that
      // age, which also issues a new cursor. Every other reason (a changed
      // context, authority, query version or provider, or missed changes)
      // means the answer may differ, so it is re-read now.
      const effectiveStaleTimeMs = this.#effectiveLiveStaleTimeMs(entry);
      if ((event.reason === 'cursorExpired' || event.reason === 'cursorInvalid') && entry.refresh === undefined && this.#fresh(entry, effectiveStaleTimeMs)) {
        entry.state = { ...stateWithoutCursor, revision: entry.state.revision + 1 };
        this.#notify(entry);
        this.#refreshWhenStale(entry, effectiveStaleTimeMs);
        return;
      }
      entry.invalidationEpoch += 1;
      entry.state = { ...stateWithoutCursor, stale: true, revision: entry.state.revision + 1 };
      void this.#refresh(entry).catch(() => undefined);
      return;
    }
    if (event.kind === 'invalidate') entry.invalidationEpoch += 1;
    entry.reconnectAttempt = 0;
    entry.cursor = event.cursor;
    // A keepalive on a resumed stream proves the server accepted the resume
    // cursor and has delivered every intervening frame. Do not clear stale
    // while an authoritative requery is still in flight.
    const nextStale = event.kind === 'invalidate' || entry.refresh !== undefined;
    if (
      event.kind === 'keepalive'
      && entry.state.phase === 'ready'
      && entry.state.error === undefined
      && entry.state.updatesError === undefined
      && entry.state.stale === nextStale
    ) {
      return;
    }
    const { error: _error, updatesError: _updatesError, ...stateWithoutError } = entry.state;
    entry.state = {
      ...stateWithoutError,
      phase: 'ready',
      cursor: event.cursor,
      stale: nextStale,
      revision: entry.state.revision + 1,
    };
    this.#notify(entry);
    if (event.kind === 'invalidate') {
      void this.#refresh(entry).catch(() => undefined);
    }
  }

  #scheduleSnapshotRefresh(entry: StoreEntry): void {
    if (entry.listeners.size === 0 || entry.reconnectTimer) return;
    const delay = Math.min(
      this.#reconnect.maxMs,
      this.#reconnect.initialMs * this.#reconnect.factor ** entry.reconnectAttempt++,
    );
    entry.staleRefreshDueAt = undefined;
    entry.reconnectTimer = setTimeout(() => {
      entry.reconnectTimer = undefined;
      void this.#refresh(entry).catch(() => undefined);
    }, delay);
  }

  #subscriptionError(entry: StoreEntry, controller: AbortController, error: Error): void {
    // The transport can report an AbortError asynchronously, after #disconnect
    // has already removed this controller from the entry. Preserve the specific
    // subscription identity so an intentional disconnect can never turn a
    // healthy cached snapshot into a spurious reconnecting state.
    if (controller.signal.aborted || entry.controller !== controller) return;
    entry.controller = undefined;
    // The read already succeeded; only live updates are interrupted. Keep the
    // confirmed value and report the channel failure apart from read errors.
    entry.state = { ...entry.state, phase: 'reconnecting', stale: true, updatesError: error, revision: entry.state.revision + 1 };
    this.#notify(entry);
    const retryAfterSeconds = retryAfterSecondsFrom(error);
    const delay = retryAfterSeconds === undefined
      ? Math.min(this.#reconnect.maxMs, this.#reconnect.initialMs * this.#reconnect.factor ** entry.reconnectAttempt++)
      : Math.min(this.#reconnect.maxMs, retryAfterSeconds * 1_000);
    entry.staleRefreshDueAt = undefined;
    entry.reconnectTimer = setTimeout(() => { entry.reconnectTimer = undefined; this.#connect(entry); }, delay);
  }

  #disconnect(entry: StoreEntry): void {
    entry.controller?.abort();
    entry.controller = undefined;
    if (entry.reconnectTimer) clearTimeout(entry.reconnectTimer);
    entry.reconnectTimer = undefined;
    entry.staleRefreshDueAt = undefined;
  }

  #notify(entry: StoreEntry): void {
    for (const listener of entry.listeners.keys()) invokeApplicationClientObserver(listener);
  }

  #evict(): void {
    if (this.#entries.size <= this.#maxEntries) return;
    const candidates = [...this.#entries.values()].filter((entry) => entry.listeners.size === 0).sort((left, right) => left.lastUsed - right.lastUsed);
    while (this.#entries.size > this.#maxEntries && candidates.length > 0) {
      const entry = candidates.shift();
      if (!entry) break;
      this.#disconnect(entry);
      this.#entries.delete(entry.key);
    }
  }
}

/** Recognizes a query client across duplicated package installations. */
export function isApplicationQueryClient(value: unknown): value is ApplicationQueryClient {
  if (typeof value !== 'object' || value === null || Reflect.get(value, applicationQueryClientBrand) !== true) return false;
  const transport: unknown = Reflect.get(value, 'transport');
  return typeof Reflect.get(value, 'query') === 'function'
    && typeof transport === 'object'
    && transport !== null
    && typeof Reflect.get(transport, 'snapshot') === 'function'
    && typeof Reflect.get(transport, 'subscribe') === 'function';
}

function retryAfterSecondsFrom(error: Error): number | undefined {
  try {
    const value = Reflect.get(error, 'retryAfterSeconds');
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Installs a framework-adapter resolver for the query client active in the
 * current execution scope. Server adapters use this to let React consume the
 * exact request-scoped cache hydrated by route loaders during SSR.
 */
export function installApplicationQueryClientResolver(
  resolver: ApplicationQueryClientResolver,
): () => void {
  const resolvers = applicationQueryClientResolvers();
  resolvers.push(resolver);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const index = resolvers.lastIndexOf(resolver);
    if (index >= 0) resolvers.splice(index, 1);
  };
}

/** Returns the query client active in the current framework request, if any. */
export function resolveApplicationQueryClient(): ApplicationQueryClient | undefined {
  const resolvers = applicationQueryClientResolvers();
  for (let index = resolvers.length - 1; index >= 0; index -= 1) {
    const client = resolvers[index]?.();
    if (client) return client;
  }
  return undefined;
}

function validateStaleTimeMs(value: number | undefined, owner: string): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value) || value < 0) throw new Error(`${owner} staleTimeMs must be a finite number of milliseconds, at least 0.`);
  return value;
}

function snapshotTimestamp(snapshot: ApplicationQuerySnapshot): number {
  const value = Date.parse(snapshot.generatedAt);
  if (!Number.isFinite(value)) throw new Error(`Application query snapshot ${snapshot.query} has invalid generatedAt ${JSON.stringify(snapshot.generatedAt)}.`);
  return value;
}

export function queryInputKey(input: unknown): string {
  return base64Url(canonicalJsonV1String(
    adaptApplicationQueryInputCanonicalJsonV1(input),
    applicationQueryInputCanonicalJsonV1Policy,
  ));
}

export function queryCacheKey(query: string, input: unknown): string {
  return `${query}:${queryInputKey(input)}`;
}

/**
 * Preserve the released query-key convention that treats an explicit
 * `undefined` as `null`, while allowing Canonical JSON v1 to reject every
 * other non-portable runtime value.
 */
export function adaptApplicationQueryInputCanonicalJsonV1(value: unknown): unknown {
  return adaptQueryInputValue(value, new WeakMap<object, object>());
}

function adaptQueryInputValue(
  value: unknown,
  seen: WeakMap<object, object>,
): unknown {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object') return value;
  const previous = seen.get(value);
  if (previous) return previous;
  if (Array.isArray(value)) {
    const adapted: unknown[] = [];
    seen.set(value, adapted);
    for (const entry of value) adapted.push(adaptQueryInputValue(entry, seen));
    return adapted;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  const adapted: Record<string, unknown> = {};
  seen.set(value, adapted);
  for (const [key, entry] of Object.entries(value)) {
    adapted[key] = adaptQueryInputValue(entry, seen);
  }
  return adapted;
}

function base64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
