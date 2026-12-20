import { expect, it } from 'vitest';
import { applicationHttpBodyReaderSource } from '../src/application-http/body-source.js';

class HttpFailure extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
// The reader only needs a byte stream and a signal; Uint8Array chunks of any buffer kind.
type BodyRequest = { readonly body: ReadableStream<Uint8Array> | null; readonly signal: AbortSignal };
function reader(maximumBodyBytes = 4, promiseConstructor: PromiseConstructor = Promise): (request: BodyRequest) => Promise<Uint8Array> {
  // Execute the same fixed raw-reader source interpolated into the owning HTTP
  // worker; neutral Web Streams only, no SDK/app/module/network/process effects.
  return new Function('contract', 'HttpFailure', 'Promise',
    `${applicationHttpBodyReaderSource()}; return readBody;`)({ maximumBodyBytes }, HttpFailure, promiseConstructor);
}
function request(body: ReadableStream<Uint8Array> | null, signal = new AbortController().signal): BodyRequest {
  return { body, signal };
}
function bytes(...parts: number[][]): ReadableStream<Uint8Array> {
  return new ReadableStream({ start(controller) {
    for (const part of parts) controller.enqueue(new Uint8Array(part));
    controller.close();
  } });
}

it('returns empty bytes for a request without a body', async () => {
  const body = await reader()(request(null));
  expect(body).toBeInstanceOf(Uint8Array);
  expect(body.byteLength).toBe(0);
  expect(body.buffer.byteLength).toBe(0);
});

it('releases a completed empty stream and does not retain empty chunks', async () => {
  const stream = bytes([], [], []);
  expect(await reader()(request(stream))).toEqual(new Uint8Array(0));
  expect(stream.locked).toBe(false);
});

it('preserves exact raw binary bytes and backing length at the bound', async () => {
  const stream = bytes([0xff, 0], [0xc0, 0x80]);
  const body = await reader()(request(stream));
  expect([...body]).toEqual([0xff, 0, 0xc0, 0x80]);
  expect(body.buffer.byteLength).toBe(4);
  expect(stream.locked).toBe(false);
});

it('cancels and releases an over-limit stream before reading it all', async () => {
  let cancels = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(new Uint8Array(5)); },
    cancel() { cancels += 1; },
  }, { highWaterMark: 0 });
  await expect(reader()(request(stream))).rejects.toMatchObject({ status: 413, code: 'request_body_too_large' });
  expect(cancels).toBe(1);
  expect(stream.locked).toBe(false);
});

it('enforces the cumulative byte bound across chunks', async () => {
  let pulls = 0;
  let cancels = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) { pulls += 1; controller.enqueue(new Uint8Array(3)); },
    cancel() { cancels += 1; },
  }, { highWaterMark: 0 });
  await expect(reader()(request(stream))).rejects.toMatchObject({ status: 413 });
  expect(pulls).toBe(2);
  expect(cancels).toBe(1);
  expect(stream.locked).toBe(false);
});

it('snapshots chunk storage before the producer reuses it on the next pull', async () => {
  const storage = new Uint8Array([1, 2]);
  let pulls = 0;
  const stream = new ReadableStream<Uint8Array>({ pull(controller) {
    pulls += 1;
    if (pulls === 1) controller.enqueue(storage);
    else { storage.fill(9); controller.enqueue(new Uint8Array([3])); controller.close(); }
  } }, { highWaterMark: 0 });
  expect([...(await reader()(request(stream)))]).toEqual([1, 2, 3]);
});

it('aborts a pending read without waiting for a source body chunk', async () => {
  const controller = new AbortController();
  let cancels = 0;
  const stream = new ReadableStream<Uint8Array>({ cancel() { cancels += 1; } }, { highWaterMark: 0 });
  const result = reader()(request(stream, controller.signal));
  controller.abort();
  await expect(result).rejects.toMatchObject({ status: 400, code: 'invalid_request_body' });
  expect(cancels).toBe(1);
  expect(stream.locked).toBe(false);
});

it('refuses an already aborted request before acquiring the reader', async () => {
  const controller = new AbortController();
  controller.abort();
  const stream = bytes([1]);
  await expect(reader()(request(stream, controller.signal))).rejects.toMatchObject({ status: 400 });
  expect(stream.locked).toBe(false);
});

it('preserves the original stream failure and releases its reader', async () => {
  const cause = new Error('NEUTRAL_BODY_STREAM_FAILED');
  const stream = new ReadableStream<Uint8Array>({ pull(controller) { controller.error(cause); } }, { highWaterMark: 0 });
  await expect(reader()(request(stream))).rejects.toBe(cause);
  expect(stream.locked).toBe(false);
});

it('does not let a rejected cancellation mask the known byte-limit result', async () => {
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(new Uint8Array(5)); },
    cancel() { return Promise.reject(new Error('NEUTRAL_CANCEL_FAILED')); },
  }, { highWaterMark: 0 });
  await expect(reader()(request(stream))).rejects.toMatchObject({ status: 413 });
  expect(stream.locked).toBe(false);
});

it('does not wait for an unresolved producer cancellation after a known refusal', async () => {
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(new Uint8Array(5)); },
    cancel() { return new Promise<void>(() => {}); },
  }, { highWaterMark: 0 });
  await expect(reader()(request(stream))).rejects.toMatchObject({ status: 413 });
  expect(stream.locked).toBe(false);
});

it('refuses a malformed byte stream without passing it to webhook authentication', async () => {
  let cancels = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      // @ts-expect-error Deliberately malformed erased transport input.
      controller.enqueue('not bytes');
    },
    cancel() { cancels += 1; },
  }, { highWaterMark: 0 });
  await expect(reader()(request(stream))).rejects.toMatchObject({ status: 400, code: 'invalid_request_body' });
  expect(cancels).toBe(1);
  expect(stream.locked).toBe(false);
});

it('does not retain one abort-promise reaction for every completed chunk', async () => {
  let maximumPendingObservers = 0;
  class ObservedPromise<T> extends Promise<T> {
    private readonly awaitingSettlement: () => boolean;
    private observers = 0;

    constructor(executor: (
      resolve: (value: T | PromiseLike<T>) => void,
      reject: (reason?: unknown) => void,
    ) => void) {
      let pending = true;
      super((resolve, reject) => executor(
        (value) => { pending = false; resolve(value); },
        (reason) => { pending = false; reject(reason); },
      ));
      this.awaitingSettlement = () => pending;
    }

    static get [Symbol.species](): PromiseConstructor { return Promise; }

    // biome-ignore lint/suspicious/noThenProperty: the test deliberately builds a thenable or hostile value.
    then<TResult1 = T, TResult2 = never>(
      onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): Promise<TResult1 | TResult2> {
      if (this.awaitingSettlement()) {
        this.observers += 1;
        maximumPendingObservers = Math.max(maximumPendingObservers, this.observers);
      }
      return super.then(onfulfilled, onrejected);
    }
  }
  // Calibrate the probe against the original retention pattern. Its losing
  // promise never settles, so each race adds another observable reaction.
  const neverAborted = new ObservedPromise<void>(() => {});
  for (let i = 0; i < 64; i += 1) {
    await ObservedPromise.race([Promise.resolve(), neverAborted]);
  }
  expect(maximumPendingObservers).toBeGreaterThanOrEqual(64);
  maximumPendingObservers = 0;

  let pulls = 0;
  const stream = new ReadableStream<Uint8Array>({ pull(controller) {
    if (pulls++ < 64) controller.enqueue(new Uint8Array([1]));
    else controller.close();
  } }, { highWaterMark: 0 });
  const body = await reader(64, ObservedPromise)(request(stream));
  expect(body).toEqual(new Uint8Array(64).fill(1));
  expect(stream.locked).toBe(false);
  // Reverting to the single pending abort promise retains at least64 reactions.
  expect(maximumPendingObservers).toBeLessThanOrEqual(2);
});

it('still aborts and retires the reader after many completed small chunks', async () => {
  const controller = new AbortController();
  let cancels = 0;
  let pulls = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(source) {
      if (pulls++ < 64) source.enqueue(new Uint8Array([1]));
      else controller.abort();
    },
    cancel() { cancels += 1; },
  }, { highWaterMark: 0 });
  await expect(reader(64)(request(stream, controller.signal))).rejects.toMatchObject({
    status: 400, code: 'invalid_request_body',
  });
  expect(cancels).toBe(1);
  expect(stream.locked).toBe(false);
});
