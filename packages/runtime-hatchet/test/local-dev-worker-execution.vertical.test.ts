// typecast-file-boundary: Deliberately unsupported foreign thenables exercise the closed uncertainty path without invoking accessors.
import { expect, it } from 'vitest';
import { createLocalDevHatchetCallbackWitness } from '../src/local-dev-worker-execution.js';

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (cause: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
it('preserves the exact promise, receiver, arguments, result and callback rejection', async () => {
  const witness = createLocalDevHatchetCallbackWitness(), body = deferred<{ result: number }>();
  const owner = { number: 3, invoke: witness.wrap(function(this: { number: number }, input: number, context: { extra: number }) {
    expect(this.number + input + context.extra).toBe(12); return body.promise;
  }) };
  const original = owner.invoke(4, { extra: 5 }); expect(original).toBe(body.promise);
  let joined = false; const join = witness.join().then(value => { joined = true; return value; });
  await Promise.resolve(); expect(joined).toBe(false);
  const result = { result: 12 }; body.resolve(result);
  expect(await original).toBe(result);
  expect(await join).toEqual({ kind: 'callback-snapshot', started: 1, active: 0, settled: 1, failed: 0, unobserved: 0, countersExhausted: false });
  const failure = new Error('private provider message'), failed = deferred<never>();
  const returned = witness.wrap(() => failed.promise)(undefined, undefined);
  const observed = returned.catch(cause => cause); failed.reject(failure);
  expect(await observed).toBe(failure);
  expect(await witness.join()).toMatchObject({ started: 2, settled: 2, failed: 1 });
  expect(JSON.stringify(witness.observation())).not.toContain('private');
});
it('preserves synchronous throws and does not leave a callback counted after a throw', async () => {
  const witness = createLocalDevHatchetCallbackWitness(), cause = new Error('synchronous');
  const callback = witness.wrap(() => { throw cause; });
  try { callback(undefined, undefined); throw new Error('NEUTRAL_CALLBACK_DID_NOT_THROW'); }
  catch (observed) { expect(observed).toBe(cause); }
  const result = { value: 1 }, promise = Promise.resolve(result), returned = witness.wrap(() => promise)(undefined, undefined);
  expect(returned).toBe(promise); expect(await returned).toBe(result);
  expect(await witness.join()).toMatchObject({ active: 0, started: 2, settled: 2, failed: 1 });
});
it('joins overlapping actual bodies and a new invocation queued before the previous join resumes', async () => {
  const witness = createLocalDevHatchetCallbackWitness(), first = deferred<void>(), second = deferred<void>();
  witness.wrap(() => first.promise)(undefined, undefined);
  let joined = false; const join = witness.join().then(value => { joined = true; return value; });
  // The first body-settlement observer runs before this continuation. It wakes
  // the join, but this invocation runs before that join can resume.
  first.resolve(); await first.promise;
  const secondReturned = witness.wrap(() => second.promise)(undefined, undefined);
  await Promise.resolve(); expect(joined).toBe(false);
  expect(witness.observation()).toMatchObject({ active: 1, started: 2, settled: 1 });
  second.resolve(); await secondReturned;
  expect(await join).toMatchObject({ active: 0, started: 2, settled: 2 });
});
it('keeps witnesses separate and a joined snapshot grants no fence, idle or authority', async () => {
  const first = createLocalDevHatchetCallbackWitness(), other = createLocalDevHatchetCallbackWitness(), body = deferred<void>();
  const returned = first.wrap(() => body.promise)(undefined, undefined);
  const empty = await other.join();
  expect(empty).toMatchObject({ active: 0, started: 0 });
  expect(empty).not.toHaveProperty('idle'); expect(empty).not.toHaveProperty('authority');
  expect(empty).not.toHaveProperty('closed');
  // Join has no admission effect: later parent/child continuations can enter.
  body.resolve(); await returned; await first.join();
  first.wrap(async () => 7)(undefined, undefined);
  expect(await first.join()).toMatchObject({ started: 2, settled: 2, active: 0 });
});


it('does not access a returned foreign thenable and records sticky uncertainty instead of settlement', async () => {
  const witness = createLocalDevHatchetCallbackWitness(); let reads = 0;
  const foreign = {
    // biome-ignore lint/suspicious/noThenProperty: Deliberately hostile thenable tests refusal without accessor evaluation.
    get then() { reads++; throw new Error('must not read then'); },
  };
  const returned = witness.wrap(() => foreign as unknown as Promise<void>)(undefined, undefined);
  expect(returned).toBe(foreign); expect(reads).toBe(0);
  expect(await witness.join()).toEqual({ kind: 'callback-snapshot', started: 1, active: 0, settled: 0,
    failed: 0, unobserved: 1, countersExhausted: false });
  const next = witness.wrap(async () => {})(undefined, undefined); await next;
  expect(await witness.join()).toMatchObject({ started: 2, settled: 1, unobserved: 1 });
});

it('observes a native promise without reading an overridden then property', async () => {
  const witness = createLocalDevHatchetCallbackWitness(), body = deferred<void>(); let reads = 0;
  Object.defineProperty(body.promise, 'then', { get() { reads++; throw new Error('must not read override'); } });
  const returned = witness.wrap(() => body.promise)(undefined, undefined);
  expect(returned).toBe(body.promise); expect(reads).toBe(0);
  body.resolve(); expect(await witness.join()).toMatchObject({ active: 0, settled: 1, unobserved: 0 });
  expect(reads).toBe(0);
});
