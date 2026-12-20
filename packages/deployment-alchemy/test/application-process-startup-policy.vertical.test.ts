import { expect, it } from 'vitest';
import { applicationProcessStartupBounds, resolveApplicationProcessStartupHostPolicy } from '../src/application-process-startup-policy.js';
it('captures only a finite data-only host policy and derives capped batches from admitted cardinality', () => {
  const input = { maximumConcurrentStarts: 3, maximumStartupTimeoutMs: 120_000, maximumQueueWaitMs: 300_000 };
  const policy = resolveApplicationProcessStartupHostPolicy(input); input.maximumConcurrentStarts = 1;
  expect(Object.isFrozen(policy)).toBe(true); expect(policy.maximumConcurrentStarts).toBe(3);
  expect(applicationProcessStartupBounds(30_000, 7, policy)).toMatchObject({ startupBatchCount: 3, startupTimeoutMs: 90_000, startupQueueTimeoutMs: 90_000 });
  expect(applicationProcessStartupBounds(30_000, 19, policy)).toMatchObject({ startupBatchCount: 7, startupTimeoutMs: 120_000, startupQueueTimeoutMs: 210_000 });
  expect(applicationProcessStartupBounds(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, policy)).toMatchObject({ startupTimeoutMs: 120_000, startupQueueTimeoutMs: 300_000 });
  expect(applicationProcessStartupBounds(30_000, 1, policy)).toMatchObject({ startupTimeoutMs: 30_000 });
});
it('refuses accessors and malformed/extra fields without reading their values', () => {
  let reads = 0;
  const input = Object.defineProperty({ maximumStartupTimeoutMs: 120_000, maximumQueueWaitMs: 300_000 }, 'maximumConcurrentStarts',
    { enumerable: true, get() { reads += 1; return 2; } });
  expect(() => Reflect.apply(resolveApplicationProcessStartupHostPolicy, undefined, [input])).toThrow('HOST_POLICY_INVALID'); expect(reads).toBe(0);
  for (const value of [0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
    expect(() => resolveApplicationProcessStartupHostPolicy({ maximumConcurrentStarts: value, maximumStartupTimeoutMs: 120_000, maximumQueueWaitMs: 300_000 })).toThrow('HOST_POLICY_INVALID');
  }
  expect(() => resolveApplicationProcessStartupHostPolicy({ maximumConcurrentStarts: 1, maximumStartupTimeoutMs: 600_001, maximumQueueWaitMs: 300_000 })).toThrow('HOST_POLICY_INVALID');
  expect(() => applicationProcessStartupBounds(30_000, 0, resolveApplicationProcessStartupHostPolicy())).toThrow('CARDINALITY_INVALID');
});
