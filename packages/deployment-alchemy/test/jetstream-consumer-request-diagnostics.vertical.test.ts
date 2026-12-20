// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import { TimeoutError } from '@nats-io/transport-node';
import { expect, it, vi } from 'vitest';

const seams = vi.hoisted(() => ({ failure: undefined as Error | undefined, frontier: 'request' as 'request' | 'manager', requests: 0, managers: 0 }));
vi.mock('../src/jetstream-stream.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/jetstream-stream.js')>();
  return { ...actual, async withManager(...args: Parameters<typeof actual.withManager>) {
    seams.managers++;
    if (seams.frontier === 'manager') throw seams.failure;
    return Reflect.apply(args[3], undefined, [{ consumers: { info: async () => { seams.requests++; throw seams.failure; } } }]);
  } };
});
vi.mock('alchemy/AlchemyContext', async importOriginal => {
  const original = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists the factory before ordinary imports.
  const layer = await import('effect/Layer');
  return { ...original, AlchemyContextLive: layer.succeed(original.AlchemyContext, { dotAlchemy: 'neutral-consumer-diagnostics', dev: true, adopt: false }) };
});
vi.mock('alchemy/Util/ConfigProvider', () => ({ loadConfigProvider: () => { throw new Error('Neutral diagnostic fixture forbids ambient config'); } }));
import { ApplicationJetStreamConsumer, applicationJetStreamConsumerProvider } from '../src/jetstream-consumer.js';
import { applicationReaggregateFailure } from '../src/application-failure-diagnostics.js';
import { withConfiguredApplicationAlchemyStack } from '../src/application-stack-runtime.js';
import { applicationAlchemyState } from '../src/state.js';

function hasOriginal(value: unknown, original: unknown, seen = new Set<object>()): boolean {
  if (value === original) return true;
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) return value.some(member => hasOriginal(member, original, seen));
  return ['cause', 'error', 'errors', 'failure', 'failures', 'defect', 'reasons'].some(key =>
    hasOriginal(Object.getOwnPropertyDescriptor(value, key)?.value, original, seen));
}

it.each(['request', 'manager'])('carries the %s frontier through the real configured Alchemy consumer provider without retry or message disclosure', async frontier => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-consumer-step-'));
  const original = Object.freeze(new TimeoutError());
  seams.frontier = frontier === 'request' ? 'request' : 'manager'; seams.failure = original; seams.requests = 0; seams.managers = 0;
  const assertCurrent = vi.fn(async () => {});
  const props = { servers: ['nats://127.0.0.1:4222'], stream: 'NEUTRAL_EVENTS', name: 'neutral-command-reader',
    filterSubjects: ['neutral.command.create.>'], ackWaitMs: 30000, maxDeliver: 5, maxAckPending: 8,
    ownershipId: 'sha256:' + 'a'.repeat(64) };
  try {
    let caught: unknown;
    try {
      await withConfiguredApplicationAlchemyStack({ name: 'neutral-consumer-step', stage: 'local', assertCurrent,
        providers: applicationJetStreamConsumerProvider(assertCurrent),
        runtime: { state: applicationAlchemyState({ root }), configuration: ConfigProvider.fromUnknown({}), dev: true } },
        stack => stack.apply(Effect.gen(function* () { return yield* ApplicationJetStreamConsumer('neutral-consumer', props); })));
    } catch (cause) { caught = cause; }
    expect(caught).toBeDefined(); expect(hasOriginal(caught, original)).toBe(true);
    const described = applicationReaggregateFailure([caught], [], 'neutral provider failure');
    expect(described).toMatchObject({ primaryFailure: { code: 'JETSTREAM_CONSUMER_REQUEST_FAILED', resourceId: 'neutral-consumer',
      phase: 'readiness', reason: frontier === 'request' ? 'consumer-info' : 'manager-session', transportFailure: 'timeout' } });
    expect(seams.managers).toBe(1); expect(seams.requests).toBe(frontier === 'request' ? 1 : 0);
    const diagnostic = described && typeof described === 'object' ? Reflect.get(described, 'primaryFailure') : undefined;
    expect(JSON.stringify(diagnostic)).not.toContain('nats://'); expect(JSON.stringify(diagnostic)).not.toContain('stack');
  } finally { seams.failure = undefined; await rm(root, { recursive: true, force: true }); }
});
