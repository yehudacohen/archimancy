import { expect, it } from 'vitest';
import { observeAuthorityWriteAndDispatch } from './fixtures/authority-observation.js';

it('records bounded payload-free authority loop, serialization and concurrent-write timing in a real child', async () => {
  const result = await observeAuthorityWriteAndDispatch(async () => 'neutral-dispatch');
  expect(result.value).toBe('neutral-dispatch');
  expect(result.evidence.samples.length).toBeGreaterThanOrEqual(8);
  expect(result.evidence.samples.every(sample => sample.status === 200 && !sample.failed)).toBe(true);
  expect(result.evidence.observation).toMatchObject({ kind: 'observation', writes: expect.any(Array),
    requests: expect.any(Array), intervals: expect.any(Array), serialization: expect.any(Array) });
  const measured = result.evidence.observation;
  if (!measured || typeof measured !== 'object') throw Error('NEUTRAL_OBSERVATION_MISSING');
  const writes = Reflect.get(measured, 'writes'), intervals = Reflect.get(measured, 'intervals');
  expect(writes).toHaveLength(8);
  expect(Array.isArray(intervals) && intervals.length >= 8).toBe(true);
  expect(JSON.stringify(measured)).not.toContain('neutral-observation-token');
  expect(JSON.stringify(measured)).not.toContain('marker');
}, 30000);
