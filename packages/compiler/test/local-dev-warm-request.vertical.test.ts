import { expect, it } from 'vitest';
import { localDevWarmRequestProof, localDevWarmRequestSyncProof, withLocalDevWarmRequest } from '../src/pipeline/local-dev-warm-request.js';

// Local development warm path: each owner (an output candidate here) is
// proved once before the request's work and once after it.
it('reuses one candidate proof inside a warm request and proves it again at the end', async () => {
  const owner = {}, calls = { full: 0, cheap: 0, final: 0 };
  const prove = () => localDevWarmRequestProof(owner, async () => { calls.full++; return { generation: calls.full }; },
    () => { calls.cheap++; }, async () => { calls.final++; });
  expect(await prove()).toEqual({ generation: 1 });
  expect(await prove()).toEqual({ generation: 2 });
  expect(calls).toEqual({ full: 2, cheap: 0, final: 0 });
  const values = await withLocalDevWarmRequest(async () => Promise.all(Array.from({ length: 14 }, () => prove())));
  expect(new Set(values.map(value => value.generation))).toEqual(new Set([3]));
  expect(calls).toEqual({ full: 3, cheap: 13, final: 1 });
});

it('fails the request when an owner changed during it, and keeps cheap refusals immediate', async () => {
  const owner = {};
  let changed = false;
  const prove = () => localDevWarmRequestProof(owner, async () => 'candidate', () => {},
    async () => { if (changed) throw new Error('LOCAL_DEV_QUERY_REQUEST_UNAVAILABLE check=candidate'); });
  await expect(withLocalDevWarmRequest(async () => { await prove(); changed = true; await prove(); })).rejects.toThrow('check=candidate');
  const refused = () => localDevWarmRequestProof({}, async () => 'candidate', () => { throw new Error('check=generation'); });
  await expect(withLocalDevWarmRequest(async () => {
    const key = {};
    const proof = () => localDevWarmRequestProof(key, async () => 'candidate', () => { throw new Error('check=generation'); });
    await proof(); await proof();
  })).rejects.toThrow('check=generation');
  await expect(refused()).resolves.toBe('candidate');
});

it('reuses a synchronous graph proof inside a warm request and still fails closed on mutation', async () => {
  const key = {}, calls = { full: 0, cheap: 0, final: 0 };
  let mutated = false;
  const prove = () => localDevWarmRequestSyncProof(
    key,
    () => { calls.full++; if (mutated) throw new Error('check=generation'); },
    () => { calls.cheap++; },
    () => { calls.final++; if (mutated) throw new Error('check=generation'); },
  );
  prove();
  prove();
  expect(calls).toEqual({ full: 2, cheap: 0, final: 0 });
  await withLocalDevWarmRequest(async () => {
    for (let i = 0; i < 10; i++) prove();
  });
  expect(calls).toEqual({ full: 3, cheap: 9, final: 1 });
  await expect(withLocalDevWarmRequest(async () => {
    prove();
    mutated = true;
    prove();
  })).rejects.toThrow('check=generation');
});
