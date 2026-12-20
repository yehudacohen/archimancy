// typecast-file-boundary: Real maintained runtime/ledger/fence with prototype-only
// SDK dispatch. No SDK init, selected worker/engine, credential or network effect.
import { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/client/client.js';
import { expect, it, vi } from 'vitest';
import { prepareLocalDevHatchetRootDispatch } from '../src/local-dev-worker-root.js';
import { prepareLocalDevHatchetRootRecordCandidates as prepare } from '../src/local-dev-root-record-candidates.js';
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }
function fixture() {
  let n = 0; const dispatch = vi.fn(async () => ({ runId: Promise.resolve(id(++n)) }));
  const client = Object.assign(Object.create(HatchetClient.prototype), { _config: {}, runNoWait: dispatch }) as HatchetClient;
  const owner = prepareLocalDevHatchetRootDispatch(client);
  return { owner, dispatch, start: () => owner.gateway.start('neutral.root.v1', {}) };
}
it('requires the exact root candidate and both fences, with no empty-history idle inference', async () => {
  const f = fixture(); expect(() => prepare(f.owner)).toThrow('NOT_FENCED');
  expect(() => prepare({ ...f.owner })).toThrow('ROOT_DISPATCH_UNREGISTERED');
  let gets = 0; const proxy = new Proxy(f.owner, { get() { gets++; throw new Error('must not read'); } });
  expect(() => prepare(proxy)).toThrow('ROOT_DISPATCH_UNREGISTERED'); expect(gets).toBe(0);
  await f.owner.fenceRoots(); const cursor = prepare(f.owner);
  expect(cursor.totalCandidates).toBe(0); expect(cursor.batchCount).toBe(0);
  expect(() => cursor.batch(0)).toThrow('BATCH_INDEX_INVALID'); expect(f.dispatch).not.toHaveBeenCalled();
  for (const key of ['idle', 'materialized', 'authority', 'current', 'credentials', 'ingressCovered']) expect(cursor).not.toHaveProperty(key);
  await f.owner.closeDispatch();
});
it('captures all genuine identified roots in immutable cached batches of at most128', async () => {
  const f = fixture(); for (let n = 0; n < 129; n++) await f.start();
  await f.owner.fenceRoots(); const cursor = prepare(f.owner), first = cursor.batch(0), last = cursor.batch(1);
  expect(cursor.totalCandidates).toBe(129); expect(cursor.batchCount).toBe(2);
  expect(first.runIds).toEqual(Array.from({ length: 128 }, (_, n) => id(n+1)));
  expect(first.offset).toBe(0); expect(last.offset).toBe(128); expect(last.runIds).toEqual([id(129)]);
  expect(first.coverage).toBe('fenced-maintained-runtime-roots-only'); expect(first.totalCandidates).toBe(129);
  expect(cursor.batch(0)).toBe(first); expect(cursor.reprove(first)).toBe(first);
  expect(Object.isFrozen(first)).toBe(true); expect(Object.isFrozen(first.runIds)).toBe(true);
  expect(Reflect.set(first.runIds, '0', id(999))).toBe(false);
  for (const index of [-1, 2, 0.1, NaN, Infinity]) expect(() => cursor.batch(index)).toThrow('BATCH_INDEX_INVALID');
  expect(f.dispatch).toHaveBeenCalledTimes(129); await f.owner.closeDispatch();
});
it('rejects copied, JSON, proxied and foreign-owner batches without invoking getters', async () => {
  const a = fixture(), b = fixture(); await a.start(); await b.start(); await a.owner.fenceRoots(); await b.owner.fenceRoots();
  const cursor = prepare(a.owner), other = prepare(b.owner), batch = cursor.batch(0);
  for (const copy of [{ ...batch }, JSON.parse(JSON.stringify(batch)), other.batch(0), null, undefined]) {
    expect(() => cursor.reprove(copy)).toThrow('BATCH_UNREGISTERED');
  }
  let gets = 0; expect(() => cursor.reprove(new Proxy(batch, { get() { gets++; throw new Error('must not read'); } }))).toThrow('BATCH_UNREGISTERED');
  expect(gets).toBe(0); await a.owner.closeDispatch(); await b.owner.closeDispatch();
});
it('never resurrects a batch after resume and re-fence even when no new root was accepted', async () => {
  const f = fixture(); await f.start(); await f.owner.fenceRoots();
  const cursor = prepare(f.owner), batch = cursor.batch(0), revision = f.owner.fenceRevision();
  await f.owner.fenceRoots(); expect(f.owner.fenceRevision()).toBe(revision); expect(cursor.reprove(batch)).toBe(batch);
  f.owner.resumeRoots(); expect(() => cursor.reprove(batch)).toThrow('NOT_FENCED');
  await f.owner.fenceRoots(); expect(f.owner.fenceRevision()).toBeGreaterThan(revision);
  expect(() => cursor.reprove(batch)).toThrow('NOT_FENCED'); expect(() => cursor.batch(0)).toThrow('NOT_FENCED');
  expect(prepare(f.owner).batch(0).runIds).toEqual([id(1)]); await f.owner.closeDispatch();
});
it('retires old batches after a new accepted root and preserves the whole fresh history', async () => {
  const f = fixture(); await f.start(); await f.owner.fenceRoots(); const old = prepare(f.owner), batch = old.batch(0);
  f.owner.resumeRoots(); await f.start(); await f.owner.fenceRoots();
  expect(() => old.reprove(batch)).toThrow('NOT_FENCED'); expect(prepare(f.owner).batch(0).runIds).toEqual([id(1),id(2)]);
  const close = f.owner.closeDispatch(); expect(f.owner.closeDispatch()).toBe(close); await close;
  expect(() => prepare(f.owner)).toThrow('NOT_FENCED');
});
it('waits for the actual late SDK run ID before candidate capture can succeed', async () => {
  const f = fixture(), runId = deferred<string>(); f.dispatch.mockResolvedValueOnce({ runId: runId.promise });
  const start = f.start(); await vi.waitFor(() => expect(f.dispatch).toHaveBeenCalledOnce());
  const fence = f.owner.fenceRoots(); expect(() => prepare(f.owner)).toThrow('NOT_FENCED');
  runId.resolve(id(10)); await start; await fence;
  expect(prepare(f.owner).batch(0).runIds).toEqual([id(10)]); await f.owner.closeDispatch();
});
it('withholds capture while accepted gateway persistence has not joined', async () => {
  const f = fixture(), persist = deferred<void>(), started = deferred<void>();
  const accepted = f.owner.withGatewayAdmission(async gateway => { await gateway.start('neutral.root.v1', {}); started.resolve(); await persist.promise; });
  await started.promise; const fence = f.owner.fenceRoots(); expect(() => prepare(f.owner)).toThrow('NOT_FENCED');
  persist.resolve(); await accepted; await fence;
  expect(prepare(f.owner).batch(0).runIds).toEqual([id(1)]); await f.owner.closeDispatch();
});
it.each(['failed', 'invalid', 'duplicate'] as const)('never filters %s history into usable batches', async kind => {
  const f = fixture();
  if (kind === 'failed') f.dispatch.mockRejectedValueOnce(new Error('private SDK cause'));
  else f.dispatch.mockResolvedValue({ runId: Promise.resolve(kind === 'invalid' ? 'invalid' : id(1)) });
  await f.start().catch(() => undefined); if (kind === 'duplicate') await f.start();
  await f.owner.fenceRoots(); expect(() => prepare(f.owner)).toThrow('ROOT_HISTORY_UNCONFIRMED'); await f.owner.closeDispatch();
});
it('covers the maximum ledger as32 bounded batches and refuses sticky overflow', async () => {
  const f = fixture(); for (let n = 0; n < 4096; n++) await f.start();
  await f.owner.fenceRoots(); const cursor = prepare(f.owner);
  expect(cursor.batchCount).toBe(32); expect(cursor.totalCandidates).toBe(4096);
  expect(cursor.batch(31).runIds).toEqual(Array.from({ length:128 }, (_, n) => id(3969+n)));
  expect(() => cursor.batch(32)).toThrow('BATCH_INDEX_INVALID');
  f.owner.resumeRoots(); await f.start(); await f.owner.fenceRoots();
  expect(() => prepare(f.owner)).toThrow('ROOT_HISTORY_UNCONFIRMED'); await f.owner.closeDispatch();
}, 30_000);
