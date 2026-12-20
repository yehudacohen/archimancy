import { registerApplicationFailureDiagnostic } from './application-failure-diagnostics.js';
import { ConnectionError, TimeoutError } from '@nats-io/transport-node';
import { digestApplicationDeploymentValue, type ApplicationLocalRuntimeWorkloadContract } from '@archimancy/deployment-contract';
import { randomUUID } from 'node:crypto';
import { AckPolicy, DeliverPolicy, ReplayPolicy, JetStreamApiCodes, JetStreamApiError,
  type ConsumerInfo, type ConsumerConfig, type JetStreamManager } from '@nats-io/jetstream';
import * as Diff from 'alchemy/Diff';
import * as Provider from 'alchemy/Provider';
import { Resource } from 'alchemy/Resource';
import * as Effect from 'effect/Effect';
import { withManager, type JetStreamManagerFailureStep } from './jetstream-stream.js';

type Desired = NonNullable<ApplicationLocalRuntimeWorkloadContract['consumers']>[number];
type Props = Omit<Desired, 'nodeId' | 'workloadIdentity' | 'implementationId' | 'streamNodeId'>;
export interface ApplicationJetStreamConsumerState extends Props { readonly createdAt: string; readonly creationId: string; readonly policyObserved: boolean; }
type State = ApplicationJetStreamConsumerState;
type ConsumerManager = { readonly consumers: Pick<JetStreamManager['consumers'], 'info' | 'add' | 'update' | 'delete'> };
interface Consumer extends Resource<'Archimancy.JetStream.Consumer', Props, State> {}
export const ApplicationJetStreamConsumer = Resource<Consumer>('Archimancy.JetStream.Consumer');
const ownerKey = 'archimancy.io/ownership-id';
const creationKey = 'archimancy.io/creation-id';

function checked(props: Props): Props {
  if (!props.servers.length || props.servers.some(server => {
    const url = new URL(server);
    return url.protocol !== 'nats:' || !url.hostname || !url.port || Boolean(url.username || url.password);
  }) || !/^[A-Za-z0-9_-]+$/u.test(props.stream) || !/^[A-Za-z0-9_-]+$/u.test(props.name)
    || !/^sha256:[a-f0-9]{64}$/u.test(props.ownershipId)
    || !props.filterSubjects.length || new Set(props.filterSubjects).size !== props.filterSubjects.length
    || props.filterSubjects.some(subject => !subject.endsWith('.>') || /[\s*]/u.test(subject))
    || [props.ackWaitMs, props.maxDeliver, props.maxAckPending].some(value => !Number.isSafeInteger(value) || value < 1)
    || !Number.isSafeInteger(props.ackWaitMs * 1_000_000) || props.maxAckPending > 65536) {
    throw new Error('JETSTREAM_CONSUMER_CONFIGURATION_INVALID');
  }
  return structuredClone(props);
}

function configuration(props: Props, creationId: string): ConsumerConfig {
  return { durable_name: props.name, ack_policy: AckPolicy.Explicit,
    deliver_policy: DeliverPolicy.All, replay_policy: ReplayPolicy.Instant,
    ack_wait: props.ackWaitMs * 1_000_000, max_deliver: props.maxDeliver,
    max_ack_pending: props.maxAckPending, filter_subjects: [...props.filterSubjects],
    metadata: { [ownerKey]: props.ownershipId, [creationKey]: creationId } };
}

function assertIdentity(info: ConsumerInfo, props: Props, retained?: State): void {
  if (info.name !== props.name || info.stream_name !== props.stream || !info.created
    || info.config.metadata?.[ownerKey] !== props.ownershipId
    || (retained && (!retained.creationId || info.config.metadata?.[creationKey] !== retained.creationId))) {
    throw new Error('JETSTREAM_CONSUMER_OWNERSHIP_CHANGED');
  }
}

function compatible(info: ConsumerInfo, props: Props): boolean {
  const config = info.config;
  return config.durable_name === props.name && config.ack_policy === AckPolicy.Explicit
    && config.deliver_policy === DeliverPolicy.All && config.replay_policy === ReplayPolicy.Instant
    && config.ack_wait === props.ackWaitMs * 1_000_000 && config.max_deliver === props.maxDeliver
    && config.max_ack_pending === props.maxAckPending
    && JSON.stringify([...(config.filter_subjects ?? (config.filter_subject ? [config.filter_subject] : []))].sort())
      === JSON.stringify([...props.filterSubjects].sort());
}

function absent(cause: unknown): boolean {
  return cause instanceof JetStreamApiError && cause.code === JetStreamApiCodes.ConsumerNotFound;
}

/** @internal Pure lifecycle core, also used by the borrowed provider. */
export async function reconcileJetStreamConsumer(
  manager: ConsumerManager, input: Props, retained?: State,
): Promise<State> {
  const props = checked(input);
  let info: ConsumerInfo;
  try {
    info = await manager.consumers.info(props.stream, props.name);
    assertIdentity(info, props, retained);
    if (!retained) throw new Error('JETSTREAM_CONSUMER_COLD_ADOPTION_REFUSED');
    if (!compatible(info, props)) info = await manager.consumers.update(props.stream, props.name, configuration(props, retained.creationId));
  } catch (cause) {
    if (!absent(cause)) throw cause;
    info = await manager.consumers.add(props.stream, configuration(props, randomUUID()));
  }
  assertIdentity(info, props);
  if (!compatible(info, props)) throw new Error('JETSTREAM_CONSUMER_POLICY_NOT_OBSERVED');
  const creationId = info.config.metadata?.[creationKey];
  if (!creationId) throw new Error('JETSTREAM_CONSUMER_CREATION_ID_MISSING');
  // NATS 2.11 can report a slightly different created timestamp after a
  // durable consumer reload. Persisted metadata is the generation identity;
  // the original timestamp remains diagnostic evidence, not a fake server UID.
  return { ...props, createdAt: retained && creationId === retained.creationId ? retained.createdAt : info.created,
    creationId, policyObserved: true };
}

export async function observeJetStreamConsumer(
  manager: ConsumerManager, input: Props, retained?: State,
): Promise<State | undefined> {
  const props = checked(input);
  let info: ConsumerInfo;
  try { info = await manager.consumers.info(props.stream, props.name); }
  catch (cause) { if (absent(cause)) return undefined; throw cause; }
  assertIdentity(info, props, retained);
  if (!retained) throw new Error('JETSTREAM_CONSUMER_COLD_ADOPTION_REFUSED');
  // Preserve observed identity so a desired policy update is reconciled,
  // rather than mistaking it for a missing consumer.
  return { ...retained, policyObserved: compatible(info, props) };
}

export async function deleteJetStreamConsumer(
  manager: ConsumerManager, props: Props, retained: State,
): Promise<void> {
  const current = await observeJetStreamConsumer(manager, props, retained);
  if (current && !await manager.consumers.delete(props.stream, props.name)) throw new Error('JETSTREAM_CONSUMER_DELETE_UNCONFIRMED');
}

/** @internal Durable generation and policy, independent of NATS reload timestamps. */
export function jetStreamConsumerCustodyDigest({ createdAt: _createdAt, ...state }: State): string {
  return digestApplicationDeploymentValue(state);
}

/** @internal A missing durable or a changed generation refuses before writes. */
export async function observeReopenedJetStreamConsumer(
  manager: ConsumerManager, input: Props, expectedDigest: string | undefined,
): Promise<State> {
  if (!expectedDigest) throw new Error('LOCAL_JETSTREAM_REOPEN_CONSUMER_UNSELECTED');
  const props = checked(input);
  const info = await manager.consumers.info(props.stream, props.name);
  assertIdentity(info, props);
  const creationId = info.config.metadata?.[creationKey];
  if (!creationId || !compatible(info, props)) throw new Error('LOCAL_JETSTREAM_REOPEN_CONSUMER_CHANGED');
  const state = { ...props, createdAt: info.created, creationId, policyObserved: true };
  if (jetStreamConsumerCustodyDigest(state) !== expectedDigest) throw new Error('LOCAL_JETSTREAM_REOPEN_CONSUMER_CHANGED');
  return state;
}

/** @internal Source-owned bounded request frontier, no endpoint/message or retry. */
export type JetStreamConsumerRequestStep = JetStreamManagerFailureStep | 'currentness-before' | 'currentness-after'
  | 'consumer-info' | 'consumer-add' | 'consumer-update' | 'consumer-delete' | 'manager-session';
export interface JetStreamConsumerRequestFailure {
  readonly step: JetStreamConsumerRequestStep;
  readonly elapsedMs: number;
}
/** @internal Register the original exception without mutation; primitive causes remain unclassified. */
export function registerJetStreamConsumerRequestFailure(cause: unknown, resourceId: string,
  phase: 'readiness' | 'retirement', observation: JetStreamConsumerRequestFailure): void {
  registerApplicationFailureDiagnostic(cause, { class: 'Error', code: 'JETSTREAM_CONSUMER_REQUEST_FAILED',
    resourceId: resourceId.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?'), phase,
    reason: observation.step, requestElapsedMs: observation.elapsedMs,
    transportFailure: cause instanceof TimeoutError ? 'timeout' : cause instanceof ConnectionError ? 'connection' : 'unknown' });
}

/** Every consumer API call borrows the same application epoch. */
export function fencedJetStreamConsumers<T extends { readonly consumers: object }>(
  manager: T, assertCurrent: () => Promise<void>,
  observeFailure?: (cause: unknown, observation: JetStreamConsumerRequestFailure) => void,
): T {
  const consumers = new Proxy(manager.consumers, { get(target, key, receiver) {
    const member: unknown = Reflect.get(target, key, receiver);
    if (typeof member !== 'function') return member;
    if (!['info', 'add', 'update', 'delete'].includes(String(key))) return () => { throw new Error('JETSTREAM_BORROWED_SCOPE_API_UNSUPPORTED'); };
    return async (...args: unknown[]) => {
      const step = async <R>(name: JetStreamConsumerRequestStep, action: () => Promise<R>): Promise<R> => {
        const began = performance.now();
        try { return await action(); }
        catch (cause) {
          try { observeFailure?.(cause, Object.freeze({ step: name,
            elapsedMs: Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(performance.now() - began))) })); }
          catch { /* Diagnostic failure cannot replace the exact operation/fence cause. */ }
          throw cause;
        }
      };
      await step('currentness-before', assertCurrent);
      const name: JetStreamConsumerRequestStep = key === 'info' ? 'consumer-info'
        : key === 'add' ? 'consumer-add' : key === 'update' ? 'consumer-update' : 'consumer-delete';
      const result: unknown = await step(name, async () => Reflect.apply(member, target, args));
      await step('currentness-after', assertCurrent);
      return result;
    };
  } });
  return new Proxy(manager, { get(target, key, receiver) {
    return key === 'consumers' ? consumers : Reflect.get(target, key, receiver);
  } });
}

export function applicationJetStreamConsumerProvider(assertCurrent: () => Promise<void>, assertRetirementCurrent = assertCurrent,
  reopenDigests?: ReadonlyMap<string, string>) {
  const run = async <T>(resourceId: string, phase: 'readiness' | 'retirement', props: Props,
    operation: (manager: JetStreamManager) => Promise<T>, readOnly = false): Promise<T> => {
    const began = performance.now();
    const observe = (cause: unknown, observation: JetStreamConsumerRequestFailure) => {
      try { registerJetStreamConsumerRequestFailure(cause, resourceId, phase, observation); }
      catch { /* Reporting grants no authority and cannot replace the original cause. */ }
    };
    const current = phase === 'retirement' || readOnly ? assertRetirementCurrent : assertCurrent;
    try { return await withManager(props.servers, 'archimancy-jetstream-consumer', undefined,
      manager => operation(fencedJetStreamConsumers(manager, current, observe)), current, observe); }
    catch (cause) {
      // Request/fence registration wins if already present. This fallback is
      // used only when no narrower shared transport/request registration exists.
      observe(cause, { step: 'manager-session',
        elapsedMs: Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(performance.now() - began))) });
      throw cause;
    }
  };
  return Provider.succeed(ApplicationJetStreamConsumer, {
    version: 1, stables: ['name', 'stream', 'ownershipId'], list: () => Effect.succeed([]),
    diff: ({ olds, news, output }) => Effect.succeed<Diff.Diff | undefined>(Diff.isResolved(news) && (olds.name !== news.name
      || olds.stream !== news.stream || olds.ownershipId !== news.ownershipId
      || digestApplicationDeploymentValue(olds.servers) !== digestApplicationDeploymentValue(news.servers))
      ? { action: 'replace', deleteFirst: true }
      : output?.policyObserved === false ? { action: 'update' } : undefined),
    read: ({ id, olds, output }) => Effect.tryPromise(() => {
      if (reopenDigests && !output) return Promise.resolve(undefined);
      if (!Diff.isResolved(olds)) throw new Error('JETSTREAM_CONSUMER_RETAINED_INPUT_UNRESOLVED');
      return run(id, 'readiness', olds, manager => observeJetStreamConsumer(manager, olds, output), true);
    }),
    reconcile: ({ id, news, output }) => Effect.tryPromise(() => run(id, 'readiness', news,
      manager => reopenDigests ? observeReopenedJetStreamConsumer(manager, news, reopenDigests.get(id))
        : reconcileJetStreamConsumer(manager, news, output))),
    delete: ({ id, olds, output }) => Effect.tryPromise(() => {
      if (!Diff.isResolved(olds)) throw new Error('JETSTREAM_CONSUMER_RETAINED_INPUT_UNRESOLVED');
      return run(id, 'retirement', olds, manager => deleteJetStreamConsumer(manager, olds, output));
    }),
  });
}
