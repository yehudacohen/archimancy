import { isApplicationEventLogRefusal } from '@archimancy/archimancy/event-log-refusal';
import { describe, expect, test } from 'vitest';
import { createRivetEventLogInternal } from '../src/event-log.js';
import { rivetEventStreamProtocol } from '../src/event-stream-actor.js';
import type { RivetClient } from '../src/host.js';
import { isTransientRivetCapacityError, RivetEventLogDescribeTimeoutError } from '../src/transient-capacity.js';

function createFakeRivetAdapters(options: {
  readonly failDescribe?: () => Error | undefined;
  readonly failAppend?: () => Error | undefined;
} = {}) {
  let hostCalls = 0;
  let clientCalls = 0;
  let describeCalls = 0;
  let appendCalls = 0;
  let released = 0;

  const client = {
    applicationEventStream: {
      getOrCreate: () => ({
        async describe() {
          describeCalls += 1;
          const failure = options.failDescribe?.();
          if (failure) throw failure;
          return { protocol: rivetEventStreamProtocol };
        },
        async append() {
          appendCalls += 1;
          const failure = options.failAppend?.();
          if (failure) throw failure;
          return { sequence: appendCalls, duplicate: false, subject: 'events.item.v1.k' };
        },
        async lag() {
          return { pending: 0, latestSequence: appendCalls, acknowledgedSequence: appendCalls };
        },
      }),
    },
    async dispose() {},
  };

  return {
    get hostCalls() { return hostCalls; },
    get clientCalls() { return clientCalls; },
    get describeCalls() { return describeCalls; },
    get appendCalls() { return appendCalls; },
    get released() { return released; },
    adapters: {
      async acquireHost() {
        hostCalls += 1;
        return {
          // typecast: minimal structural stream actor stub for deterministic unit verification.
          client: client as unknown as RivetClient,
          async release() { released += 1; },
        };
      },
      acquireClient() {
        clientCalls += 1;
        return {
          // typecast: minimal structural stream actor stub for deterministic unit verification.
          client: client as unknown as RivetClient,
          async release() { released += 1; },
        };
      },
    },
  };
}

describe('Rivet event-log publisher client mode & readiness caching', () => {
  test('uses client-only connection in multi-pod client mode (zero events envoy host) and host mode by default', async () => {
    const clientFake = createFakeRivetAdapters();
    const clientPublisher = createRivetEventLogInternal(
      { endpoint: 'http://rivet.internal:6420', stream: 'events', mode: 'client' },
      clientFake.adapters,
    );
    await clientPublisher.verify();
    expect(clientFake.hostCalls).toBe(0);
    expect(clientFake.clientCalls).toBe(1);
    expect(clientFake.describeCalls).toBe(1);
    await clientPublisher.drain();
    expect(clientFake.released).toBe(1);

    const hostFake = createFakeRivetAdapters();
    const hostPublisher = createRivetEventLogInternal(
      { endpoint: 'http://127.0.0.1:6420', stream: 'events' },
      hostFake.adapters,
    );
    await hostPublisher.verify();
    expect(hostFake.hostCalls).toBe(1);
    expect(hostFake.clientCalls).toBe(0);
    expect(hostFake.describeCalls).toBe(1);
    await hostPublisher.drain();
    expect(hostFake.released).toBe(1);
  });

  test('caches verify() within TTL, deduplicates concurrent probes, uses /health on client refresh, and re-probes /health after a publish failure', async () => {
    let clockMs = 10_000;
    let healthCalls = 0;
    let healthStatus = 200;
    let shouldFailAppend = false;

    const fake = createFakeRivetAdapters({
      failAppend: () => (shouldFailAppend ? new Error('depot request_deadline_exceeded') : undefined),
    });
    const publisher = createRivetEventLogInternal(
      {
        endpoint: 'http://rivet.internal:6420',
        stream: 'events',
        mode: 'client',
        verifyCacheTtlMs: 30_000,
        now: () => clockMs,
        random: () => 0,
        // typecast: minimal fetch stub returning a standard Response for /health probe verification.
        fetch: (async (url) => {
          healthCalls += 1;
          expect(String(url)).toBe('http://rivet.internal:6420/health');
          return new Response(healthStatus === 200 ? 'ok' : 'overloaded', { status: healthStatus });
        }) as typeof globalThis.fetch,
      },
      fake.adapters,
    );

    // Concurrent startup probes deduplicate into a single describe() RPC.
    await Promise.all([publisher.verify(), publisher.verify(), publisher.verify()]);
    expect(fake.describeCalls).toBe(1);
    expect(healthCalls).toBe(0);

    // Repeated 5s Kubernetes /ready probes within the 30s TTL issue zero RPCs.
    for (let step = 0; step < 5; step += 1) {
      clockMs += 5_000;
      await publisher.verify();
    }
    expect(fake.describeCalls).toBe(1);
    expect(healthCalls).toBe(0);

    // Once TTL expires in client mode, refresh uses lightweight /health (not depot describe()).
    clockMs += 6_000;
    await publisher.verify();
    expect(fake.describeCalls).toBe(1);
    expect(healthCalls).toBe(1);

    // Unhealthy /health fails closed immediately and invalidates cached readiness.
    clockMs += 31_000;
    healthStatus = 503;
    await expect(publisher.verify()).rejects.toThrow(/returned HTTP 503/u);
    expect(healthCalls).toBe(2);

    // Recovery after failure re-runs full describe() protocol verification.
    healthStatus = 200;
    await publisher.verify();
    expect(fake.describeCalls).toBe(2);

    // A transport error during publish() expires readiness so the next probe re-verifies immediately,
    // through /health: the stream protocol is already known, so storage is not asked to describe() again.
    shouldFailAppend = true;
    await expect(
      publisher.publish({
        id: 'msg-1',
        contract: { name: 'item.changed', version: 'v1' },
        payload: { id: '1' },
        recordedAt: '2026-12-04T00:00:00.000Z',
      }),
    ).rejects.toThrow(/request_deadline_exceeded/u);
    shouldFailAppend = false;
    await publisher.verify();
    expect(fake.describeCalls).toBe(2);
    expect(healthCalls).toBe(3);

    await publisher.drain();
  });

  test('jitters readiness cache TTL across concurrent pods so expiry never synchronizes', async () => {
    const expiredAt: number[] = [];
    for (let pod = 0; pod < 25; pod += 1) {
      let clockMs = 0;
      const fake = createFakeRivetAdapters();
      const publisher = createRivetEventLogInternal(
        {
          endpoint: 'http://rivet.internal:6420',
          stream: 'events',
          mode: 'client',
          verifyCacheTtlMs: 30_000,
          now: () => clockMs,
          random: () => pod / 25,
          fetch: async () => new Response('ok', { status: 200 }),
        },
        fake.adapters,
      );
      await publisher.verify();
      // Step in 500ms increments until cache expires (when /health is triggered or TTL elapses).
      clockMs = 30_000 + Math.round((30_000 * 0.25 * pod) / 25);
      await publisher.verify();
      expiredAt.push(clockMs);
      await publisher.drain();
    }
    expect(new Set(expiredAt).size).toBe(25);
    expect(Math.min(...expiredAt)).toBe(30_000);
    expect(Math.max(...expiredAt)).toBeLessThanOrEqual(37_500);
  });

  test('validates mode and verifyCacheTtlMs options', () => {
    const fake = createFakeRivetAdapters();
    expect(() =>
      createRivetEventLogInternal(
        {
          endpoint: 'http://rivet.internal:6420',
          stream: 'events',
          // typecast: verify runtime guard against invalid mode values.
          mode: 'invalid' as 'host',
        },
        fake.adapters,
      ),
    ).toThrow(/must be 'host' or 'client'/u);
    expect(() =>
      createRivetEventLogInternal(
        { endpoint: 'http://rivet.internal:6420', stream: 'events', verifyCacheTtlMs: -1 },
        fake.adapters,
      ),
    ).toThrow(/non-negative safe integer/u);
    expect(() =>
      createRivetEventLogInternal(
        { endpoint: 'http://rivet.internal:6420', stream: 'events', describeTimeoutMs: 0 },
        fake.adapters,
      ),
    ).toThrow(/positive safe integer/u);
  });

  test('bounds hung describe() RPCs by describeTimeoutMs, clears inFlightVerify, and recovers cleanly', async () => {
    let hangFirst = true;
    let rejectHungDescribe: ((error: Error) => void) | undefined;
    let describeCalls = 0;

    const client = {
      applicationEventStream: {
        getOrCreate: () => ({
          describe() {
            describeCalls += 1;
            if (hangFirst) {
              hangFirst = false;
              return new Promise<{ protocol: string }>((_resolve, reject) => {
                rejectHungDescribe = reject;
              });
            }
            return Promise.resolve({ protocol: rivetEventStreamProtocol });
          },
          append: async () => ({ sequence: 1, duplicate: false, subject: 'events.item.v1.k' }),
          lag: async () => ({ pending: 0, latestSequence: 0, acknowledgedSequence: 0 }),
        }),
      },
      async dispose() {},
    };

    const publisher = createRivetEventLogInternal(
      {
        endpoint: 'http://rivet.internal:6420',
        stream: 'events',
        mode: 'client',
        describeTimeoutMs: 25,
      },
      {
        acquireHost: async () => ({
          // typecast: minimal structural stream actor stub for deterministic timeout verification.
          client: client as unknown as RivetClient,
          async release() {},
        }),
        acquireClient: () => ({
          // typecast: minimal structural stream actor stub for deterministic timeout verification.
          client: client as unknown as RivetClient,
          async release() {},
        }),
      },
    );

    const timedOut = await publisher.verify().then(() => undefined, (error: unknown) => error);
    expect(timedOut).toBeInstanceOf(RivetEventLogDescribeTimeoutError);
    expect(timedOut instanceof Error ? timedOut.message : '').toMatch(/^archimancy-eventlog-describe-timeout: /u);
    expect(isTransientRivetCapacityError(timedOut)).toBe(true);
    expect(describeCalls).toBe(1);

    // Late rejection from the timed-out describe() promise must not trigger an unhandledRejection.
    rejectHungDescribe?.(new Error('late socket reset'));
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Next verify() starts a fresh describe() and recovers cleanly once the engine responds.
    await expect(publisher.verify()).resolves.toBeUndefined();
    expect(describeCalls).toBe(2);

    await publisher.drain();
  });
  test('a failed publish expires readiness without repeating describe(): the next client-mode verify is a /health probe', async () => {
    let healthCalls = 0;
    let failAppend = false;
    const fake = createFakeRivetAdapters({
      failAppend: () => (failAppend ? new Error('overloaded: The storage host refused the command (command_capacity); retry after 100 ms.') : undefined),
    });
    const publisher = createRivetEventLogInternal(
      {
        endpoint: 'http://rivet.internal:6420',
        stream: 'events',
        mode: 'client',
        fetch: async () => {
          healthCalls += 1;
          return new Response('ok', { status: 200 });
        },
      },
      fake.adapters,
    );

    await publisher.verify();
    expect(fake.describeCalls).toBe(1);

    failAppend = true;
    await expect(publisher.publish({
      id: 'msg-overloaded',
      contract: { name: 'item.changed', version: 'v1' },
      payload: { id: '1' },
      recordedAt: '2026-12-04T00:00:00.000Z',
    })).rejects.toThrow(/command_capacity/u);
    failAppend = false;

    // Readiness was expired (the probe runs again at once) but the stream protocol stays known.
    await publisher.verify();
    expect(healthCalls).toBe(1);
    expect(fake.describeCalls).toBe(1);

    await publisher.drain();
  });

  test('reports a Rivet error that can never succeed as a permanent refusal and keeps retryable ones transient', async () => {
    let failure: Error | undefined;
    const fake = createFakeRivetAdapters({ failAppend: () => failure });
    const publisher = createRivetEventLogInternal({ endpoint: 'http://127.0.0.1:6420', stream: 'events' }, fake.adapters);
    const envelope = { id: 'msg-1', contract: { name: 'item.changed', version: 'v1' }, payload: { id: '1' }, recordedAt: '2026-12-11T00:00:00.000Z' };
    // The shape a Rivet client rebuilds from an HTTP error response: the status, and no actor-side `public` flag.
    const rivetError = (group: string, code: string, statusCode: number, message: string) =>
      Object.assign(new Error(message), { group, code, statusCode, public: false });

    failure = rivetError('message', 'incoming_too_long', 413, 'Incoming message too long.');
    const refused = await publisher.publish(envelope).then(() => undefined, (error: unknown) => error);
    expect(isApplicationEventLogRefusal(refused)).toBe(true);
    expect(refused).toMatchObject({ code: 'archimancy-eventlog-message-refused', retryable: false });
    expect(refused instanceof Error ? refused.message : '').toContain('message.incoming_too_long: Incoming message too long.');

    failure = rivetError('user', 'invalid_append', 400, 'Event append requires a message id.');
    await expect(publisher.publish(envelope)).rejects.toMatchObject({ code: 'archimancy-eventlog-message-refused' });

    failure = rivetError('auth', 'forbidden', 403, 'Forbidden.');
    await expect(publisher.publish(envelope)).rejects.toMatchObject({ code: 'archimancy-eventlog-message-refused' });

    for (const transient of [
      rivetError('guard', 'service_unavailable', 503, 'Service unavailable.'),
      rivetError('guard', 'request_timeout', 408, 'Request timed out.'),
      rivetError('namespace', 'not_found', 400, 'Namespace not found.'),
      rivetError('namespace', 'not_found', 404, 'Namespace not found.'),
      rivetError('pool', 'not_found', 400, 'Pool not found.'),
      rivetError('actor', 'not_found', 400, 'Actor not found.'),
      rivetError('actor', 'not_found', 404, 'Actor not found.'),
      rivetError('actor', 'run_handler_unavailable', 409, 'Run handler unavailable.'),
      rivetError('actor', 'state_transaction_conflict', 409, 'State transaction conflict.'),
      rivetError('runner', 'not_found', 400, 'Runner not found.'),
      rivetError('runner_config', 'not_found', 400, 'Runner config not found.'),
      rivetError('guard', 'rate_limited', 429, 'Too many requests.'),
      Object.assign(new Error('wrapped'), { cause: rivetError('namespace', 'not_found', 400, 'Namespace not found.') }),
      Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
      new Error('stream actor crashed'),
    ]) {
      failure = transient;
      const error = await publisher.publish(envelope).then(() => undefined, (cause: unknown) => cause);
      expect(error).toBe(transient);
      expect(isApplicationEventLogRefusal(error)).toBe(false);
    }

    // Cyclic cause chain terminates without looping.
    const cyclic = new Error('cyclic failure');
    Object.defineProperty(cyclic, 'cause', { value: cyclic, configurable: true });
    failure = cyclic;
    const cyclicError = await publisher.publish(envelope).then(() => undefined, (cause: unknown) => cause);
    expect(cyclicError).toBe(cyclic);
    expect(isApplicationEventLogRefusal(cyclicError)).toBe(false);

    await publisher.drain();
  });
});
