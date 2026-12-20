import { expect, it } from 'vitest';
import { applicationLocalStopAfterFailure, withApplicationLocalStopAfterFailure } from '../src/local-application-failure-stop.js';

it('carries a completed stop beside an application failure without serializing it', () => {
  const failure = new Error('readiness ceiling exceeded');
  const stop = { retained: [{ implementationId: 'db' }], completedTeardown: { epoch: 2 } };
  const carried = withApplicationLocalStopAfterFailure(failure, stop);
  expect(carried).toBe(failure);
  expect(carried.message).toBe('readiness ceiling exceeded');
  expect(applicationLocalStopAfterFailure(carried)).toBe(stop);
  expect(JSON.stringify(carried)).not.toContain('completedTeardown');
  expect(Object.keys(carried)).not.toContain('completedTeardown');
});

it('finds the stop through cause chains and aggregate members, and nothing on a plain failure', () => {
  const stop = { completedTeardown: { epoch: 3 } };
  const inner = withApplicationLocalStopAfterFailure(new Error('teardown joined'), stop);
  expect(applicationLocalStopAfterFailure(new Error('outer', { cause: inner }))).toBe(stop);
  expect(applicationLocalStopAfterFailure(new AggregateError([new Error('other'), inner], 'both'))).toBe(stop);
  expect(applicationLocalStopAfterFailure(new Error('no stop'))).toBeUndefined();
  expect(applicationLocalStopAfterFailure('not an error')).toBeUndefined();
  const wrapped = withApplicationLocalStopAfterFailure('a thrown string', stop);
  expect(wrapped).toBeInstanceOf(Error);
  expect(wrapped.cause).toBe('a thrown string');
  // A cyclic cause chain terminates.
  const cyclic: Error & { cause?: unknown } = new Error('cycle');
  cyclic.cause = cyclic;
  expect(applicationLocalStopAfterFailure(cyclic)).toBeUndefined();
});
