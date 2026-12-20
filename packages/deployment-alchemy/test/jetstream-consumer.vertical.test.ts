import { TimeoutError } from '@nats-io/transport-node';
import { applicationReaggregateFailure } from '../src/application-failure-diagnostics.js';
import { AckPolicy, DeliverPolicy, ReplayPolicy, JetStreamApiCodes, JetStreamApiError,
  type ConsumerInfo, type ConsumerConfig } from '@nats-io/jetstream';
import { expect, it, vi } from 'vitest';
import { reconcileJetStreamConsumer, observeJetStreamConsumer, deleteJetStreamConsumer, observeReopenedJetStreamConsumer, jetStreamConsumerCustodyDigest,
  fencedJetStreamConsumers, registerJetStreamConsumerRequestFailure } from '../src/jetstream-consumer.js';

const props = { servers: ['nats://127.0.0.1:4222'], stream: 'EVENTS', name: 'record-commands',
  filterSubjects: ['app.commands.record-create.v1.>'], ackWaitMs: 30000,
  maxDeliver: 5, maxAckPending: 8, ownershipId: `sha256:${'a'.repeat(64)}` };
function fixture() {
  let live: ConsumerInfo | undefined;
  let createdAt = '2026-10-07T00:00:00Z';
  const missing = () => new JetStreamApiError({ code: 404,
    err_code: JetStreamApiCodes.ConsumerNotFound, description: 'missing consumer' });
  const info = (config: ConsumerConfig): ConsumerInfo => ({
    name: props.name, stream_name: props.stream, config, created: createdAt,
    delivered: { consumer_seq: 0, stream_seq: 0, last_active: 0 },
    ack_floor: { consumer_seq: 0, stream_seq: 0, last_active: 0 },
    num_ack_pending: 0, num_redelivered: 0, num_waiting: 0, num_pending: 0, push_bound: false, pause_remaining: 0,
  });
  const manager = { consumers: {
    info: vi.fn(async () => { if (!live) throw missing(); return live; }),
    add: vi.fn(async (_stream: string, config: Partial<ConsumerConfig>) => {
      live = info({ ack_policy: AckPolicy.Explicit, deliver_policy: DeliverPolicy.All,
        replay_policy: ReplayPolicy.Instant, ...config }); return live;
    }),
    update: vi.fn(async (_stream: string, _name: string, config: Partial<ConsumerConfig>) => {
      if (!live) throw missing(); live = { ...live, config: { ...live.config, ...config } }; return live;
    }),
    delete: vi.fn(async () => { live = undefined; return true; }),
  } };
  return { manager, get live() { return live; }, replace(value: ConsumerInfo | undefined) { live = value; },
    clock(value: string) { createdAt = value; } };
}

it('creates the exact durable pull policy and resumes its owned creation identity', async () => {
  const f = fixture();
  const first = await reconcileJetStreamConsumer(f.manager, props);
  expect(first).toMatchObject({ ...props, policyObserved: true });
  expect(f.live?.config).toMatchObject({ durable_name: props.name, ack_policy: 'explicit',
    deliver_policy: 'all', replay_policy: 'instant', ack_wait: 30000000000,
    max_deliver: 5, max_ack_pending: 8, filter_subjects: props.filterSubjects });
  expect(await observeJetStreamConsumer(f.manager, props, first)).toEqual(first);
  expect(await reconcileJetStreamConsumer(f.manager, props, first)).toEqual(first);
  expect(f.manager.consumers.add).toHaveBeenCalledOnce();
  expect(f.manager.consumers.update).not.toHaveBeenCalled();
});

it('updates policy in place without resetting the durable creation identity', async () => {
  const f = fixture(), first = await reconcileJetStreamConsumer(f.manager, props);
  const desired = { ...props, maxAckPending: 16 };
  expect(await observeJetStreamConsumer(f.manager, desired, first)).toMatchObject({ policyObserved: false });
  expect(await reconcileJetStreamConsumer(f.manager, desired, first)).toMatchObject({ maxAckPending: 16, createdAt: first.createdAt });
  expect(f.manager.consumers.update).toHaveBeenCalledOnce();
  expect(f.manager.consumers.delete).not.toHaveBeenCalled();
});

it('refuses cold adoption, foreign ownership and replaced identities before destructive effects', async () => {
  const f = fixture(), first = await reconcileJetStreamConsumer(f.manager, props);
  await expect(reconcileJetStreamConsumer(f.manager, props)).rejects.toThrow('COLD_ADOPTION');
  if (!f.live) throw new Error('Missing fixture consumer');
  f.replace({ ...f.live, config: { ...f.live.config, metadata: {
    ...f.live.config.metadata, 'archimancy.io/creation-id': 'replacement' } } });
  await expect(deleteJetStreamConsumer(f.manager, props, first)).rejects.toThrow('OWNERSHIP_CHANGED');
  if (!f.live) throw new Error('Missing fixture consumer');
  f.replace({ ...f.live, config: { ...f.live.config, metadata: {} } });
  await expect(reconcileJetStreamConsumer(f.manager, props, first)).rejects.toThrow('OWNERSHIP_CHANGED');
  expect(f.manager.consumers.delete).not.toHaveBeenCalled();
  expect(f.manager.consumers.update).not.toHaveBeenCalled();
});

it('deletes only the retained consumer and treats real typed absence as success', async () => {
  const f = fixture(), first = await reconcileJetStreamConsumer(f.manager, props);
  await deleteJetStreamConsumer(f.manager, props, first);
  await deleteJetStreamConsumer(f.manager, props, first);
  expect(f.manager.consumers.delete).toHaveBeenCalledOnce();
  expect(await observeJetStreamConsumer(f.manager, props, first)).toBeUndefined();
});

it('preserves the durable generation through a NATS created-time reload adjustment', async () => {
  const f = fixture(), first = await reconcileJetStreamConsumer(f.manager, props);
  if (!f.live) throw new Error('Missing fixture consumer');
  f.replace({ ...f.live, created: '2026-10-07T00:00:00.0005Z' });
  expect(await observeJetStreamConsumer(f.manager, props, first)).toEqual(first);
  expect(await reconcileJetStreamConsumer(f.manager, { ...props, maxAckPending: 16 }, first))
    .toMatchObject({ creationId: first.creationId, createdAt: first.createdAt });
  expect(f.live?.config.metadata?.['archimancy.io/creation-id']).toBe(first.creationId);
  await deleteJetStreamConsumer(f.manager, props, first);
});

it('reopens the same durable generation without creating, updating or resetting its acknowledgement position', async () => {
  const f = fixture(), first = await reconcileJetStreamConsumer(f.manager, props);
  if (!f.live) throw new Error('Missing fixture consumer');
  const retained = { ...f.live, created: '2026-10-07T00:00:00.0005Z',
    ack_floor: { consumer_seq: 8, stream_seq: 17, last_active: 0 } };
  f.replace(retained);
  const digest = jetStreamConsumerCustodyDigest(first);
  await expect(observeReopenedJetStreamConsumer(f.manager, props, digest)).resolves.toMatchObject({ creationId: first.creationId });
  expect(f.live?.ack_floor.stream_seq).toBe(17);
  await expect(observeReopenedJetStreamConsumer(f.manager, { ...props, maxAckPending: 16 }, digest))
    .rejects.toThrow('LOCAL_JETSTREAM_REOPEN_CONSUMER_CHANGED');
  f.replace({ ...retained, config: { ...retained.config, metadata: {
    ...retained.config.metadata, 'archimancy.io/creation-id': 'replacement',
  } } });
  await expect(observeReopenedJetStreamConsumer(f.manager, props, digest)).rejects.toThrow('LOCAL_JETSTREAM_REOPEN_CONSUMER_CHANGED');
  f.replace(undefined);
  await expect(observeReopenedJetStreamConsumer(f.manager, props, digest)).rejects.toBeInstanceOf(JetStreamApiError);
  expect(f.manager.consumers.add).toHaveBeenCalledOnce();
  expect(f.manager.consumers.update).not.toHaveBeenCalled();
  expect(f.manager.consumers.delete).not.toHaveBeenCalled();
});

it('records a new generation and timestamp when an owned consumer is genuinely absent', async () => {
  const f = fixture(), first = await reconcileJetStreamConsumer(f.manager, props);
  f.replace(undefined);
  f.clock('2026-10-08T00:00:00Z');
  const recreated = await reconcileJetStreamConsumer(f.manager, props, first);
  expect(recreated.creationId).not.toBe(first.creationId);
  expect(recreated.createdAt).toBe('2026-10-08T00:00:00Z');
  expect(recreated.policyObserved).toBe(true);
});

it('fails closed for inspection errors and invalid configuration', async () => {
  const f = fixture();
  f.manager.consumers.info.mockRejectedValue(new Error('inert authorization denied'));
  await expect(reconcileJetStreamConsumer(f.manager, props)).rejects.toThrow('authorization denied');
  await expect(reconcileJetStreamConsumer(f.manager, { ...props, ackWaitMs: 0 })).rejects.toThrow('CONFIGURATION_INVALID');
  expect(f.manager.consumers.add).not.toHaveBeenCalled();
});

it('fences every consumer call and refuses unsupported synchronous iterators', async () => {
  const f = fixture();
  const current = vi.fn(async () => {});
  const list = vi.fn(() => ({ iterator: true }));
  const fenced = fencedJetStreamConsumers({ consumers: { ...f.manager.consumers, list } }, current);
  await expect(fenced.consumers.info()).rejects.toBeInstanceOf(JetStreamApiError);
  expect(current).toHaveBeenCalledOnce();
  current.mockRejectedValue(new Error('inert epoch lost'));
  await expect(fenced.consumers.delete()).rejects.toThrow('epoch lost');
  expect(f.manager.consumers.delete).not.toHaveBeenCalled();
  expect(() => fenced.consumers.list()).toThrow('API_UNSUPPORTED');
  expect(list).not.toHaveBeenCalled();
});


const consumerRequestMethods: readonly ('info' | 'add' | 'update' | 'delete')[] = ['info', 'add', 'update', 'delete'];
it.each(consumerRequestMethods)('names the exact consumer %s request without altering its original timeout or replaying it', async method => {
  const cause = Object.freeze(new TimeoutError()), other = new Error('neutral-second-origin');
  const request = vi.fn(async () => { throw cause; }), current = vi.fn(async () => {});
  const source = { consumers: { info: request, add: request, update: request, delete: request } };
  const manager = fencedJetStreamConsumers(source, current, (failure, observation) =>
    registerJetStreamConsumerRequestFailure(failure, 'neutral.consumer\nprivate-url', method === 'delete' ? 'retirement' : 'readiness', observation));
  await expect(manager.consumers[method]()).rejects.toBe(cause);
  expect(request).toHaveBeenCalledOnce(); expect(current).toHaveBeenCalledOnce();
  const grouped = applicationReaggregateFailure([cause, other], [], 'neutral consumer operation failed');
  expect(grouped).toMatchObject({ operationFailures: [expect.objectContaining({ code: 'JETSTREAM_CONSUMER_REQUEST_FAILED',
    resourceId: 'neutral.consumer?private-url', reason: 'consumer-' + method, transportFailure: 'timeout' }), { class: 'Error' }] });
  const diagnostics: unknown = grouped && typeof grouped === 'object' ? Reflect.get(grouped, 'operationFailures') : undefined;
  expect(JSON.stringify(diagnostics)).not.toContain('stack');
  expect(JSON.stringify(diagnostics)).not.toContain('nats://');
});

it.each(['before', 'after'])('preserves the exact %s currentness failure and does not retry an uncertain consumer effect', async frontier => {
  const cause = new Error('neutral-currentness-lost'), request = vi.fn(async () => 'observed'); let count = 0;
  const current = vi.fn(async () => { if (++count === (frontier === 'before' ? 1 : 2)) throw cause; });
  const observed = vi.fn(); const manager = fencedJetStreamConsumers({ consumers: { info: request } }, current, observed);
  await expect(manager.consumers.info()).rejects.toBe(cause);
  expect(request).toHaveBeenCalledTimes(frontier === 'before' ? 0 : 1);
  expect(observed).toHaveBeenCalledOnce(); expect(observed).toHaveBeenCalledWith(cause,
    expect.objectContaining({ step: 'currentness-' + frontier, elapsedMs: expect.any(Number) }));
});

it('isolates a failing observer and keeps manager-session as a bounded aggregate classification', async () => {
  const cause = new Error('neutral request failure'), current = vi.fn(async () => {});
  const manager = fencedJetStreamConsumers({ consumers: { info: async () => { throw cause; } } }, current,
    () => { throw new Error('neutral diagnostic observer failed'); });
  await expect(manager.consumers.info()).rejects.toBe(cause);
  const transport = new TimeoutError();
  registerJetStreamConsumerRequestFailure(transport, 'neutral.consumer', 'readiness', { step: 'manager-session', elapsedMs: 17 });
  expect(applicationReaggregateFailure([transport, new Error('neutral-secondary')], [], 'neutral session failure'))
    .toMatchObject({ primaryFailure: { code: 'JETSTREAM_CONSUMER_REQUEST_FAILED', reason: 'manager-session', requestElapsedMs: 17, transportFailure: 'timeout' } });
});
