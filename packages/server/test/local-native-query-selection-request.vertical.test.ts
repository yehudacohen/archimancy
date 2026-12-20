import { expect, it } from 'vitest';
import { localDevQuerySelectionGuard, withLocalDevQuerySelectionRequest } from '../src/local-native-query-selection-request.js';

function counted(fullFailure?: () => Error | undefined) {
  const calls = { full: 0, cheap: 0 };
  const guard = localDevQuerySelectionGuard(async () => { calls.full++; const failure = fullFailure?.(); if (failure) throw failure; }, () => { calls.cheap++; });
  return { calls, guard };
}

it('keeps the full selection proof on every call outside a warm edit request', async () => {
  const { calls, guard } = counted();
  for (let index = 0; index < 5; index++) await guard();
  expect(calls).toEqual({ full: 5, cheap: 0 });
});

it('proves selection once before and once after one warm edit request, with cheap checks between', async () => {
  const { calls, guard } = counted();
  const result = await withLocalDevQuerySelectionRequest(async () => {
    await Promise.all([guard(), guard()]);
    for (let index = 0; index < 35; index++) await guard();
    expect(calls.full).toBe(1);
    return 'done';
  });
  expect(result).toBe('done');
  expect(calls).toEqual({ full: 2, cheap: 36 });
  // A later request starts over with its own before and after proofs.
  await withLocalDevQuerySelectionRequest(async () => { await guard(); await guard(); });
  expect(calls).toEqual({ full: 4, cheap: 37 });
});

it('fails the request when the final proof finds a change made during its work', async () => {
  let changed = false;
  const { guard } = counted(() => changed ? new Error('LOCAL_NATIVE_QUERY_SELECTION_CHECKPOINT_REQUIRED check=runtime-source') : undefined);
  await expect(withLocalDevQuerySelectionRequest(async () => { await guard(); changed = true; await guard(); }))
    .rejects.toThrow('check=runtime-source');
});

it('propagates a cheap in-request refusal immediately', async () => {
  const guard = localDevQuerySelectionGuard(async () => {}, () => { throw new Error('LOCAL_NATIVE_QUERY_SELECTION_CHECKPOINT_REQUIRED check=coordinates'); });
  await expect(withLocalDevQuerySelectionRequest(async () => { await guard(); await guard(); })).rejects.toThrow('check=coordinates');
});
