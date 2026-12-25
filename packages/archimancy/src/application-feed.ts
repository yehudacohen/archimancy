// A consumer inbox for one external change feed (`application.feed`).
//
// The framework owns the feed's cursor, generations and handled-item
// identities. The application supplies the source adapter (`poll.fetch`,
// `resync.page`, `resync.complete`) and the item handler. `poll`, webhook
// delivery and `resync` all run under one lock on the feed's cursor, so they
// never interleave, and each page commits its handler writes, its handled
// identities and its cursor move together, or none of them. This module holds the
// feed's semantics and runtime, which a generated feed worker loads; the authoring
// declaration `feed()` lives in `application-feed-declaration.ts`.

import { requireApplicationInvocationAdmission } from '@archimancy/client';
import {
  type ApplicationAdmissionInvocationContextV1,
  type ApplicationFeedNode,
  canonicalJsonV1String,
} from '@archimancy/core';
import { sha256Hex } from '@archimancy/deployment-contract/value-digest';
import type { SchemaInput } from '@archimancy/sdk';
import type { ApplicationDatabaseBinding } from './application-builder.js';
import type { ApplicationProviderBinding, ApplicationTransactionalDatabaseProvider } from './application-providers.js';
import { validateMessage } from './application-workflow-serialization.js';

export type ApplicationFeedPhase = 'polling' | 'resyncing';
export type ApplicationFeedSource = 'poll' | 'webhook' | 'resync';

export interface ApplicationFeedContext {
  readonly feed: {
    readonly id: string;
    /** Items handled in one generation are keyed by it; a resync re-applies them in the next. */
    readonly generation: number;
    readonly source: ApplicationFeedSource;
    /**
     * The newest completed generation: the one a projection's public reads serve. It equals `generation` while
     * polling; while a resync stages `generation`, it names the generation reads still serve (and a webhook delivery
     * writes to `generation` too). In `resync.complete` it is still the previous one: the switch commits with that page.
     */
    readonly servingGeneration: number;
  };
  readonly admission: ApplicationAdmissionInvocationContextV1;
  readonly signal: AbortSignal;
}

/**
 * The page a feed transaction applies: one poll page, one resync snapshot page or one webhook delivery. It is the
 * same object in every `handle` call of the page and in `page.complete`, and it is discarded when the page commits
 * or rolls back.
 */
export interface ApplicationFeedPage<TPageState> {
  /** Unique to this attempt at the page; a retried page gets a new one. */
  readonly id: string;
  /** What the feed's `page.state()` returned for this page (undefined without one): `handle` accumulates into it. */
  readonly state: TPageState;
}

/** The context of `handle` and `page.complete`: the feed context and the page being applied. */
export interface ApplicationFeedPageContext<TPageState = undefined> extends ApplicationFeedContext {
  readonly page: ApplicationFeedPage<TPageState>;
}

/**
 * Page completion: work that runs once per page, inside the page's transaction, after `handle` ran for every item
 * of the page. A handler that maintains counts or rollups accumulates per-item effects in `context.page.state`, and
 * `complete` writes one aggregate per key, in a fixed key order, so pages neither hold a hot row for every item nor
 * lock shared rows in opposite orders.
 */
export interface ApplicationFeedPageOptions<TPageState> {
  /** Creates the page's state, once per page before its first item. */
  readonly state?: () => TPageState;
  /** Runs once per page, after the last item's `handle`; a throw rolls the whole page back, as a failing `handle` does. */
  readonly complete: (context: ApplicationFeedPageContext<TPageState>) => Promise<void> | void;
}

export interface ApplicationFeedFetchRequest {
  /** The committed poll cursor; undefined before the first page. */
  readonly cursor: string | undefined;
  readonly signal: AbortSignal;
}

/**
 * A page of items, or the source's statement that it can no longer continue from the committed cursor (its retention
 * floor passed it, or it no longer recognizes it). By default a reset holds the feed: polling stops, nothing is
 * re-read, and the state reports `resetRequired` until an operator calls `resync()`. A feed that declares
 * `resync.automatic` starts that resync itself, within its budget. Returning `cursor: null` explicitly clears the
 * persisted poll cursor; omitting `cursor` preserves the prior cursor.
 */
export type ApplicationFeedFetchResult<TItem extends object> =
  | { readonly items: readonly TItem[]; readonly cursor?: string | null; readonly more?: boolean }
  | { readonly reset: { readonly reason: string } };

export interface ApplicationFeedResyncRequest {
  readonly generation: number;
  /** The committed snapshot cursor; a restart during a resync resumes from it. */
  readonly cursor: string | undefined;
  readonly signal: AbortSignal;
}

/**
 * On the `done` page, `cursor` is the poll cursor polling resumes from (`null` clears it), unless the snapshot named
 * `since`: then polling continues from where the deltas it followed during the resync reached.
 */
export interface ApplicationFeedResyncPage<TItem extends object> {
  readonly items: readonly TItem[];
  readonly cursor?: string | null;
  readonly done: boolean;
  /**
   * The poll cursor this snapshot is consistent from: the snapshot holds every change before it. A page names it once,
   * usually the first. From then on each poll also fetches deltas from it while the resync runs and handles each one in
   * the generation reads serve and in the one being staged, so reads stay fresh and the resync no longer depends on
   * the source keeping its log for as long as the resync takes. It needs the feed's `entity` and `version`, which keep
   * a snapshot row from overwriting a newer delta. A later `since` (a source that restarted its snapshot) is not used:
   * the deltas already continue from an earlier position.
   */
  readonly since?: string;
}

/** One bounded step of retiring what generations older than `generation` left behind. */
export interface ApplicationFeedRetireRequest {
  /** The completed generation reads now serve; everything older is retired. */
  readonly generation: number;
  /** The position the previous committed step returned; undefined on the first step. */
  readonly cursor: string | undefined;
}

/** `done: false` continues from `cursor` in the next step. */
export interface ApplicationFeedRetirePage {
  readonly cursor?: string | null;
  readonly done: boolean;
}

/**
 * Declared recovery from a source reset: the feed starts the resync an operator would, instead of holding. A failed
 * attempt is retried from the committed snapshot cursor after `backoff.initial`, doubling per attempt up to
 * `backoff.maximum`. Every attempt, the first after a reset and each retry, counts against the budget: at most
 * `budget.attempts` start in one `budget.window` (it opens at the first attempt). When the next attempt would exceed it, the
 * feed holds with `resetRequired` for an operator, as a feed without `automatic` does at once.
 */
export interface ApplicationFeedAutomaticResyncOptions {
  /** The wait before retrying a failed attempt (default `'1m'`, doubling to at most `'30m'`). */
  readonly backoff?: { readonly initial?: string; readonly maximum?: string };
  /** Attempts that may start in one window (default 5 per `'1d'`). */
  readonly budget?: { readonly attempts?: number; readonly window?: string };
}

export interface ApplicationFeedOptions<TItem extends object, TPageState = undefined> {
  /** Every item is validated against this schema before `key` and `handle` see it. */
  readonly item: SchemaInput<TItem>;
  /** The stable identity of one delivery. The same key with different content refuses the page. */
  readonly key: (item: TItem) => string;
  /**
   * The entity an item changes, declared with `version`: within a generation, an item whose version is not newer
   * than one already handled for its entity is skipped (counted as a duplicate), so a snapshot row never overwrites a
   * newer delta and a change replayed out of order never overwrites a later one. A feed whose `resync.page` names
   * `since` declares both. An item that changes no entity version (an observation of an entity at its current
   * version, or work of its own) returns `undefined`: it bypasses the version guard and is handled once by its `key`.
   */
  readonly entity?: (item: TItem) => string | undefined;
  /** The version of the entity an item changes: a safe integer that grows with each change of the entity. */
  readonly version?: (item: TItem) => number;
  readonly poll: {
    /** Polling cadence; without one the feed is polled only through `.poll()`. */
    readonly every?: string;
    readonly cron?: string;
    /** Pages one `.poll()` follows while the source reports `more` (default 100). */
    readonly maximumPages?: number;
    /**
     * The same bound in time, checked after each committed page (default 120s). A consumer catching up after an
     * outage takes what it handles in this window; the next poll continues from the committed cursor.
     */
    readonly maximumDuration?: string;
    /**
     * A feed split from another starts where that one is: on first use it takes that feed's committed poll cursor and
     * current generation (rows that feed wrote for this one's items count as this feed's), so nothing is re-read.
     * Only for a source whose cursor names a position both feeds' queries share.
     */
    readonly startFrom?: { readonly definition: { readonly id: string } };
    readonly fetch: (request: ApplicationFeedFetchRequest) => Promise<ApplicationFeedFetchResult<TItem>>;
  };
  readonly resync: {
    readonly page: (request: ApplicationFeedResyncRequest) => Promise<ApplicationFeedResyncPage<TItem>>;
    /** Runs in the transaction of the last page; work that grows with the data belongs in `retire`. */
    readonly complete?: (request: { readonly generation: number }, context: ApplicationFeedContext) => Promise<void>;
    /**
     * Retires what older generations left behind (their rows, and whatever the new snapshot no longer holds), one
     * bounded step per transaction, after the generation completes. Steps run on polls, after the poll's own pages and
     * within the resync budget, until one returns `done`. None runs while a resync stages a newer generation, and that
     * generation's completion replaces an unfinished retirement, since it retires everything older too.
     */
    readonly retire?: (request: ApplicationFeedRetireRequest, context: ApplicationFeedContext) => Promise<ApplicationFeedRetirePage>;
    /**
     * Snapshot pages one request (`.resync()` or a poll that continues a resync) handles before it returns
     * `phase: 'resyncing'`; the next poll continues from the committed snapshot cursor (default 100).
     */
    readonly maximumPages?: number;
    /** The same bound in time, checked after each committed page (default 120s, under the feed client's 300 s). */
    readonly maximumDuration?: string;
    /**
     * Resync by itself when `poll.fetch` returns `{ reset }`, within a retry backoff and an attempt budget; `true` takes
     * the defaults. Without it a reset holds the feed until an operator calls `resync()`.
     */
    readonly automatic?: true | ApplicationFeedAutomaticResyncOptions;
  };
  /** Runs inside the feed's transaction: its writes commit with the handled identity and the cursor move. */
  readonly handle: (item: TItem, context: ApplicationFeedPageContext<TPageState>) => Promise<void> | void;
  /**
   * Runs `complete` once per page (poll, resync or webhook delivery) inside the page's transaction, after every item's
   * `handle`; `state` creates what `handle` accumulates for it in `context.page.state`.
   */
  readonly page?: ApplicationFeedPageOptions<TPageState>;
  /** Retention and other maintenance deliveries may continue under verified scheduler admission. */
  readonly allowScheduledDeliveriesWhilePaused?: true;
  /** How long polling-generation handled identities are kept (default 7d). Must exceed the source's replay horizon. */
  readonly handledRetention?: string;
  /**
   * The TransactionalDatabase of the feed tables, as `application.model` takes it. Without one the feed uses the
   * application default (`app.defaults({ database })`), then the provider default. The models `handle` writes must
   * live in this database: they commit with the cursor in one transaction.
   */
  readonly database?: ApplicationDatabaseBinding | ApplicationTransactionalDatabaseProvider | ApplicationProviderBinding<ApplicationTransactionalDatabaseProvider>;
}

export interface ApplicationFeedDefinition<TItem extends object> {
  readonly id: string;
  readonly item: SchemaInput<TItem>;
  readonly key: (item: TItem) => string;
  readonly entity?: (item: TItem) => string | undefined;
  readonly version?: (item: TItem) => number;
  readonly fetch: ApplicationFeedOptions<TItem>['poll']['fetch'];
  readonly resyncPage: ApplicationFeedOptions<TItem>['resync']['page'];
  readonly resyncComplete?: ApplicationFeedOptions<TItem>['resync']['complete'];
  readonly resyncRetire?: ApplicationFeedOptions<TItem>['resync']['retire'];
  /** The runtime hands each callback the state `pageState` created for the same page, so it reads it as unknown. */
  readonly handle: (item: TItem, context: ApplicationFeedPageContext<unknown>) => Promise<void> | void;
  readonly pageState?: () => unknown;
  readonly pageComplete?: (context: ApplicationFeedPageContext<unknown>) => Promise<void> | void;
  readonly allowScheduledDeliveriesWhilePaused?: true;
  readonly handledRetentionSeconds: number;
  readonly maximumPagesPerPoll: number;
  /** Seconds of polling one request does before it returns and the next poll continues (default 120). */
  readonly maximumPollSeconds?: number;
  /** The feed whose committed poll cursor and generation this one starts from on first use. */
  readonly startFromFeed?: string;
  /** The resync (and retire) work one request does before it returns and the next poll continues. */
  readonly resyncBudget: { readonly maximumPages: number; readonly maximumSeconds: number };
  /** Declared recovery from a source reset; absent, a reset holds the feed for an operator. */
  readonly automaticResync?: ApplicationFeedAutomaticResyncPolicy;
}

/** `resync.automatic` in seconds and attempts, as the feed graph node carries it. */
export interface ApplicationFeedAutomaticResyncPolicy {
  readonly backoff: { readonly initialSeconds: number; readonly maximumSeconds: number };
  readonly budget: { readonly attempts: number; readonly windowSeconds: number };
}

/** Where a feed's automatic recovery stands: the attempts its budget window has used, and the next try after a failure. */
export interface ApplicationFeedAutomaticResyncState {
  /** The source reset the recovery answers. */
  readonly reason: string;
  /** Attempts started in the current budget window, this one included. */
  readonly attempt: number;
  /** The budget: attempts one window allows. */
  readonly attempts: number;
  readonly windowEndsAt: string;
  /** When a failed attempt is retried; absent while an attempt runs, after it completed, or when the feed holds. */
  readonly nextAttemptAt?: string;
  /** The failed attempt's error, without credentials or query strings; cleared when the resync completes. */
  readonly error?: string;
}

/** The source said it cannot continue from the committed cursor; polling holds until an operator resync. */
export interface ApplicationFeedResetRequired {
  readonly reason: string;
}

export interface ApplicationFeedState {
  readonly id: string;
  readonly generation: number;
  /** The newest completed generation, the one reads serve (see `ApplicationFeedContext.feed.servingGeneration`). */
  readonly servingGeneration: number;
  readonly phase: ApplicationFeedPhase;
  readonly cursor?: string;
  readonly resyncCursor?: string;
  readonly updatedAt?: string;
  readonly paused?: true;
  readonly resetRequired?: ApplicationFeedResetRequired;
  /** An older generation is still being retired after this completed generation. */
  readonly retiring?: { readonly generation: number };
  /** A feed with `resync.automatic`: its recovery, while one runs, waits, holds, or its budget window is open. */
  readonly automaticResync?: ApplicationFeedAutomaticResyncState;
}

export interface ApplicationFeedPollResult {
  readonly generation: number;
  readonly phase: ApplicationFeedPhase;
  readonly cursor?: string;
  readonly pages: number;
  readonly handled: number;
  readonly duplicates: number;
  readonly paused?: true;
  /** The committed snapshot cursor while `phase` is `'resyncing'`: the request's budget ran out and the next poll continues. */
  readonly resyncCursor?: string;
  /**
   * Present when this request started or resumed a generation: `'requested'` (a new resync), `'resumed'` (a resync
   * was running and this one continued it), `'restarted'` (`resync({ restart: true })` replaced a running one) or
   * `'automatic'` (a poll started an automatic resync attempt after a source reset, or retried a failed one).
   */
  readonly reset?: { readonly reason: string; readonly generation: number };
  /** The source cannot continue from the committed cursor: polling holds until an operator calls `resync()`. */
  readonly resetRequired?: ApplicationFeedResetRequired;
  /** An older generation is still being retired; the next poll continues it. */
  readonly retiring?: { readonly generation: number };
  /** A feed with `resync.automatic`: where its recovery stands (see `ApplicationFeedState.automaticResync`). */
  readonly automaticResync?: ApplicationFeedAutomaticResyncState;
}

export interface ApplicationFeedResyncOptions {
  /** Start a fresh generation even when a resync is running (reset reason `'restarted'`); by default it resumes. */
  readonly restart?: boolean;
}

export interface ApplicationFeedDeliveryResult {
  readonly generation: number;
  readonly handled: number;
  readonly duplicates: number;
}

export interface ApplicationFeedRuntime {
  poll(): Promise<ApplicationFeedPollResult>;
  resync(options?: ApplicationFeedResyncOptions): Promise<ApplicationFeedPollResult>;
  /**
   * Cancels an in-progress resync and returns the feed to `'polling'` at its
   * `servingGeneration`, preserving the committed live `cursor`. Idempotent when
   * already `'polling'`.
   */
  cancelResync(): Promise<{ readonly cancelled: boolean; readonly generation: number; readonly phase: ApplicationFeedPhase }>;
  /** Webhook delivery: same lock, dedupe and handler transaction; the poll cursor does not move. */
  deliver(items: readonly unknown[]): Promise<ApplicationFeedDeliveryResult>;
  state(): Promise<ApplicationFeedState>;
}

export interface ApplicationFeedHandle<TItem extends object> {
  readonly kind: 'applicationFeed';
  readonly definition: ApplicationFeedDefinition<TItem>;
  readonly graphNode: ApplicationFeedNode;
  /** Fetch and handle pages from the committed cursor (or continue an interrupted resync). */
  poll(): Promise<ApplicationFeedPollResult>;
  /**
   * Start a new generation and resynchronize from the source's snapshot, up to the resync budget; while it is
   * `'resyncing'` each poll continues it. A call while one runs resumes it unless `restart` is true. It is the
   * operator's: it runs at once, clearing a hold and an automatic attempt's wait; a new generation also clears the
   * automatic budget.
   */
  resync(options?: ApplicationFeedResyncOptions): Promise<ApplicationFeedPollResult>;
  /**
   * Cancels an in-progress resync and returns the feed to `'polling'` at its
   * `servingGeneration`, preserving the committed live `cursor`. Idempotent when
   * already `'polling'`.
   */
  cancelResync(): Promise<{ readonly cancelled: boolean; readonly generation: number; readonly phase: ApplicationFeedPhase }>;
  state(): Promise<ApplicationFeedState>;
  /**
   * Handles items a webhook received: the same lock, dedupe and handler transaction as polling; the poll cursor does
   * not move. Call it from an `application.http(...).webhook(...)` handler after `authenticate` verified the request.
   */
  deliver(items: readonly TItem[]): Promise<ApplicationFeedDeliveryResult>;
}

/** The persisted cursor row of one feed. */
export interface ApplicationFeedCursorRecord {
  readonly generation: number;
  readonly phase: ApplicationFeedPhase;
  readonly cursor?: string;
  readonly resyncCursor?: string;
  /**
   * The position the running resync follows live deltas from: while it is set, `cursor` follows them. For a feed that
   * declares `entity` and `version`, it is the cursor polling had when the resync started, or, when a source reset
   * started it, the `since` its snapshot names.
   */
  readonly resyncSince?: string;
  /** The source reset the deltas the running resync followed: it continues from its snapshot alone. */
  readonly resyncDeltasDropped?: true;
  /** The source's reason when it could not continue from `cursor`; polling holds while it is set. */
  readonly resetReason?: string;
  /** The completed generation whose older generations are being retired, and the next retire step's position. */
  readonly retireGeneration?: number;
  readonly retireCursor?: string;
  /** The automatic recovery of a feed with `resync.automatic`: running while its generation resyncs, then its budget's memory. */
  readonly automaticResync?: ApplicationFeedAutomaticResyncRecord;
  readonly updatedAt?: string;
  readonly paused?: true;
}

/** The persisted automatic recovery: the attempts its budget window has used, and a failed attempt's retry. */
export interface ApplicationFeedAutomaticResyncRecord {
  /** The generation the recovery resyncs; it runs while the cursor row resyncs this generation. */
  readonly generation: number;
  readonly reason: string;
  readonly attempt: number;
  readonly windowStartedAt: string;
  readonly nextAttemptAt?: string;
  readonly error?: string;
}

/** The cursor row as the store reads it, with the newest completed generation of the feed. */
export interface ApplicationFeedLockedCursorRecord extends ApplicationFeedCursorRecord {
  readonly servingGeneration: number;
}

export class ApplicationFeedPausedError extends Error {
  readonly code = 'APPLICATION_FEED_PAUSED';
  constructor() { super('Feed delivery is paused.'); }
}

export interface ApplicationFeedPruneHandledInput {
  readonly belowGeneration: number;
  readonly aboveGeneration?: number;
  readonly generation: number;
  readonly handledBefore: Date;
}

/** One feed transaction, holding the lock on its cursor row. */
export interface ApplicationFeedStoreTransaction {
  /**
   * Locks the feed's cursor row, creating it on first use: generation 1, or `startFrom`'s committed poll cursor and
   * current generation when that feed has a row.
   */
  lock(startFrom?: string): Promise<ApplicationFeedLockedCursorRecord>;
  /** The digests already handled in `generation` for any of `keys`: one read for a whole page. */
  handledDigests(generation: number, keys: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** Records a page's handled identities in one write. */
  recordHandled(generation: number, entries: readonly { readonly key: string; readonly digest: string }[]): Promise<void>;
  /** The newest version handled in `generation` for any of `entities`: one read for a whole page. */
  entityVersions(generation: number, entities: readonly string[]): Promise<ReadonlyMap<string, number>>;
  /** Records a page's newest version per entity in one write, keeping a newer one already recorded. */
  recordEntityVersions(generation: number, entries: readonly { readonly entity: string; readonly version: number }[]): Promise<void>;
  saveCursor(record: Omit<ApplicationFeedCursorRecord, 'updatedAt'>): Promise<void>;
  startGeneration(generation: number, reason: string): Promise<void>;
  completeGeneration(generation: number): Promise<void>;
  /**
   * Drops identities of generations below `belowGeneration`, optional cancelled generations above `aboveGeneration`,
   * and of `generation` handled before `handledBefore`, plus entity versions outside the retained generation bounds.
   */
  pruneHandled(input: ApplicationFeedPruneHandledInput): Promise<void>;
}

/** The feed tables' store. `transaction` commits everything `work` did, or nothing. */
export interface ApplicationFeedStore {
  prepare(): Promise<void>;
  transaction<T>(feed: string, work: (transaction: ApplicationFeedStoreTransaction) => Promise<T>): Promise<T>;
  read(feed: string): Promise<ApplicationFeedLockedCursorRecord | undefined>;
  /**
   * Best-effort retention pruning executed outside the cursor row lock transaction.
   * When implemented, the runtime calls this after releasing the cursor lock so large
   * deletes never prolong `FOR UPDATE` contention or roll back a committed page.
   */
  pruneHandled?(feed: string, input: ApplicationFeedPruneHandledInput): Promise<void>;
  close(): Promise<void>;
}

export class ApplicationFeedItemConflictError extends Error {
  readonly code = 'FEED_ITEM_CONFLICT';
  constructor(readonly feed: string, readonly generation: number, readonly key: string) {
    super(`FEED_ITEM_CONFLICT: feed ${feed} generation ${generation} already handled ${JSON.stringify(key)} with different content.`);
    this.name = 'ApplicationFeedItemConflictError';
  }
}

/** The feed shape rules a source adapter or delivery must keep; a refusal names one. */
export type ApplicationFeedShapeRule =
  | 'poll.fetch returns { items, cursor?, more? } or { reset }'
  | 'poll.fetch reset names a non-empty reason'
  | 'resync.page returns { items, cursor?, done }'
  | 'resync.retire returns { cursor?, done }'
  | 'cursor is a string'
  | 'resync.page since is a string'
  | 'resync.page names since only for a feed that declares entity and version'
  | 'item matches the feed item schema'
  | 'key returns a non-empty string'
  | 'entity returns a non-empty string or undefined'
  | 'version returns a safe integer'
  | 'deliver takes an array of items'
  | 'key contains no NUL character'
  | 'entity contains no NUL character'
  | 'cursor contains no NUL character'
  | 'reset reason contains no NUL character'
  | 'since contains no NUL character';

/** A feed shape refusal: which feed, which action, which rule. It carries no item data. */
export interface ApplicationFeedShapeRefusal {
  readonly feed: string;
  readonly action: 'poll' | 'resync' | 'deliver';
  readonly rule: ApplicationFeedShapeRule;
}

const applicationFeedShapeRules: ReadonlySet<string> = new Set<ApplicationFeedShapeRule>([
  'poll.fetch returns { items, cursor?, more? } or { reset }', 'poll.fetch reset names a non-empty reason',
  'resync.page returns { items, cursor?, done }', 'resync.retire returns { cursor?, done }', 'cursor is a string', 'resync.page since is a string',
  'resync.page names since only for a feed that declares entity and version', 'item matches the feed item schema',
  'key returns a non-empty string', 'entity returns a non-empty string or undefined', 'version returns a safe integer', 'deliver takes an array of items',
  'key contains no NUL character', 'entity contains no NUL character', 'cursor contains no NUL character',
  'reset reason contains no NUL character', 'since contains no NUL character',
]);

/** A source adapter or delivery broke a feed shape rule. Workers and routes answer it as a typed refusal. */
export class ApplicationFeedShapeError extends Error {
  readonly code = 'APPLICATION_FEED_SHAPE_REFUSED';
  readonly refusal: ApplicationFeedShapeRefusal;
  constructor(refusal: ApplicationFeedShapeRefusal) {
    super(`APPLICATION_FEED_SHAPE_REFUSED: feed ${refusal.feed} ${refusal.action}: ${refusal.rule}.`);
    this.name = 'ApplicationFeedShapeError';
    this.refusal = Object.freeze({ feed: refusal.feed, action: refusal.action, rule: refusal.rule });
  }
}

/** The refusal of a feed shape error, or of its JSON form from a feed worker; undefined for anything else. */
export function applicationFeedShapeRefusal(value: unknown): ApplicationFeedShapeRefusal | undefined {
  const refusal = value instanceof ApplicationFeedShapeError ? value.refusal : value;
  if (!refusal || typeof refusal !== 'object') return undefined;
  const feed = Reflect.get(refusal, 'feed'), action = Reflect.get(refusal, 'action'), rule = Reflect.get(refusal, 'rule');
  return typeof feed === 'string' && (action === 'poll' || action === 'resync' || action === 'deliver')
    && typeof rule === 'string' && applicationFeedShapeRules.has(rule)
    // typecast: the set membership above proved the rule is one of the closed shape rules.
    ? Object.freeze({ feed, action, rule: rule as ApplicationFeedShapeRule }) : undefined;
}

type ApplicationFeedAction = ApplicationFeedShapeRefusal['action'];
const refuseShape = (feed: string, action: ApplicationFeedAction, rule: ApplicationFeedShapeRule): never => {
  throw new ApplicationFeedShapeError({ feed, action, rule });
};
// Every feed store persists keys, entities, cursors and reset reasons as text, and PostgreSQL text cannot hold NUL
// (SQLSTATE 22021). The runtime refuses it where it computes the value, so every store behaves the same.
const persistable = (feed: string, action: ApplicationFeedAction, value: string, rule: ApplicationFeedShapeRule): string =>
  value.includes('\u0000') ? refuseShape(feed, action, rule) : value;
const optionalCursor = (feed: string, action: ApplicationFeedAction, cursor: unknown): string | null | undefined =>
  cursor === undefined || cursor === null
    ? cursor
    : typeof cursor === 'string'
      ? persistable(feed, action, cursor, 'cursor contains no NUL character')
      : refuseShape(feed, action, 'cursor is a string');

/** The shape checks of one poll.fetch result. */
function checkedFetchResult(feed: string, action: ApplicationFeedAction, result: unknown):
  | { readonly kind: 'reset'; readonly reason: string }
  | { readonly kind: 'page'; readonly items: readonly unknown[]; readonly cursor: string | null | undefined; readonly more: boolean } {
  if (result && typeof result === 'object' && 'reset' in result) {
    const reset: unknown = Reflect.get(result, 'reset');
    const reason = reset && typeof reset === 'object' ? Reflect.get(reset, 'reason') : undefined;
    if (typeof reason !== 'string' || !reason.trim()) return refuseShape(feed, action, 'poll.fetch reset names a non-empty reason');
    return { kind: 'reset', reason: persistable(feed, action, reason, 'reset reason contains no NUL character') };
  }
  const items: unknown = result && typeof result === 'object' ? Reflect.get(result, 'items') : undefined;
  const more: unknown = result && typeof result === 'object' ? Reflect.get(result, 'more') : undefined;
  if (!result || typeof result !== 'object' || !Array.isArray(items) || (more !== undefined && typeof more !== 'boolean')) {
    return refuseShape(feed, action, 'poll.fetch returns { items, cursor?, more? } or { reset }');
  }
  return { kind: 'page', items, cursor: optionalCursor(feed, action, Reflect.get(result, 'cursor')), more: more === true };
}

/** The shape checks of one resync.page result. */
function checkedResyncPage(definition: { readonly id: string; readonly entity?: unknown }, action: ApplicationFeedAction, page: unknown):
  { readonly items: readonly unknown[]; readonly cursor: string | null | undefined; readonly done: boolean; readonly since?: string } {
  const items: unknown = page && typeof page === 'object' ? Reflect.get(page, 'items') : undefined;
  const done: unknown = page && typeof page === 'object' ? Reflect.get(page, 'done') : undefined;
  if (!page || typeof page !== 'object' || !Array.isArray(items) || typeof done !== 'boolean') {
    return refuseShape(definition.id, action, 'resync.page returns { items, cursor?, done }');
  }
  const since: unknown = Reflect.get(page, 'since');
  if (since !== undefined && typeof since !== 'string') return refuseShape(definition.id, action, 'resync.page since is a string');
  if (since !== undefined) persistable(definition.id, action, since, 'since contains no NUL character');
  // Deltas handled beside the snapshot are safe only when a snapshot row older than a delta cannot overwrite it.
  if (since !== undefined && definition.entity === undefined) {
    return refuseShape(definition.id, action, 'resync.page names since only for a feed that declares entity and version');
  }
  return { items, cursor: optionalCursor(definition.id, action, Reflect.get(page, 'cursor')), done, ...(since === undefined ? {} : { since }) };
}

/** The shape checks of one resync.retire result. */
function checkedRetirePage(feed: string, action: ApplicationFeedAction, page: unknown): { readonly cursor: string | null | undefined; readonly done: boolean } {
  const done: unknown = page && typeof page === 'object' ? Reflect.get(page, 'done') : undefined;
  if (!page || typeof page !== 'object' || typeof done !== 'boolean') return refuseShape(feed, action, 'resync.retire returns { cursor?, done }');
  return { cursor: optionalCursor(feed, action, Reflect.get(page, 'cursor')), done };
}

/** The item schema and key checks of one item. The validation detail stays out of the refusal: it can name data. */
function checkedItem<TItem extends object>(definition: ApplicationFeedDefinition<TItem>, action: ApplicationFeedAction, value: unknown) {
  let item: TItem;
  try { item = validateMessage(definition.item, value, `${definition.id}.item`); }
  catch { return refuseShape(definition.id, action, 'item matches the feed item schema'); }
  const key: unknown = definition.key(item);
  if (typeof key !== 'string' || key.length === 0) return refuseShape(definition.id, action, 'key returns a non-empty string');
  persistable(definition.id, action, key, 'key contains no NUL character');
  if (!definition.entity || !definition.version) return { item, key };
  const entity: unknown = definition.entity(item);
  // An item that changes no entity version is guarded by its key alone.
  if (entity === undefined) return { item, key };
  if (typeof entity !== 'string' || entity.length === 0) return refuseShape(definition.id, action, 'entity returns a non-empty string or undefined');
  persistable(definition.id, action, entity, 'entity contains no NUL character');
  const version: unknown = definition.version(item);
  if (typeof version !== 'number' || !Number.isSafeInteger(version)) return refuseShape(definition.id, action, 'version returns a safe integer');
  return { item, key, versioned: { entity, version } };
}

/**
 * Test-time conformance of a feed's source adapter: runs its poll.fetch (following `more`, stopping at a reset) and
 * its resync.page (to `done`) from an empty cursor, with the same shape, item schema and key checks the feed runtime
 * applies. It throws the runtime's `ApplicationFeedShapeError`. The adapter's own sources must be reachable in the
 * test, so a provider-private operation it calls needs a bound runtime.
 */
export async function checkApplicationFeedSourceConformance<TItem extends object>(feed: ApplicationFeedHandle<TItem>, options: {
  readonly maximumPages?: number;
  readonly signal?: AbortSignal;
} = {}): Promise<{
  readonly poll: { readonly pages: number; readonly items: number; readonly reset?: string };
  readonly resync: { readonly pages: number; readonly items: number; readonly cursor?: string };
}> {
  const { definition } = feed;
  const maximumPages = options.maximumPages ?? 10;
  const signal = options.signal ?? new AbortController().signal;
  const poll: { pages: number; items: number; reset?: string } = { pages: 0, items: 0 };
  for (let cursor: string | undefined, page = 0; page < maximumPages; page += 1) {
    const result = checkedFetchResult(definition.id, 'poll', await definition.fetch({ cursor, signal }));
    if (result.kind === 'reset') { poll.reset = result.reason; break; }
    for (const item of result.items) checkedItem(definition, 'poll', item);
    poll.pages += 1; poll.items += result.items.length;
    cursor = result.cursor === null ? undefined : (result.cursor ?? cursor);
    if (!result.more) break;
  }
  const resync: { pages: number; items: number; cursor?: string } = { pages: 0, items: 0 };
  for (let cursor: string | undefined, page = 0; page < maximumPages; page += 1) {
    const result = checkedResyncPage(definition, 'resync', await definition.resyncPage({ generation: 2, cursor, signal }));
    for (const item of result.items) checkedItem(definition, 'resync', item);
    resync.pages += 1; resync.items += result.items.length;
    cursor = result.cursor === null ? undefined : (result.cursor ?? cursor);
    if (result.done) {
      if (result.cursor !== undefined && result.cursor !== null) resync.cursor = result.cursor;
      break;
    }
  }
  return Object.freeze({ poll: Object.freeze(poll), resync: Object.freeze(resync) });
}


/** @internal Checks a `resync(options)` argument at the boundary it crosses (the handle, the feed worker's request). */
export function applicationFeedResyncOptions(id: string, value: unknown): ApplicationFeedResyncOptions {
  if (value === undefined) return {};
  const restart = typeof value === 'object' && value !== null ? Reflect.get(value, 'restart') : undefined;
  if (typeof value !== 'object' || value === null || Object.keys(value).some(key => key !== 'restart')
    || (restart !== undefined && typeof restart !== 'boolean')) {
    throw Object.assign(new Error(`Application feed ${id} resync takes { restart?: boolean }.`), { code: 'APPLICATION_FEED_RESYNC_OPTIONS_INVALID' });
  }
  return restart === true ? { restart: true } : {};
}

export type ApplicationFeedRuntimeResolver = (feedId: string) => ApplicationFeedRuntime | undefined;
const feedRuntimeResolvers: ApplicationFeedRuntimeResolver[] = [];

/** Generated-runtime and test seam: resolves the runtime that serves a feed's operations. */
export function installApplicationFeedRuntimeResolver(resolver: ApplicationFeedRuntimeResolver): () => void {
  feedRuntimeResolvers.push(resolver);
  return () => {
    const index = feedRuntimeResolvers.lastIndexOf(resolver);
    if (index >= 0) feedRuntimeResolvers.splice(index, 1);
  };
}

/** @internal The installed runtime of one feed, for a feed handle's operations. */
export function applicationFeedRuntime(feedId: string): ApplicationFeedRuntime {
  for (let index = feedRuntimeResolvers.length - 1; index >= 0; index -= 1) {
    const runtime = feedRuntimeResolvers[index]?.(feedId);
    if (runtime) return runtime;
  }
  throw new Error(`No feed runtime is installed for ${feedId}. Compile the application for a qualified target or install a matching feed runtime resolver.`);
}

/**
 * One committed page: `pages` counts the request's pages so far, `rows` the page's items, `ms` its duration. A retire
 * step is logged with `source: 'retire'`, `rows: 0`.
 */
export interface ApplicationFeedPageEvent {
  readonly event: 'archimancy.feed.page';
  readonly feed: string;
  readonly action: ApplicationFeedAction;
  readonly source: 'poll' | 'resync' | 'retire';
  readonly generation: number;
  readonly pages: number;
  readonly rows: number;
  readonly handled: number;
  readonly duplicates: number;
  readonly ms: number;
}

/**
 * The source could not continue from the committed cursor. `outcome: 'resync'`: the feed's automatic resync started.
 * `outcome: 'hold'`: the feed holds until an operator's `resync()` (it has no `resync.automatic`, or its budget is
 * spent; then the event follows the failed attempt that spent it). Alert on a hold. `outcome: 'snapshot-only'`: the
 * cursor was the live deltas a running resync followed; it drops them and finishes from its snapshot.
 */
export interface ApplicationFeedResetRequiredEvent {
  readonly event: 'archimancy.feed.reset-required';
  readonly feed: string;
  readonly generation: number;
  readonly reason: string;
  readonly outcome: 'resync' | 'hold' | 'snapshot-only';
}

/**
 * A resync generation started (`'requested'`, `'restarted'`), an operator resumed one (`'resumed'`), or an automatic
 * attempt started or retried one (`'automatic'`, with its attempt in the budget window).
 */
export interface ApplicationFeedResyncStartedEvent {
  readonly event: 'archimancy.feed.resync-started';
  readonly feed: string;
  readonly generation: number;
  readonly reason: 'requested' | 'restarted' | 'resumed' | 'automatic';
  readonly attempt?: number;
}

/** A resync generation completed: reads now serve it, and polling continues from its cursor. */
export interface ApplicationFeedResyncCompletedEvent {
  readonly event: 'archimancy.feed.resync-completed';
  readonly feed: string;
  readonly generation: number;
}

/**
 * An automatic resync attempt failed; what it committed stays. `nextAttemptAt` is its retry, from the committed snapshot
 * cursor; without it the budget is spent and a `reset-required` hold follows.
 */
export interface ApplicationFeedResyncFailedEvent {
  readonly event: 'archimancy.feed.resync-failed';
  readonly feed: string;
  readonly generation: number;
  readonly attempt: number;
  readonly error: string;
  readonly nextAttemptAt?: string;
}

/** What a feed runtime reports through its `log`: committed pages, resets, and the resync lifecycle. */
export type ApplicationFeedEvent = ApplicationFeedPageEvent | ApplicationFeedResetRequiredEvent | ApplicationFeedResyncStartedEvent
  | ApplicationFeedResyncCompletedEvent | ApplicationFeedResyncFailedEvent;

const maximumFeedDiagnosticLength = 300;

/**
 * @internal A one-line diagnostic without credentials, query strings or control characters, bounded in length. A
 * feed's recorded failures and logs pass through it, since an error message can quote a source URL or header.
 */
export function sanitizeFeedDiagnosticText(value: string, maxLength = maximumFeedDiagnosticLength): string {
  const collapsed = value
    .replace(/[\r\n\t]+/gu, ' ')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/giu, '$1[redacted]@')
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s?#]+)\?[^\s"'<>]+/giu, '$1?[redacted]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/giu, '$1 [redacted]')
    .replace(/\b(authorization|proxy-authorization|set-cookie|cookie)\s*:\s*[^,;}\r\n]+/giu, '$1: [redacted]')
    .replace(/\b(authorization|cookie|set-cookie|token|access_token|refresh_token|id_token|secret|client_secret|password|passwd|apikey|api_key|api-key|x-api-key|access_key|signature|sig)\s*([:=])\s*[^\s,;'"&}]+/giu, '$1$2[redacted]')
    .trim();
  return collapsed.length > maxLength ? `${collapsed.slice(0, maxLength - 3)}...` : collapsed;
}

/** The recorded form of a failed attempt's error: its name, its code when it has one, and its sanitized message. */
function failedAttemptError(error: unknown): string {
  const name = error instanceof Error && error.name ? error.name : typeof error;
  const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return sanitizeFeedDiagnosticText(`${name}${typeof code === 'string' && code ? ` [${code}]` : ''}${message ? `: ${message}` : ''}`);
}

/** The persisted fields of a locked cursor row, without what the store derives (serving generation, pause, time). */
function cursorFields(record: ApplicationFeedCursorRecord): Omit<ApplicationFeedCursorRecord, 'updatedAt' | 'paused'> {
  return { generation: record.generation, phase: record.phase,
    ...(record.cursor === undefined ? {} : { cursor: record.cursor }),
    ...(record.resyncCursor === undefined ? {} : { resyncCursor: record.resyncCursor }),
    ...(record.resyncSince === undefined ? {} : { resyncSince: record.resyncSince }),
    ...(record.resyncDeltasDropped ? { resyncDeltasDropped: true as const } : {}),
    ...(record.resetReason === undefined ? {} : { resetReason: record.resetReason }),
    ...(record.retireGeneration === undefined ? {} : { retireGeneration: record.retireGeneration }),
    ...(record.retireCursor === undefined ? {} : { retireCursor: record.retireCursor }),
    ...(record.automaticResync === undefined ? {} : { automaticResync: record.automaticResync }) };
}

/**
 * Where a new resync's live deltas start. A feed that declares `entity` and `version` follows them from the cursor
 * polling had, whose changes its snapshot cannot undo; a cursor the source refused (a held reset) is not followed, and
 * the resync waits for its snapshot to name since. Other feeds keep the cursor and follow no deltas.
 */
function resyncLiveStart(current: ApplicationFeedCursorRecord, versioned: boolean): Pick<ApplicationFeedCursorRecord, 'cursor' | 'resyncSince'> {
  if (current.resetReason !== undefined || current.cursor === undefined) return {};
  return versioned ? { cursor: current.cursor, resyncSince: current.cursor } : { cursor: current.cursor };
}

/** The automatic recovery that runs now: the row resyncs the generation the recovery started. */
function runningAutomaticResync(record: ApplicationFeedCursorRecord): ApplicationFeedAutomaticResyncRecord | undefined {
  const recovery = record.automaticResync;
  return recovery && record.phase === 'resyncing' && recovery.generation === record.generation ? recovery : undefined;
}

/**
 * The budget's answer for an attempt starting at `at`: its number in the window (a new window once the last one ended),
 * or undefined when the window has no attempt left.
 */
function admitAutomaticAttempt(policy: ApplicationFeedAutomaticResyncPolicy, previous: ApplicationFeedAutomaticResyncRecord | undefined, at: number):
  { readonly attempt: number; readonly windowStartedAt: string } | undefined {
  if (!previous || at >= Date.parse(previous.windowStartedAt) + policy.budget.windowSeconds * 1_000) {
    return { attempt: 1, windowStartedAt: new Date(at).toISOString() };
  }
  return previous.attempt < policy.budget.attempts ? { attempt: previous.attempt + 1, windowStartedAt: previous.windowStartedAt } : undefined;
}

/** The wait after failed attempt `attempt`: the initial backoff, doubled per earlier attempt in the window, capped. */
function automaticRetryDelaySeconds(policy: ApplicationFeedAutomaticResyncPolicy, attempt: number): number {
  return Math.min(policy.backoff.initialSeconds * 2 ** Math.min(attempt - 1, 52), policy.backoff.maximumSeconds);
}

const defaultMaximumPollSeconds = 120;

/** The feed's semantics over any store: the deterministic store in tests, PostgreSQL in workloads. */
export function createApplicationFeedRuntime<TItem extends object>(options: {
  readonly definition: ApplicationFeedDefinition<TItem>;
  readonly store: ApplicationFeedStore;
  readonly now?: () => Date;
  readonly signal?: AbortSignal;
  /** Receives one event per committed page, per source reset and per resync start, completion and failure (the feed worker logs them). */
  readonly log?: (event: ApplicationFeedEvent) => void;
}): ApplicationFeedRuntime {
  const { definition, store } = options;
  const now = options.now ?? (() => new Date());
  const signal = options.signal ?? new AbortController().signal;
  const context = (generation: number, source: ApplicationFeedSource, servingGeneration: number): ApplicationFeedContext => Object.freeze({
    feed: Object.freeze({ id: definition.id, generation, source, servingGeneration }), admission: requireApplicationInvocationAdmission(), signal,
  });

  /**
   * Validates, dedupes and handles one page under the held lock in `generation`, then completes it. Conflicts refuse
   * the page before any handler runs; a throw from `handle` or `page.complete` rolls the whole page back. With `entity`
   * and `version`, an item not newer than what the generation already handled for its entity is skipped.
   */
  async function apply(transaction: ApplicationFeedStoreTransaction, current: ApplicationFeedLockedCursorRecord, source: ApplicationFeedSource,
    action: ApplicationFeedAction, items: readonly unknown[], generation = current.generation) {
    return applyChecked(transaction, current, source, items.map(value => checkedItem(definition, action, value)), generation);
  }

  async function applyChecked(transaction: ApplicationFeedStoreTransaction, current: ApplicationFeedLockedCursorRecord, source: ApplicationFeedSource,
    checked: readonly ReturnType<typeof checkedItem<TItem>>[], generation: number) {
    const pending: { readonly item: TItem; readonly key: string; readonly digest: string }[] = [];
    const seen = new Map<string, string>();
    let duplicates = 0;
    // One read each of the page's handled identities and entity versions, and one write of each after its handlers.
    const recorded = checked.length === 0 ? new Map<string, string>()
      : await transaction.handledDigests(generation, [...new Set(checked.map(({ key }) => key))]);
    const entities = [...new Set(checked.flatMap(({ versioned }) => versioned ? [versioned.entity] : []))];
    const versions = new Map(entities.length === 0 ? [] : await transaction.entityVersions(generation, entities));
    const newest = new Map<string, number>();
    for (const { item, key, versioned } of checked) {
      const digest = `sha256:${sha256Hex(canonicalJsonV1String(item))}`;
      const handled = seen.get(key) ?? recorded.get(key);
      if (handled !== undefined) {
        if (handled !== digest) throw new ApplicationFeedItemConflictError(definition.id, generation, key);
        duplicates += 1;
        continue;
      }
      seen.set(key, digest);
      if (versioned) {
        const applied = versions.get(versioned.entity);
        if (applied !== undefined && versioned.version <= applied) { duplicates += 1; continue; }
        versions.set(versioned.entity, versioned.version);
        newest.set(versioned.entity, versioned.version);
      }
      pending.push({ item, key, digest });
    }
    const page: ApplicationFeedPage<unknown> = Object.freeze({ id: globalThis.crypto.randomUUID(), state: definition.pageState?.() });
    const handlerContext: ApplicationFeedPageContext<unknown> = Object.freeze({ ...context(generation, source, current.servingGeneration), page });
    for (const { item } of pending) await definition.handle(item, handlerContext);
    if (pending.length > 0) await transaction.recordHandled(generation, pending.map(({ key, digest }) => ({ key, digest })));
    if (newest.size > 0) await transaction.recordEntityVersions(generation, [...newest].map(([entity, version]) => ({ entity, version })));
    await definition.pageComplete?.(handlerContext);
    return { handled: pending.length, duplicates };
  }

  async function startGeneration(reason: string): Promise<number | undefined> {
    return store.transaction(definition.id, async (transaction) => {
      const current = await transaction.lock(definition.startFromFeed);
      if (current.paused) return undefined;
      const generation = current.generation + 1;
      await transaction.startGeneration(generation, reason);
      await transaction.saveCursor({ generation, phase: 'resyncing', ...resyncLiveStart(current, definition.entity !== undefined) });
      return generation;
    });
  }

  type Totals = { pages: number; handled: number; duplicates: number };
  const logPage = (action: ApplicationFeedAction, source: 'poll' | 'resync' | 'retire', generation: number, totals: Totals,
    page: { readonly rows: number; readonly handled: number; readonly duplicates: number }, started: number) => {
    options.log?.({ event: 'archimancy.feed.page', feed: definition.id, action, source, generation, pages: totals.pages,
      ...page, ms: Math.max(0, now().getTime() - started) });
  };

  async function pruneHandledOutsideLock(input: ApplicationFeedPruneHandledInput): Promise<void> {
    if (!store.pruneHandled) return;
    try {
      await store.pruneHandled(definition.id, input);
    } catch (error) {
      // Best-effort: retention pruning must never fail or roll back a committed feed page.
      const errorCode = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
      console.error(JSON.stringify({
        event: 'archimancy.feed.pruneFailed',
        feed: definition.id,
        errorName: error instanceof Error ? sanitizeFeedDiagnosticText(error.name || 'Error', 80) : typeof error,
        ...(typeof errorCode === 'string' && errorCode.trim().length > 0 ? { errorCode: sanitizeFeedDiagnosticText(errorCode, 80) } : {}),
        errorMessage: error instanceof Error ? sanitizeFeedDiagnosticText(error.message) : sanitizeFeedDiagnosticText(String(error)),
      }));
    }
  }

  /**
   * Runs the resync of the current generation one committed snapshot page at a time, to `done` or until the
   * request's budget (or `maximumPages`, one for a poll's snapshot turn) is spent; then the cursor row stays `resyncing`
   * and the next poll continues it.
   */
  async function resynchronize(totals: Totals, action: ApplicationFeedAction, maximumPages = definition.resyncBudget.maximumPages): Promise<ApplicationFeedCursorRecord> {
    const deadline = now().getTime() + definition.resyncBudget.maximumSeconds * 1_000;
    for (let pages = 0, last: ApplicationFeedCursorRecord | undefined; ; pages += 1) {
      const started = now().getTime();
      if (last && (pages >= maximumPages || started >= deadline)) return last;
      // The source answers with no transaction open; the page applies only at the position it was asked for.
      const asked = await store.read(definition.id);
      const page = asked && !asked.paused && asked.phase === 'resyncing'
        ? checkedResyncPage(definition, action, await definition.resyncPage({ generation: asked.generation, cursor: asked.resyncCursor, signal }))
        : undefined;
      const outcome = await store.transaction(definition.id, async (transaction) => {
        const current = await transaction.lock(definition.startFromFeed);
        if (current.paused || current.phase !== 'resyncing') return { record: current, finished: true };
        if (!page || current.generation !== asked?.generation || current.resyncCursor !== asked.resyncCursor) {
          return { record: current, finished: false };
        }
        const applied = await apply(transaction, current, 'resync', action, page.items);
        totals.pages += 1; totals.handled += applied.handled; totals.duplicates += applied.duplicates;
        const logged = { generation: current.generation, page: { rows: page.items.length, ...applied } };
        const recovery = runningAutomaticResync(current);
        // The first `since` the snapshot names starts the live deltas, unless they already run or the source reset them:
        // polling follows them from there while it runs.
        const since = current.resyncSince ?? (current.resyncDeltasDropped ? undefined : page.since);
        const liveCursor = current.resyncSince === undefined && since !== undefined ? since : current.cursor;
        if (!page.done) {
          const nextResyncCursor = page.cursor === null ? undefined : page.cursor;
          const next = { generation: current.generation, phase: 'resyncing' as const,
            ...(liveCursor === undefined ? {} : { cursor: liveCursor }), ...(nextResyncCursor === undefined ? {} : { resyncCursor: nextResyncCursor }),
            ...(since === undefined ? {} : { resyncSince: since }),
            ...(current.resyncDeltasDropped ? { resyncDeltasDropped: true as const } : {}),
            ...(recovery ? { automaticResync: recovery } : {}) };
          await transaction.saveCursor(next);
          return { record: next, finished: false, logged };
        }
        await definition.resyncComplete?.({ generation: current.generation }, context(current.generation, 'resync', current.servingGeneration));
        await transaction.completeGeneration(current.generation);
        const pruneInput: ApplicationFeedPruneHandledInput = {
          belowGeneration: current.generation,
          generation: current.generation,
          handledBefore: new Date(now().getTime() - definition.handledRetentionSeconds * 1_000),
        };
        if (!store.pruneHandled) await transaction.pruneHandled(pruneInput);
        // A resync that followed live deltas hands polling where they reached; otherwise its done page names the poll cursor.
        const nextPollCursor = since !== undefined ? liveCursor : page.cursor === null ? undefined : page.cursor;
        // Retirement of older generations starts now; it replaces any unfinished one, since it retires everything older.
        // A completed automatic recovery keeps only what its budget window used, so later resets count against it.
        const next = { generation: current.generation, phase: 'polling' as const, ...(nextPollCursor === undefined ? {} : { cursor: nextPollCursor }),
          ...(definition.resyncRetire ? { retireGeneration: current.generation } : {}),
          ...(recovery ? { automaticResync: { generation: recovery.generation, reason: recovery.reason, attempt: recovery.attempt,
            windowStartedAt: recovery.windowStartedAt } } : {}) };
        await transaction.saveCursor(next);
        return { record: next, finished: true, logged, completed: current.generation, pruneInput };
      });
      if (outcome.pruneInput && store.pruneHandled) await pruneHandledOutsideLock(outcome.pruneInput);
      if (outcome.logged) logPage(action, 'resync', outcome.logged.generation, totals, outcome.logged.page, started);
      if (outcome.completed !== undefined) options.log?.({ event: 'archimancy.feed.resync-completed', feed: definition.id, generation: outcome.completed });
      if (outcome.finished) return outcome.record;
      last = outcome.record;
    }
  }

  const result = (state: ApplicationFeedState, totals: Totals, reset?: ApplicationFeedPollResult['reset']): ApplicationFeedPollResult => Object.freeze({
    generation: state.generation, phase: state.phase, ...(state.cursor === undefined ? {} : { cursor: state.cursor }), ...totals,
    ...(state.phase === 'resyncing' && state.resyncCursor !== undefined ? { resyncCursor: state.resyncCursor } : {}),
    ...(state.paused ? { paused: true as const } : {}),
    ...(reset ? { reset } : {}),
    ...(state.resetRequired ? { resetRequired: state.resetRequired } : {}),
    ...(state.retiring ? { retiring: state.retiring } : {}),
    ...(state.automaticResync ? { automaticResync: state.automaticResync } : {}),
  });

  /**
   * Runs retire steps of the pending retirement, one transaction each, until one returns `done`, the resync budget's
   * pages are spent or `deadline` passes. Nothing runs while paused, while a resync stages a generation, or without one.
   */
  async function retire(action: ApplicationFeedAction, deadline: number): Promise<void> {
    const step = definition.resyncRetire;
    if (!step) return;
    for (let steps = 0; steps < definition.resyncBudget.maximumPages && now().getTime() < deadline; steps += 1) {
      const started = now().getTime();
      const outcome = await store.transaction(definition.id, async (transaction) => {
        const current = await transaction.lock(definition.startFromFeed);
        const generation = current.retireGeneration;
        if (current.paused || current.phase !== 'polling' || generation === undefined) return undefined;
        const page = checkedRetirePage(definition.id, action,
          await step({ generation, cursor: current.retireCursor }, context(current.generation, 'resync', current.servingGeneration)));
        const { retireGeneration: _generation, retireCursor: _cursor, ...rest } = cursorFields(current);
        const cursor = page.cursor === null ? undefined : (page.cursor ?? current.retireCursor);
        await transaction.saveCursor(page.done ? rest : { ...rest, retireGeneration: generation, ...(cursor === undefined ? {} : { retireCursor: cursor }) });
        return { generation, done: page.done };
      });
      if (!outcome) return;
      logPage(action, 'retire', outcome.generation, { pages: steps + 1, handled: 0, duplicates: 0 }, { rows: 0, handled: 0, duplicates: 0 }, started);
      if (outcome.done) return;
    }
  }

  /**
   * The source cannot continue from the current cursor. Without `resync.automatic`, or when its budget has no attempt
   * left, the feed keeps its cursor and holds: re-reading the source is then an operator's call. Otherwise the feed starts
   * the resync generation an operator's `resync()` would, as the window's next attempt.
   */
  async function sourceReset(transaction: ApplicationFeedStoreTransaction, current: ApplicationFeedLockedCursorRecord, reason: string) {
    const policy = definition.automaticResync;
    const at = now().getTime();
    const admitted = policy && admitAutomaticAttempt(policy, current.automaticResync, at);
    if (!admitted) {
      // A spent budget keeps the window's count and names the newest reset.
      await transaction.saveCursor({ ...cursorFields(current), resetReason: reason,
        ...(current.automaticResync ? { automaticResync: { ...current.automaticResync, reason } } : {}) });
      return { kind: 'reset' as const, generation: current.generation, reason };
    }
    const generation = current.generation + 1;
    await transaction.startGeneration(generation, 'automatic');
    // The source refused the cursor: the resync follows no deltas until its snapshot names since.
    await transaction.saveCursor({ generation, phase: 'resyncing', automaticResync: { generation, reason, ...admitted } });
    return { kind: 'reset' as const, generation: current.generation, reason, started: { generation, attempt: admitted.attempt } };
  }

  /**
   * A poll that finds a resync running continues it. An automatic attempt that failed waits for its retry time; then
   * the retry is the window's next attempt, or (when the budget changed since) the feed holds.
   */
  async function continueResync(transaction: ApplicationFeedStoreTransaction, current: ApplicationFeedLockedCursorRecord) {
    const recovery = runningAutomaticResync(current);
    const policy = definition.automaticResync;
    if (!recovery || recovery.nextAttemptAt === undefined) return { kind: 'resync' as const, automatic: recovery !== undefined && policy !== undefined };
    const at = now().getTime();
    if (at < Date.parse(recovery.nextAttemptAt)) return { kind: 'waiting' as const };
    const { nextAttemptAt: _retry, ...rest } = recovery;
    const admitted = policy && admitAutomaticAttempt(policy, recovery, at);
    if (!admitted) {
      await transaction.saveCursor({ ...cursorFields(current), resetReason: recovery.reason, automaticResync: rest });
      return { kind: 'reset' as const, generation: current.generation, reason: recovery.reason };
    }
    await transaction.saveCursor({ ...cursorFields(current), automaticResync: { ...rest, ...admitted } });
    return { kind: 'resync' as const, automatic: true, started: { generation: current.generation, attempt: admitted.attempt } };
  }

  /**
   * Records a failed automatic attempt: what it committed stays, and its retry waits the backoff, or, when the window
   * will have no attempt left for it, the feed holds for an operator. Undefined when the resync moved on meanwhile.
   */
  async function automaticAttemptFailed(error: unknown): Promise<{ readonly failed: ApplicationFeedResyncFailedEvent; readonly held?: string } | undefined> {
    const policy = definition.automaticResync;
    if (!policy) return undefined;
    const failure = failedAttemptError(error);
    return store.transaction(definition.id, async (transaction) => {
      const current = await transaction.lock(definition.startFromFeed);
      const recovery = runningAutomaticResync(current);
      if (current.paused || current.resetReason !== undefined || !recovery || recovery.nextAttemptAt !== undefined) return undefined;
      const retryAt = now().getTime() + automaticRetryDelaySeconds(policy, recovery.attempt) * 1_000;
      const failed = { event: 'archimancy.feed.resync-failed' as const, feed: definition.id, generation: current.generation,
        attempt: recovery.attempt, error: failure };
      if (!admitAutomaticAttempt(policy, recovery, retryAt)) {
        await transaction.saveCursor({ ...cursorFields(current), resetReason: recovery.reason, automaticResync: { ...recovery, error: failure } });
        return { failed, held: recovery.reason };
      }
      const nextAttemptAt = new Date(retryAt).toISOString();
      await transaction.saveCursor({ ...cursorFields(current), automaticResync: { ...recovery, nextAttemptAt, error: failure } });
      return { failed: { ...failed, nextAttemptAt } };
    });
  }

  const logReset = (generation: number, reason: string, outcome: ApplicationFeedResetRequiredEvent['outcome']) =>
    options.log?.({ event: 'archimancy.feed.reset-required', feed: definition.id, generation, reason, outcome });

  async function poll(): Promise<ApplicationFeedPollResult> {
    await store.prepare();
    // A split feed takes its source feed's cursor on first use: create the row before asking the source anything.
    if (definition.startFromFeed !== undefined && !(await store.read(definition.id))) {
      await store.transaction(definition.id, async (transaction) => { await transaction.lock(definition.startFromFeed); });
    }
    const requestStarted = now().getTime();
    const pollDeadline = requestStarted + (definition.maximumPollSeconds ?? defaultMaximumPollSeconds) * 1_000;
    const totals = { pages: 0, handled: 0, duplicates: 0 };
    let reset: ApplicationFeedPollResult['reset'];
    // While a resync whose snapshot named `since` runs, prioritize live deltas while they are catching up
    // (`outcome.more === true`) so backlogs reach the live tail quickly, while still reserving 1 snapshot turn
    // every N live pages (capped at 8, or every page when `maximumPagesPerPoll <= 2`) so an unbounded delta
    // stream never starves the snapshot. Once deltas catch up (`!outcome.more`), the snapshot takes the rest of
    // the request.
    const liveDeltaPagesPerSnapshotTurn = Math.max(1, Math.min(definition.maximumPagesPerPoll - 1, 8));
    const pruneHandledEveryPages = 10;
    let deltasCaughtUp = false;
    let snapshotTurn = false;
    let livePagesSinceSnapshot = 0;
    let pagesSincePrune = 0;
    for (let page = 0; page < definition.maximumPagesPerPoll; page += 1) {
      const started = now().getTime();
      // The source answers with no transaction open; the page applies only at the position it was asked for.
      const asked = await store.read(definition.id);
      const live = asked?.phase === 'resyncing' && asked.resyncSince !== undefined && !deltasCaughtUp && !snapshotTurn;
      const result = asked?.paused || (asked?.phase === 'resyncing' && !live) || asked?.resetReason !== undefined
        ? undefined
        : checkedFetchResult(definition.id, 'poll', await definition.fetch({ cursor: asked?.cursor, signal }));
      const shouldPruneThisPage = result !== undefined && result.kind === 'page' && (
        pagesSincePrune + 1 >= pruneHandledEveryPages
        || !result.more
        || page === definition.maximumPagesPerPoll - 1
        || now().getTime() >= pollDeadline
      );
      const outcome = await store.transaction(definition.id, async (transaction) => {
        const current = await transaction.lock(definition.startFromFeed);
        if (current.paused) return { kind: 'paused' as const };
        if (current.resetReason !== undefined) return { kind: 'held' as const };
        if (current.phase === 'resyncing' && !(live && current.resyncSince !== undefined)) return continueResync(transaction, current);
        if (!result || current.generation !== (asked?.generation ?? 1) || current.cursor !== asked?.cursor) return { kind: 'moved' as const };
        if (result.kind === 'reset') {
          if (current.phase !== 'resyncing') return sourceReset(transaction, current, result.reason);
          // The source reset the deltas a resync follows: it drops them and finishes from its snapshot, never restarting.
          const { cursor: _live, resyncSince: _since, ...rest } = cursorFields(current);
          await transaction.saveCursor({ ...rest, resyncDeltasDropped: true });
          return { kind: 'deltas-dropped' as const, generation: current.generation, reason: result.reason };
        }
        if (current.phase === 'resyncing') {
          // A delta during a resync: handled where reads serve now, then in the generation being staged, which keeps it
          // when the snapshot completes. The staged generation's versions keep older snapshot rows from overwriting it.
          const checked = result.items.map(value => checkedItem(definition, 'poll', value));
          await applyChecked(transaction, current, 'poll', checked, current.servingGeneration);
          const staged = await applyChecked(transaction, current, 'poll', checked, current.generation);
          const pruneInput: ApplicationFeedPruneHandledInput | undefined = shouldPruneThisPage
            ? {
                belowGeneration: current.servingGeneration,
                generation: current.servingGeneration,
                handledBefore: new Date(now().getTime() - definition.handledRetentionSeconds * 1_000),
              }
            : undefined;
          if (pruneInput && !store.pruneHandled) await transaction.pruneHandled(pruneInput);
          const cursor = result.cursor === null ? undefined : (result.cursor ?? current.cursor);
          const { cursor: _previous, ...rest } = cursorFields(current);
          await transaction.saveCursor({ ...rest, ...(cursor === undefined ? {} : { cursor }) });
          return { kind: 'page' as const, ...staged, generation: current.generation, rows: result.items.length, more: result.more, pruneInput };
        }
        const applied = await apply(transaction, current, 'poll', 'poll', result.items);
        const pruneInput: ApplicationFeedPruneHandledInput | undefined = shouldPruneThisPage
          ? {
              belowGeneration: current.generation,
              aboveGeneration: current.generation,
              generation: current.generation,
              handledBefore: new Date(now().getTime() - definition.handledRetentionSeconds * 1_000),
            }
          : undefined;
        if (pruneInput && !store.pruneHandled) await transaction.pruneHandled(pruneInput);
        const cursor = result.cursor === null ? undefined : (result.cursor ?? current.cursor);
        const { cursor: _previous, ...rest } = cursorFields(current);
        await transaction.saveCursor({ ...rest, phase: 'polling', ...(cursor === undefined ? {} : { cursor }) });
        return { kind: 'page' as const, ...applied, generation: current.generation, rows: result.items.length, more: result.more, pruneInput };
      });
      if (outcome.kind === 'page') {
        if (outcome.pruneInput && store.pruneHandled) await pruneHandledOutsideLock(outcome.pruneInput);
        totals.pages += 1; totals.handled += outcome.handled; totals.duplicates += outcome.duplicates;
        pagesSincePrune = outcome.pruneInput ? 0 : pagesSincePrune + 1;
        logPage('poll', 'poll', outcome.generation, totals, { rows: outcome.rows, handled: outcome.handled, duplicates: outcome.duplicates }, started);
        if (now().getTime() >= pollDeadline) break;
        if (!outcome.more) {
          // Caught up with the deltas of a running resync: the snapshot continues next.
          if (live) { deltasCaughtUp = true; continue; }
          break;
        }
        if (live) {
          livePagesSinceSnapshot += 1;
          if (livePagesSinceSnapshot >= liveDeltaPagesPerSnapshotTurn) {
            snapshotTurn = true;
            livePagesSinceSnapshot = 0;
          }
        }
        continue;
      }
      if (outcome.kind === 'moved') continue;
      if (outcome.kind === 'deltas-dropped') {
        logReset(outcome.generation, outcome.reason, 'snapshot-only');
        deltasCaughtUp = true;
        continue;
      }
      if (outcome.kind === 'paused' || outcome.kind === 'held' || outcome.kind === 'waiting') break;
      if (outcome.kind === 'reset') {
        logReset(outcome.generation, outcome.reason, outcome.started ? 'resync' : 'hold');
        if (!outcome.started) break;
        // The automatic attempt's resync runs on the next pass, as an operator's does.
        options.log?.({ event: 'archimancy.feed.resync-started', feed: definition.id, generation: outcome.started.generation, reason: 'automatic',
          attempt: outcome.started.attempt });
        reset = { reason: 'automatic', generation: outcome.started.generation };
        continue;
      }
      if (outcome.started) {
        options.log?.({ event: 'archimancy.feed.resync-started', feed: definition.id, generation: outcome.started.generation, reason: 'automatic',
          attempt: outcome.started.attempt });
        reset = { reason: 'automatic', generation: outcome.started.generation };
      }
      // A resync is running: continue it within its budget, then poll from the cursor it committed.
      let resynced: ApplicationFeedCursorRecord;
      try {
        resynced = await resynchronize(totals, 'poll', snapshotTurn ? 1 : undefined);
      } catch (error) {
        // An automatic attempt's failure is recorded and retried later; a shutdown's abort is not a failed attempt.
        if (!outcome.automatic || signal.aborted) throw error;
        const recorded = await automaticAttemptFailed(error).catch(() => { throw error; });
        if (!recorded) throw error;
        options.log?.(recorded.failed);
        if (recorded.held !== undefined) logReset(recorded.failed.generation, recorded.held, 'hold');
        break;
      }
      const turn = snapshotTurn;
      snapshotTurn = false;
      if (resynced.paused) break;
      // A snapshot turn hands the request back to the deltas; a resync run to its budget ends the request.
      if (turn && now().getTime() < pollDeadline) continue;
      if (resynced.phase === 'resyncing') break;
    }
    // Deltas first: retirement of older generations uses what is left of the request's resync budget.
    await retire('poll', requestStarted + definition.resyncBudget.maximumSeconds * 1_000);
    return result(await read(), totals, reset);
  }

  async function resync(resyncOptions: ApplicationFeedResyncOptions = {}): Promise<ApplicationFeedPollResult> {
    await store.prepare();
    const current = await store.read(definition.id);
    if (current?.paused) return result(await read(), { pages: 0, handled: 0, duplicates: 0 });
    // A requested resync while one is running continues that one, unless the caller restarts it.
    const running = current?.phase === 'resyncing';
    const reason = running ? (resyncOptions.restart === true ? 'restarted' : 'resumed') : 'requested';
    const generation = running && reason === 'resumed' ? await resume(current.generation) : await startGeneration(reason);
    const totals = { pages: 0, handled: 0, duplicates: 0 };
    if (generation === undefined) return result(await read(), totals);
    options.log?.({ event: 'archimancy.feed.resync-started', feed: definition.id, generation, reason });
    await resynchronize(totals, 'resync');
    return result(await read(), totals, { reason, generation });
  }

  /**
   * An operator resuming a running generation runs it now: a hold clears, and an automatic attempt's wait with it. The
   * automatic recovery stays, so a later failure on a poll counts against the same budget.
   */
  async function resume(generation: number): Promise<number | undefined> {
    return store.transaction(definition.id, async (transaction) => {
      const current = await transaction.lock(definition.startFromFeed);
      if (current.paused) return undefined;
      if (current.phase !== 'resyncing' || current.generation !== generation) return current.generation;
      const recovery = runningAutomaticResync(current);
      if (current.resetReason === undefined && recovery?.nextAttemptAt === undefined) return generation;
      const { resetReason: _held, automaticResync: _recovery, ...rest } = cursorFields(current);
      let automaticResync: ApplicationFeedAutomaticResyncRecord | undefined;
      if (recovery) { const { nextAttemptAt: _retry, ...running } = recovery; automaticResync = running; }
      await transaction.saveCursor({ ...rest, ...(automaticResync ? { automaticResync } : {}) });
      return generation;
    });
  }

  async function deliver(items: readonly unknown[]): Promise<ApplicationFeedDeliveryResult> {
    await store.prepare();
    return store.transaction(definition.id, async (transaction) => {
      const current = await transaction.lock(definition.startFromFeed);
      if (current.paused) {
        const admission = requireApplicationInvocationAdmission();
        if (!definition.allowScheduledDeliveriesWhilePaused || admission.operation.transport !== 'schedule'
          || admission.principal.kind !== 'service') throw new ApplicationFeedPausedError();
      }
      if (!Array.isArray(items)) refuseShape(definition.id, 'deliver', 'deliver takes an array of items');
      const applied = await apply(transaction, current, 'webhook', 'deliver', items);
      return Object.freeze({ generation: current.generation, ...applied });
    });
  }

  async function read(): Promise<ApplicationFeedState> {
    const record = await store.read(definition.id);
    return Object.freeze({ id: definition.id, generation: record?.generation ?? 1, servingGeneration: record?.servingGeneration ?? 1,
      phase: record?.phase ?? 'polling',
      ...(record?.paused ? { paused: true as const } : {}),
      ...(record?.resetReason === undefined ? {} : { resetRequired: Object.freeze({ reason: record.resetReason }) }),
      ...(record?.retireGeneration === undefined ? {} : { retiring: Object.freeze({ generation: record.retireGeneration }) }),
      ...(record ? automaticResyncState(record) : {}),
      ...(record?.cursor === undefined ? {} : { cursor: record.cursor }),
      ...(record?.resyncCursor === undefined ? {} : { resyncCursor: record.resyncCursor }),
      ...(record?.updatedAt === undefined ? {} : { updatedAt: record.updatedAt }) });
  }

  /** The recovery a reader sees: while it runs, waits or holds, and while its budget window is open after it completed. */
  function automaticResyncState(record: ApplicationFeedCursorRecord): { readonly automaticResync?: ApplicationFeedAutomaticResyncState } {
    const policy = definition.automaticResync;
    const recovery = record.automaticResync;
    if (!policy || !recovery) return {};
    const windowEndsAt = Date.parse(recovery.windowStartedAt) + policy.budget.windowSeconds * 1_000;
    if (!runningAutomaticResync(record) && record.resetReason === undefined && now().getTime() >= windowEndsAt) return {};
    return { automaticResync: Object.freeze({ reason: recovery.reason, attempt: recovery.attempt, attempts: policy.budget.attempts,
      windowEndsAt: new Date(windowEndsAt).toISOString(),
      ...(recovery.nextAttemptAt === undefined ? {} : { nextAttemptAt: recovery.nextAttemptAt }),
      ...(recovery.error === undefined ? {} : { error: recovery.error }) }) };
  }

  async function cancelResync(): Promise<{ readonly cancelled: boolean; readonly generation: number; readonly phase: ApplicationFeedPhase }> {
    await store.prepare();
    return store.transaction(definition.id, async (transaction) => {
      const current = await transaction.lock(definition.startFromFeed);
      if (current.phase !== 'resyncing') {
        return Object.freeze({ cancelled: false, generation: current.generation, phase: current.phase });
      }
      const {
        resyncCursor: _resyncCursor,
        resyncSince: _resyncSince,
        resyncDeltasDropped: _resyncDeltasDropped,
        automaticResync: _automaticResync,
        resetReason: _resetReason,
        ...rest
      } = cursorFields(current);
      await transaction.saveCursor({
        ...rest,
        generation: current.servingGeneration,
        phase: 'polling',
      });
      return Object.freeze({ cancelled: true, generation: current.servingGeneration, phase: 'polling' as const });
    });
  }

  return Object.freeze({ poll, resync, cancelResync, deliver, state: async () => { await store.prepare(); return read(); } });
}

export interface DeterministicApplicationFeedStore extends ApplicationFeedStore {
  /** Committed rows, for assertions. */
  snapshot(): {
    readonly cursors: Readonly<Record<string, ApplicationFeedCursorRecord>>;
    readonly generations: readonly { readonly feed: string; readonly generation: number; readonly reason: string; readonly completed: boolean }[];
    readonly handled: readonly { readonly feed: string; readonly generation: number; readonly key: string; readonly digest: string; readonly handledAt: string }[];
    readonly versions: readonly { readonly feed: string; readonly generation: number; readonly entity: string; readonly version: number }[];
  };
}

/** An in-memory feed store with the PostgreSQL store's commit and lock semantics: serialized, all-or-nothing transactions. */
export function createDeterministicApplicationFeedStore(options: { readonly now?: () => Date } = {}): DeterministicApplicationFeedStore {
  const now = options.now ?? (() => new Date());
  type Generation = { feed: string; generation: number; reason: string; completed: boolean };
  type Handled = { feed: string; generation: number; key: string; digest: string; handledAt: string };
  type Version = { feed: string; generation: number; entity: string; version: number };
  let cursors = new Map<string, ApplicationFeedCursorRecord>();
  const serving = (feedId: string, rows: readonly Generation[]) =>
    Math.max(1, ...rows.filter(value => value.feed === feedId && value.completed).map(value => value.generation));
  let generations: Generation[] = [];
  let handled: Handled[] = [];
  let versions: Version[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  const pruneRows = (feedId: string, { belowGeneration, aboveGeneration, generation, handledBefore }: ApplicationFeedPruneHandledInput,
    targetHandled: Handled[], targetVersions: Version[]) => ({
    handled: targetHandled.filter(value => value.feed !== feedId
      || (value.generation >= belowGeneration
        && (aboveGeneration === undefined || value.generation <= aboveGeneration)
        && !(value.generation === generation && Date.parse(value.handledAt) < handledBefore.getTime()))),
    versions: targetVersions.filter(value => value.feed !== feedId
      || (value.generation >= belowGeneration && (aboveGeneration === undefined || value.generation <= aboveGeneration))),
  });
  const pruneHandled = (feedId: string, input: ApplicationFeedPruneHandledInput): Promise<void> => {
    const run = queue.then(async () => {
      const pruned = pruneRows(feedId, input, handled, versions);
      handled = pruned.handled;
      versions = pruned.versions;
    });
    queue = run.catch(() => undefined);
    return run;
  };
  const transaction = <T>(feedId: string, work: (transaction: ApplicationFeedStoreTransaction) => Promise<T>): Promise<T> => {
    const run = queue.then(async () => {
      const draft = { cursors: new Map(cursors), generations: generations.map(value => ({ ...value })), handled: handled.map(value => ({ ...value })),
        versions: versions.map(value => ({ ...value })) };
      const result = await work({
        async lock(startFrom) {
          const existing = draft.cursors.get(feedId);
          if (existing) return { ...existing, servingGeneration: serving(feedId, draft.generations) };
          const inherited = startFrom === undefined ? undefined : draft.cursors.get(startFrom);
          const generation = inherited?.generation ?? 1;
          const initial = { generation, phase: 'polling' as const, ...(inherited?.cursor === undefined ? {} : { cursor: inherited.cursor }), updatedAt: now().toISOString() };
          draft.cursors.set(feedId, initial);
          draft.generations.push({ feed: feedId, generation, reason: 'initial', completed: true });
          return { ...initial, servingGeneration: generation };
        },
        async handledDigests(generation, keys) {
          const wanted = new Set(keys);
          return new Map(draft.handled.filter(value => value.feed === feedId && value.generation === generation && wanted.has(value.key))
            .map(value => [value.key, value.digest]));
        },
        async recordHandled(generation, entries) {
          for (const { key, digest } of entries) draft.handled.push({ feed: feedId, generation, key, digest, handledAt: now().toISOString() });
        },
        async entityVersions(generation, entities) {
          const wanted = new Set(entities);
          return new Map(draft.versions.filter(value => value.feed === feedId && value.generation === generation && wanted.has(value.entity))
            .map(value => [value.entity, value.version]));
        },
        async recordEntityVersions(generation, entries) {
          for (const { entity, version } of entries) {
            const existing = draft.versions.find(value => value.feed === feedId && value.generation === generation && value.entity === entity);
            if (!existing) draft.versions.push({ feed: feedId, generation, entity, version });
            else existing.version = Math.max(existing.version, version);
          }
        },
        async saveCursor(record) { draft.cursors.set(feedId, { ...record, updatedAt: now().toISOString() }); },
        async startGeneration(generation, reason) {
          draft.generations = draft.generations.filter(value => !(value.feed === feedId && value.generation === generation && !value.completed));
          draft.handled = draft.handled.filter(value => !(value.feed === feedId && value.generation === generation));
          draft.versions = draft.versions.filter(value => !(value.feed === feedId && value.generation === generation));
          draft.generations.push({ feed: feedId, generation, reason, completed: false });
        },
        async completeGeneration(generation) {
          for (const value of draft.generations) if (value.feed === feedId && value.generation === generation) value.completed = true;
        },
        async pruneHandled(input) {
          const pruned = pruneRows(feedId, input, draft.handled, draft.versions);
          draft.handled = pruned.handled;
          draft.versions = pruned.versions;
        },
      });
      cursors = draft.cursors; generations = draft.generations; handled = draft.handled; versions = draft.versions;
      return result;
    });
    queue = run.catch(() => undefined);
    return run;
  };
  return {
    async prepare() {},
    transaction,
    pruneHandled,
    async read(feedId) {
      await queue;
      const record = cursors.get(feedId);
      return record && { ...record, servingGeneration: serving(feedId, generations) };
    },
    async close() {},
    snapshot() {
      return { cursors: Object.fromEntries(cursors), generations: generations.map(value => ({ ...value })), handled: handled.map(value => ({ ...value })),
        versions: versions.map(value => ({ ...value })) };
    },
  };
}
