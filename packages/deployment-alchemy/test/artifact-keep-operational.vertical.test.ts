import type { PersistedState } from 'alchemy/State/State';
import * as Effect from 'effect/Effect';
import { expect, it } from 'vitest';
import { applicationAlchemyOperationalStateService, inspectApplicationAlchemyOperationalArtifactKeepSet, assertApplicationAlchemyOperationalArtifactKeepSetCurrent } from '../src/operational-state.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import type { ApplicationAlchemyBorrowedOperationalLease } from '../src/operational-lease.js';
const identity = applicationAlchemyOperationalIdentity({ application: 'neutral', name: 'original' });
const fqn = 'neutral::process', digest = 'sha256:' + 'a'.repeat(64);
function state(path: string): Extract<PersistedState, { status: 'created' }> {
  return { resourceType: 'Archimancy.Local.ApplicationProcess', namespace: undefined, fqn,
    logicalId: fqn, instanceId: 'native-instance', providerVersion: 1, status: 'created',
    downstream: [], bindings: [], props: { sourceArtifact: { path, digest } }, attr: { pid: 7 } };
}
function fixture() {
  const records = new Map<string, { revision: number; value: unknown }>(); let active = true; let duringRead: (() => void) | undefined;
  const lease: ApplicationAlchemyBorrowedOperationalLease = {
    identity, owner: 'neutral', token: 'original', acquiredAt: '2026-01-01T00:00:00Z', epoch: 1,
    async assertCurrent() { if (!active) throw Error('OWNER_LOST'); }, async heartbeat() {},
    async readRecord(key) { duringRead?.(); return records.get(key); },
    async listRecordKeys(prefix) { return [...records.keys()].filter(key => key.startsWith(prefix)); },
    async commitRecord(input) {
      if (!active || (records.get(input.key)?.revision ?? 0) !== input.expectedRevision) throw Error('CAS_REFUSED');
      const revision = input.expectedRevision + 1; records.set(input.key, { revision, value: input.value }); return revision;
    },
  };
  return { lease, records, lose: () => { active = false; }, onRead: (callback: () => void) => { duringRead = callback; } };
}
it('registers native process output/current+last-good in the SAME original atomic resource record', async () => {
  const { lease, records } = fixture(), service = applicationAlchemyOperationalStateService(lease);
  const request = { stack: identity.key, stage: 'resources', fqn };
  await Effect.runPromise(service.set({ ...request, value: state('/neutral/runtime/one.mjs') }));
  await Effect.runPromise(service.set({ ...request, value: state('/neutral/runtime/two.mjs') }));
  await Effect.runPromise(Reflect.apply(service.set, service, [{ ...request, value: { ...state('/neutral/runtime/two.mjs'), status: 'updated', instanceId: 'same-output-new-incarnation' } }]));
  expect(records.size).toBe(1);
  const keep = await inspectApplicationAlchemyOperationalArtifactKeepSet(lease, { stage: 'resources', resourceFqns: [fqn] });
  expect(keep.manifest.stateStorage).toBe('operational-journal');
  expect(keep.manifest.resources.find(row => row.version === 'previous-successful')?.state.references)
    .toContainEqual({ kind: 'runtime-source-artifact', path: '/neutral/runtime/one.mjs', digest });
  await assertApplicationAlchemyOperationalArtifactKeepSetCurrent(keep);
  await expect(assertApplicationAlchemyOperationalArtifactKeepSetCurrent({ manifest: keep.manifest })).rejects.toThrow('UNISSUED');
  await Effect.runPromise(service.set({ ...request, value: state('/neutral/runtime/three.mjs') }));
  await expect(assertApplicationAlchemyOperationalArtifactKeepSetCurrent(keep)).rejects.toThrow('UNAVAILABLE');
});
it('checks original owner loss and missing-record changes without provider or substitute lease', async () => {
  const { lease, lose } = fixture();
  const keep = await inspectApplicationAlchemyOperationalArtifactKeepSet(lease, { stage: 'resources', resourceFqns: [fqn] });
  expect(keep.manifest.missingCurrentResources).toEqual([fqn]); expect(keep.manifest.deletionAuthority).toBe(false);
  expect(keep.manifest.sourceFence.kind).toBe('owner-operational-journal');
  lose(); await expect(assertApplicationAlchemyOperationalArtifactKeepSetCurrent(keep)).rejects.toThrow('OWNER_LOST');
});

it('seeds the original journal value on old-envelope adoption without new keys or artifact proof', async () => {
  const { lease, records } = fixture(), key = JSON.stringify(['alchemy-state/v1', identity.key, 'resources', 'resource', fqn]);
  records.set(key, { revision: 1, value: { value: state('/neutral/runtime/old.mjs') } });
  const service = applicationAlchemyOperationalStateService(lease);
  await Effect.runPromise(service.set({ stack: identity.key, stage: 'resources', fqn, value: state('/neutral/runtime/new.mjs') }));
  const keep = await inspectApplicationAlchemyOperationalArtifactKeepSet(lease, { stage: 'resources', resourceFqns: [fqn] });
  expect(records.size).toBe(1);
  expect(keep.manifest.resources.find(row => row.version === 'previous-successful')?.state.references)
    .toContainEqual({ kind: 'runtime-source-artifact', path: '/neutral/runtime/old.mjs', digest });
  expect(keep.manifest.legacyArtifactsCovered).toBe(false);
});

it('registers the actually encoded state rather than a caller mutation while the original CAS read awaits', async () => {
  const { lease, records, onRead } = fixture(), service = applicationAlchemyOperationalStateService(lease);
  const raw = { ...state('/neutral/runtime/encoded.mjs'), props: { sourceArtifact: { path: '/neutral/runtime/encoded.mjs', digest } } };
  onRead(() => { raw.props.sourceArtifact.path = '/neutral/runtime/later-mutation.mjs'; });
  await Effect.runPromise(service.set({ stack: identity.key, stage: 'resources', fqn, value: raw }));
  const envelope = [...records.values()][0]?.value;
  expect(JSON.stringify(envelope)).toContain('/neutral/runtime/encoded.mjs');
  expect(JSON.stringify(envelope)).not.toContain('/neutral/runtime/later-mutation.mjs');
});

it('keeps kindless native transitional references without promoting them over successful history', async () => {
  const { lease } = fixture(), service = applicationAlchemyOperationalStateService(lease);
  const request = { stack: identity.key, stage: 'resources', fqn };
  const old = state('/neutral/runtime/old.mjs');
  await Effect.runPromise(service.set({ ...request, value: old }));
  const { attr: _pendingOutput, ...pending } = state('/neutral/runtime/pending.mjs');
  const updating = { ...pending, status: 'updating', old: { props: old.props, attr: old.attr, bindings: [] } };
  await Effect.runPromise(Reflect.apply(service.set, service, [{ ...request, value: updating }]));
  const keep = await inspectApplicationAlchemyOperationalArtifactKeepSet(lease, { stage: 'resources', resourceFqns: [fqn] });
  expect(keep.manifest.resources.find(row => row.version === 'current')?.state.references)
    .toContainEqual({ kind: 'runtime-source-artifact', path: '/neutral/runtime/pending.mjs', digest });
  expect(keep.manifest.resources.find(row => row.version === 'last-successful')?.state.references)
    .toContainEqual({ kind: 'runtime-source-artifact', path: '/neutral/runtime/old.mjs', digest });
});
