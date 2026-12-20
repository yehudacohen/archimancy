// The authoring declaration of a feed (`application.feed`): it captures the source adapter and handler, infers the
// handler's model transaction and provider bindings, and builds the feed's graph node. Feed semantics, the runtime
// and its store live in `application-feed.ts`, which a generated feed worker loads without this module.

import { requireApplicationInvocationAdmission } from '@archimancy/client';
import type { ApplicationCallableProviderBinding, ApplicationFeedNode } from '@archimancy/core';
import { expandApplicationCallbackDependencies, serializeApplicationCallback } from './application-callback.js';
import {
  type ApplicationFeedAutomaticResyncPolicy, type ApplicationFeedDefinition, type ApplicationFeedHandle, type ApplicationFeedOptions, type ApplicationFeedResyncOptions,
  ApplicationFeedShapeError, applicationFeedResyncOptions, applicationFeedRuntime,
} from './application-feed.js';
import { applicationFeedOperationSymbol } from './application-feed-identity.js';
import { inferApplicationFunctionNativeTransaction } from './application-function-native-transactions.js';
import { applicationProviderGraphNodeId } from './application-identifiers.js';
import { parseApplicationScheduleDuration } from './application-schedule.js';
import { applicationStoreDatabaseQualification } from './application-store-database.js';
import { declaredSchema } from './application-workflow-serialization.js';

const defaultHandledRetention = '7d';
const defaultMaximumPages = 100;
const defaultMaximumResyncDuration = '120s';
const defaultMaximumPollDuration = '120s';
const defaultAutomaticResync = Object.freeze({ initialBackoff: '1m', maximumBackoff: '30m', attempts: 5, window: '1d' });

/** Declares a consumer inbox for an external change feed. Export it from the application entrypoint. */
export function feed<TItem extends object, TPageState = undefined>(id: string, options: ApplicationFeedOptions<TItem, TPageState>): ApplicationFeedHandle<TItem> {
  if (!/^[a-z][a-z0-9.-]*$/u.test(id)) throw new Error(`Application feed ${JSON.stringify(id)} must be a lowercase identifier such as example.items.v1.`);
  for (const [name, value] of [['key', options.key], ['poll.fetch', options.poll?.fetch], ['resync.page', options.resync?.page], ['handle', options.handle]] as const) {
    if (typeof value !== 'function') throw new Error(`Application feed ${id} requires ${name}.`);
  }
  if (options.page !== undefined && (typeof options.page !== 'object' || options.page === null || typeof options.page.complete !== 'function')) {
    throw new Error(`Application feed ${id} page requires complete.`);
  }
  for (const [name, value] of [['resync.complete', options.resync.complete], ['resync.retire', options.resync.retire], ['page.state', options.page?.state],
    ['entity', options.entity], ['version', options.version]] as const) {
    if (value !== undefined && typeof value !== 'function') throw new Error(`Application feed ${id} ${name} must be a function.`);
  }
  if ((options.entity === undefined) !== (options.version === undefined)) throw new Error(`Application feed ${id} declares entity and version together.`);
  if (options.poll.every !== undefined && options.poll.cron !== undefined) throw new Error(`Application feed ${id} polls on every or cron, not both.`);
  if (options.poll.every !== undefined) parseApplicationScheduleDuration(options.poll.every);
  const maximumPagesPerPoll = options.poll.maximumPages ?? defaultMaximumPages;
  if (!Number.isSafeInteger(maximumPagesPerPoll) || maximumPagesPerPoll < 1) throw new Error(`Application feed ${id} poll.maximumPages must be a positive integer.`);
  const maximumPollSeconds = parseApplicationScheduleDuration(options.poll.maximumDuration ?? defaultMaximumPollDuration);
  const startFromFeed = options.poll.startFrom?.definition.id;
  if (startFromFeed === id) throw new Error(`Application feed ${id} poll.startFrom names itself.`);
  const resyncBudget = Object.freeze({ maximumPages: options.resync.maximumPages ?? defaultMaximumPages,
    maximumSeconds: parseApplicationScheduleDuration(options.resync.maximumDuration ?? defaultMaximumResyncDuration) });
  if (!Number.isSafeInteger(resyncBudget.maximumPages) || resyncBudget.maximumPages < 1) throw new Error(`Application feed ${id} resync.maximumPages must be a positive integer.`);
  const automaticResync = applicationFeedAutomaticResyncPolicy(id, options.resync.automatic);
  const definition: ApplicationFeedDefinition<TItem> = Object.freeze({
    id, item: options.item, key: options.key, fetch: options.poll.fetch, resyncPage: options.resync.page,
    ...(options.entity && options.version ? { entity: options.entity, version: options.version } : {}),
    ...(options.resync.complete ? { resyncComplete: options.resync.complete } : {}),
    ...(options.resync.retire ? { resyncRetire: options.resync.retire } : {}),
    // typecast: the runtime hands `handle` and `page.complete` the state this feed's own `page.state` created for the same page.
    handle: options.handle as ApplicationFeedDefinition<TItem>['handle'],
    ...(options.page?.state ? { pageState: options.page.state } : {}),
    // typecast: as for `handle`, the page state comes from this feed's own `page.state`.
    ...(options.page ? { pageComplete: options.page.complete as NonNullable<ApplicationFeedDefinition<TItem>['pageComplete']> } : {}),
    ...(options.allowScheduledDeliveriesWhilePaused ? { allowScheduledDeliveriesWhilePaused: true as const } : {}),
    handledRetentionSeconds: parseApplicationScheduleDuration(options.handledRetention ?? defaultHandledRetention),
    maximumPagesPerPoll, maximumPollSeconds, resyncBudget,
    ...(startFromFeed === undefined ? {} : { startFromFeed }),
    ...(automaticResync === undefined ? {} : { automaticResync }),
  });
  const providerBindings = applicationFeedSourceProviderBindings(id, options);
  // `handle`, `page.complete`, `resync.complete` and `resync.retire` run inside the feed's transaction: their model reads and
  // Model.edit calls are inferred here and hydrated by the generated feed worker, which joins
  // each edit to the page's transaction. The source adapters reach no models. The inference runs
  // when the compiler reads the graph node, after the entrypoint and its modules have registered
  // every model, so a model record captured at import time sees promoted models.
  let graphNode: ApplicationFeedNode | undefined;
  const feedGraphNode = (): ApplicationFeedNode => {
    if (graphNode) return graphNode;
    const transaction = inferApplicationFunctionNativeTransaction(undefined, `Application feed ${id}`,
      expandApplicationCallbackDependencies({ calls: [options.handle, ...transactionalCallbacks(options)] }),
      'feed-item', { modelDeletes: true });
    const injectedIdentifiers = [...new Set((transaction?.modelBindings ?? []).flatMap(({ identifier }) => [identifier, identifier.split('.')[0] ?? identifier]))];
    const serialize = (property: string, callback: (...args: never[]) => unknown, transactional = false) => serializeApplicationCallback({
      registrar: 'feed', argumentIndex: 1, property, label: `Application feed ${id} ${property}`, callback, allowDeferredResolution: true,
      ...(transactional && injectedIdentifiers.length > 0 ? { injectedIdentifiers } : {}),
    });
    graphNode = Object.freeze({
      id: `feed.${id}`, kind: 'feed', name: id, stability: 'stable',
      definition: {
        id, item: declaredSchema(() => options.item, `${id}.item`),
        poll: { ...(options.poll.every ? { every: options.poll.every } : {}), ...(options.poll.cron ? { cron: options.poll.cron } : {}) },
        handledRetentionSeconds: definition.handledRetentionSeconds, maximumPagesPerPoll, maximumPollSeconds, resyncBudget,
        ...(startFromFeed === undefined ? {} : { startFromFeed }),
        ...(automaticResync === undefined ? {} : { automaticResync }),
        ...(definition.allowScheduledDeliveriesWhilePaused ? { allowScheduledDeliveriesWhilePaused: true as const } : {}),
      },
      database: { interface: 'TransactionalDatabase' as const, nodeId: applicationProviderGraphNodeId('TransactionalDatabase', applicationStoreDatabaseQualification(`Application feed ${id}`, options.database)) },
      key: serialize('key', options.key), fetch: serialize('fetch', options.poll.fetch), resyncPage: serialize('page', options.resync.page),
      ...(options.entity && options.version ? { entity: serialize('entity', options.entity), version: serialize('version', options.version) } : {}),
      ...(options.page?.state ? { pageState: serialize('state', options.page.state) } : {}),
      ...(options.page ? { pageComplete: serialize('complete', options.page.complete, true) } : {}),
      ...(options.resync.complete ? { resyncComplete: serialize('complete', options.resync.complete, true) } : {}),
      ...(options.resync.retire ? { resyncRetire: serialize('retire', options.resync.retire, true) } : {}),
      handler: serialize('handle', options.handle, true),
      ...(transaction ? { functionNativeTransaction: transaction } : {}),
      ...(providerBindings.length > 0 ? { providerBindings } : {}),
      functionNative: true,
    });
    return graphNode;
  };
  // Each operation carries its feed identity, so a closure that calls `Feed.poll()` lets the compiler bind the
  // generated runtime's feed client in place of the authoring handle.
  const operation = <T extends (...args: never[]) => unknown>(method: string, value: T): T =>
    Object.defineProperty(value, applicationFeedOperationSymbol, { value: Object.freeze({ feed: id, method }) });
  return Object.freeze({
    kind: 'applicationFeed' as const, definition,
    get graphNode() { return feedGraphNode(); },
    poll: operation('poll', () => { requireApplicationInvocationAdmission(); return applicationFeedRuntime(id).poll(); }),
    resync: operation('resync', (options?: ApplicationFeedResyncOptions) => {
      requireApplicationInvocationAdmission();
      return applicationFeedRuntime(id).resync(applicationFeedResyncOptions(id, options));
    }),
    cancelResync: operation('cancelResync', () => {
      requireApplicationInvocationAdmission();
      return applicationFeedRuntime(id).cancelResync();
    }),
    state: operation('state', () => { requireApplicationInvocationAdmission(); return applicationFeedRuntime(id).state(); }),
    deliver: operation('deliver', (items: readonly unknown[]) => {
      requireApplicationInvocationAdmission();
      if (!Array.isArray(items)) throw new ApplicationFeedShapeError({ feed: id, action: 'deliver', rule: 'deliver takes an array of items' });
      return applicationFeedRuntime(id).deliver(items);
    }),
  });
}

/** `resync.automatic` checked and resolved to seconds, with the documented defaults; undefined when not declared. */
function applicationFeedAutomaticResyncPolicy(id: string, value: unknown): ApplicationFeedAutomaticResyncPolicy | undefined {
  if (value === undefined) return undefined;
  const refuse = (rule: string): never => {
    throw Object.assign(new Error(`Application feed ${id} ${rule}`), { code: 'APPLICATION_FEED_AUTOMATIC_RESYNC_INVALID' });
  };
  const shape = 'resync.automatic takes true or { backoff?: { initial?, maximum? }, budget?: { attempts?, window? } }.';
  const record = (candidate: unknown, keys: readonly string[]): Readonly<Record<string, unknown>> => {
    if (candidate === undefined) return {};
    if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)
      || Object.keys(candidate).some(key => !keys.includes(key))) return refuse(shape);
    return Object.fromEntries(keys.map(key => [key, Reflect.get(candidate, key)]));
  };
  const options = value === true ? {} : record(value, ['backoff', 'budget']);
  const backoff = record(options.backoff, ['initial', 'maximum']);
  const budget = record(options.budget, ['attempts', 'window']);
  const duration = (name: string, candidate: unknown, fallback: string) => {
    if (candidate !== undefined && typeof candidate !== 'string') return refuse(`${name} must be a duration such as 1m.`);
    try { return parseApplicationScheduleDuration(candidate ?? fallback); }
    catch (error) { return refuse(`${name}: ${error instanceof Error ? error.message : String(error)}`); }
  };
  const initialSeconds = duration('resync.automatic.backoff.initial', backoff.initial, defaultAutomaticResync.initialBackoff);
  const maximumSeconds = duration('resync.automatic.backoff.maximum', backoff.maximum, defaultAutomaticResync.maximumBackoff);
  if (initialSeconds > maximumSeconds) refuse('resync.automatic.backoff.initial must not exceed resync.automatic.backoff.maximum.');
  const attempts = budget.attempts ?? defaultAutomaticResync.attempts;
  if (typeof attempts !== 'number' || !Number.isSafeInteger(attempts) || attempts < 1) return refuse('resync.automatic.budget.attempts must be a positive integer.');
  const windowSeconds = duration('resync.automatic.budget.window', budget.window, defaultAutomaticResync.window);
  return Object.freeze({ backoff: Object.freeze({ initialSeconds, maximumSeconds }), budget: Object.freeze({ attempts, windowSeconds }) });
}

/** The callbacks besides `handle` that run inside a feed transaction and may reach models. */
function transactionalCallbacks(options: {
  readonly page?: { readonly complete: unknown };
  readonly resync: { readonly complete?: unknown; readonly retire?: unknown };
}): readonly unknown[] {
  return [options.page?.complete, options.resync.complete, options.resync.retire].filter(callback => callback !== undefined);
}

/**
 * The provider-private operations the source adapter reaches, directly or through module helpers. The generated
 * feed worker constructs the selected private runtime and binds each one, as a route does. The handler, `page`
 * callbacks and `resync.complete` run inside the page's transaction, so a provider call there is refused here.
 */
function applicationFeedSourceProviderBindings(id: string, options: {
  readonly poll: { readonly fetch: unknown };
  readonly resync: { readonly page: unknown; readonly complete?: unknown; readonly retire?: unknown };
  readonly page?: { readonly state?: unknown; readonly complete: unknown };
  readonly handle: unknown;
}): readonly ApplicationCallableProviderBinding[] {
  const operations = (calls: readonly unknown[]) => {
    const captured = expandApplicationCallbackDependencies({ calls }).providerBindings;
    // A provider captured only to reach one of its operations is represented by that operation.
    return captured.filter(binding => binding.operation !== undefined
      || !captured.some(candidate => candidate.operation !== undefined && candidate.provider.nodeId === binding.provider.nodeId));
  };
  const transactional = operations([options.handle, options.page?.state, ...transactionalCallbacks(options)].filter(callback => callback !== undefined))
    .filter(binding => binding.operation !== undefined);
  if (transactional.length > 0) {
    throw Object.assign(new Error(`Application feed ${id} handle, page.state, page.complete, resync.complete or resync.retire calls provider operation ${transactional.map(binding => binding.identifier).sort().join(', ')}. They run inside the page's transaction; reach the source from poll.fetch or resync.page.`), { code: 'APPLICATION_FEED_HANDLER_PROVIDER_OPERATION' });
  }
  const bindings = operations([options.poll.fetch, options.resync.page])
    .filter((binding, index, all) => all.findIndex(candidate => candidate.identifier === binding.identifier
      && candidate.provider.nodeId === binding.provider.nodeId && candidate.operation?.member === binding.operation?.member) === index);
  const unsupported = bindings.filter(binding => !binding.privateRuntime || binding.operation === undefined);
  if (unsupported.length > 0) {
    throw Object.assign(new Error(`Application feed ${id} poll.fetch or resync.page captures provider ${unsupported.map(binding => binding.identifier).sort().join(', ')}, which is not a provider-private operation. Declare the source call with privateProviderOperation(...).`), { code: 'APPLICATION_FEED_PROVIDER_BINDING_UNSUPPORTED' });
  }
  const identifiers = new Map<string, string>();
  for (const binding of bindings) {
    const target = `${binding.provider.nodeId}#${binding.operation?.member ?? ''}`;
    if ((identifiers.get(binding.identifier) ?? target) !== target) {
      throw Object.assign(new Error(`Application feed ${id} source adapter binds ${binding.identifier} to two provider operations. Give each operation its own name.`), { code: 'APPLICATION_FEED_PROVIDER_BINDING_AMBIGUOUS' });
    }
    identifiers.set(binding.identifier, target);
  }
  return Object.freeze([...bindings].sort((left, right) => left.identifier.localeCompare(right.identifier)));
}


