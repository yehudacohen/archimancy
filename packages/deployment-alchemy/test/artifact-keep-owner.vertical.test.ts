import type { PersistedState } from 'alchemy/State/State';
import * as Effect from 'effect/Effect';
import { expect, it } from 'vitest';
import { createApplicationArtifactKeepOwner } from '../src/application-artifact-keep-owner.js';
import { applicationAlchemyOperationalStateService } from '../src/operational-state.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import type { ApplicationAlchemyBorrowedOperationalLease } from '../src/operational-lease.js';

const identity = applicationAlchemyOperationalIdentity({ application: 'neutral', name: 'original' });
const fqn = 'neutral::process', digest = 'sha256:' + 'a'.repeat(64);
function state(path = '/neutral/runtime/one.mjs'): Extract<PersistedState, { status: 'created' }> {
  return { resourceType: 'Archimancy.Local.ApplicationProcess', namespace: undefined, fqn,
    logicalId: fqn, instanceId: 'native-instance', providerVersion: 1, status: 'created',
    downstream: [], bindings: [], props: { sourceArtifact: { path, digest } }, attr: { pid: 7 } };
}
function deferred() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
function fixture() {
  const records = new Map<string, { revision: number; value: unknown }>();
  const scope = { active: true, complete: true, generation: 1 };
  let active = true, readHook: (() => Promise<void>) | undefined;
  let listHook: (() => Promise<void>) | undefined, reads = 0, lists = 0;
  const lease: ApplicationAlchemyBorrowedOperationalLease = {
    identity, owner: 'neutral', token: 'original', acquiredAt: '2026-01-01T00:00:00Z', epoch: 1,
    async assertCurrent() { if (!active) throw Error('OWNER_LOST'); }, async heartbeat() {},
    async readRecord(key) { reads++; await readHook?.(); return records.get(key); },
    async listRecordKeys(prefix) { lists++; await listHook?.(); return [...records.keys()].filter(key => key.startsWith(prefix)); },
    async commitRecord(input) {
      if (!active || (records.get(input.key)?.revision ?? 0) !== input.expectedRevision) throw Error('CAS_REFUSED');
      const revision = input.expectedRevision + 1; records.set(input.key, { revision, value: input.value }); return revision;
    },
  };
  const service = applicationAlchemyOperationalStateService(lease);
  return { lease, scope, records, owner: createApplicationArtifactKeepOwner(lease, () => scope),
    write: (path?: string) => Effect.runPromise(service.set({ stack: identity.key, stage: 'resources', fqn, value: state(path) })),
    lose: () => { active = false; }, onRead: (hook?: () => Promise<void>) => { readHook = hook; },
    onList: (hook?: () => Promise<void>) => { listHook = hook; }, counts: () => ({ reads, lists }) };
}

it('captures actual StateService keys from the same original owner and returns its issued preservation snapshot', async () => {
  const f = fixture(); await f.write(); await f.owner.capture(1);
  const keep = await f.owner.read();
  expect(f.records.size).toBe(1); expect(f.owner.observation()).toEqual({ state: 'captured', generation: 1 });
  expect(keep.manifest.resources.find(row => row.version === 'current')?.state.references)
    .toContainEqual({ kind: 'runtime-source-artifact', path: '/neutral/runtime/one.mjs', digest });
  expect(keep.manifest.deletionAuthority).toBe(false);
  expect(keep.manifest.sourceFence.kind).toBe('owner-operational-journal');
  await f.owner.close();
});
it.each(['active', 'complete'] as const)('refuses an incomplete or retired %s scope before journal reads', async key => {
  const f = fixture(); f.scope[key] = false; await f.owner.capture(1);
  expect(f.counts()).toEqual({ reads: 0, lists: 0 });
  expect(f.owner.observation()).toEqual({ state: 'unavailable' });
  await expect(f.owner.read()).rejects.toThrow('LOCAL_APPLICATION_ARTIFACT_KEEP_SET_UNAVAILABLE');
  await f.owner.close();
});
it('keeps optional metadata failure unavailable without exporting a private cause or rejecting capture', async () => {
  const f = fixture(); f.onList(async () => { throw Error('PRIVATE_JOURNAL_DETAIL'); });
  await expect(f.owner.capture(1)).resolves.toBeUndefined();
  expect(f.owner.observation()).toEqual({ state: 'unavailable' });
  await expect(f.owner.read()).rejects.toThrow('LOCAL_APPLICATION_ARTIFACT_KEEP_SET_UNAVAILABLE');
  f.onList(); await f.write(); await f.owner.capture(1);
  await expect(f.owner.read()).resolves.toBeDefined(); await f.owner.close();
});
it('does not recapture changed journal content or treat captured as current', async () => {
  const f = fixture(); await f.write(); await f.owner.capture(1); await f.write('/neutral/runtime/two.mjs');
  await expect(f.owner.read()).rejects.toThrow('UNAVAILABLE');
  await f.owner.capture(1);
  expect((await f.owner.read()).manifest.resources.find(row => row.version === 'current')?.state.references)
    .toContainEqual({ kind: 'runtime-source-artifact', path: '/neutral/runtime/two.mjs', digest });
  await f.owner.close();
});
it('revalidates original authority on read and does not let optional capture grant authority', async () => {
  const f = fixture(); await f.write(); await f.owner.capture(1); f.lose();
  await expect(f.owner.read()).rejects.toThrow('OWNER_LOST');
  await expect(f.lease.assertCurrent()).rejects.toThrow('OWNER_LOST');
  await expect(f.owner.capture(1)).resolves.toBeUndefined();
  expect(f.owner.observation()).toEqual({ state: 'unavailable' }); await f.owner.close();
});
it('rejects a generation change during capture and rejects prior-generation readback', async () => {
  const f = fixture(); await f.write();
  f.onList(async () => { f.scope.generation = 2; }); await f.owner.capture(1);
  expect(f.owner.observation()).toEqual({ state: 'unavailable' });
  f.onList(); await f.owner.capture(2); f.scope.generation = 3;
  await expect(f.owner.read()).rejects.toThrow('UNAVAILABLE'); await f.owner.close();
});
it('joins a pending capture before close and refuses queued or later reads', async () => {
  const f = fixture(), entered = deferred(), blocked = deferred(); await f.write();
  f.onList(async () => { entered.release(); await blocked.promise; });
  const capture = f.owner.capture(1); await entered.promise;
  let joined = false; const close = f.owner.close().then(() => { joined = true; });
  expect(f.owner.observation().state).toBe('closing'); await Promise.resolve(); expect(joined).toBe(false);
  await expect(f.owner.read()).rejects.toThrow('UNAVAILABLE');
  blocked.release(); await capture; await close; expect(joined).toBe(true);
  expect(f.owner.observation().state).toBe('closed'); await f.owner.capture(1);
  await expect(f.owner.read()).rejects.toThrow('UNAVAILABLE');
});
it('joins an already-running read before retiring the original metadata owner', async () => {
  const f = fixture(), entered = deferred(), blocked = deferred(); await f.write(); await f.owner.capture(1);
  f.onRead(async () => { entered.release(); await blocked.promise; });
  const read = f.owner.read(); const refused = expect(read).rejects.toThrow('UNAVAILABLE'); await entered.promise;
  let joined = false; const close = f.owner.close().then(() => { joined = true; });
  await Promise.resolve(); expect(joined).toBe(false);
  blocked.release(); await refused; await close; expect(joined).toBe(true);
  expect(f.owner.observation().state).toBe('closed');
});
