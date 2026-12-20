import { createApplicationSignalOperation } from '@archimancy/client';
import { describe, expect, it } from 'vitest';

const arbitraryReaderFailures: readonly unknown[] = [
  undefined,
  null,
  false,
  0,
  '',
  Symbol('signal-reader-failure'),
  { kind: 'signal-reader-failure' },
  new Error('signal-reader-failure'),
];

function expectSignalFailure(actual: unknown, expected: unknown): void {
  if (expected instanceof Error) {
    expect(actual).toBe(expected);
    return;
  }
  expect(actual).toBeInstanceOf(Error);
  // typecast: the assertion above establishes the normalized public Error boundary.
  expect((actual as Error & { readonly cause?: unknown }).cause).toBe(expected);
}

describe('browser-safe application signal SSE transport', () => {
  it.each(arbitraryReaderFailures)('normalizes arbitrary reader failures (%#)', async failure => {
    const operation = createApplicationSignalOperation({ id: 'cards.signal.v1', name: 'cards signal', version: 'v1', actions: ['approve'], subscription: 'cards.changed' });
    const subscription = operation.subscribe({ fetch: async () => new Response(new ReadableStream({ start(controller) { controller.error(failure); } }), { status: 200 }) });
    const actual = await subscription[Symbol.asyncIterator]().next().then(() => undefined, error => error);
    expectSignalFailure(actual, failure);
  });

  it('normalizes a revoked reader failure while preserving it as cause', async () => {
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    const operation = createApplicationSignalOperation({ id: 'cards.signal.v1', name: 'cards signal', version: 'v1', actions: ['approve'], subscription: 'cards.changed' });
    const subscription = operation.subscribe({ fetch: async () => new Response(new ReadableStream({ start(controller) { controller.error(revoked.proxy); } }), { status: 200 }) });
    const actual = await subscription[Symbol.asyncIterator]().next().then(() => undefined, error => error);
    expect(actual).toBeInstanceOf(Error);
    // typecast: the assertion above establishes the normalized public Error boundary.
    expect((actual as Error & { readonly cause?: unknown }).cause).toBe(revoked.proxy);
  });
});
