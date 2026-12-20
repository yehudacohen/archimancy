import { createApplicationParentRuntimeObserver } from '../src/application-parent-runtime-observation.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import * as Effect from 'effect/Effect';
import type { CreatedResourceState } from 'alchemy/State/ResourceState';
import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { applicationAlchemyOperationalStateService } from '../src/operational-state.js';

const identity = applicationAlchemyOperationalIdentity({ application: 'notes', name: 'development' });
const resource: CreatedResourceState = {
  resourceType: 'Fixture.Resource', namespace: undefined, fqn: 'scope/row', logicalId: 'row',
  instanceId: 'original-instance', providerVersion: 1, status: 'created', downstream: [], bindings: [],
  props: { at: new Date('2026-01-01T00:00:00Z') }, attr: { id: 'physical-original' },
};

it('round-trips Alchemy resource/output state across lease epochs and preserves other stages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-operational-state-'));
  const first = await acquireApplicationAlchemyOperationalLease(root, identity, { owner: 'first' });
  try {
    const service = applicationAlchemyOperationalStateService(first);
    const request = { stack: identity.key, stage: 'development', fqn: resource.fqn };
    await Effect.runPromise(service.set({ ...request, value: resource }));
    await Effect.runPromise(service.setOutput({ ...request, value: null }));
    await Effect.runPromise(service.setOutput({ stack: identity.key, stage: 'other', value: { ready: true } }));
    expect(await Effect.runPromise(service.get(request))).toEqual(resource);
    expect(await Effect.runPromise(service.getOutput(request))).toBeNull();
    expect(await Effect.runPromise(service.listStacks())).toEqual([identity.key]);
    expect(await Effect.runPromise(service.listStages(identity.key))).toEqual(['development', 'other']);
    await first.release();
    const second = await acquireApplicationAlchemyOperationalLease(root, identity, { owner: 'second' });
    try {
      const restored = applicationAlchemyOperationalStateService(second);
      expect(await Effect.runPromise(restored.get(request))).toEqual(resource);
      expect(await Effect.runPromise(restored.list(request))).toEqual([resource.fqn]);
      await Effect.runPromise(restored.delete(request));
      expect(await Effect.runPromise(restored.list(request))).toEqual([]);
      await Effect.runPromise(restored.deleteStack({ stack: identity.key, stage: 'development' }));
      expect(await Effect.runPromise(restored.getOutput(request))).toBeUndefined();
      expect(await Effect.runPromise(restored.getOutput({ stack: identity.key, stage: 'other' }))).toEqual({ ready: true });
      await Effect.runPromise(restored.deleteStack({ stack: identity.key }));
      expect(await Effect.runPromise(restored.listStacks())).toEqual([]);
    } finally { await second.release(); }
  } finally { await first.release(); await rm(root, { recursive: true, force: true }); }
});

it('rejects stale resource/output writes and deletion after takeover', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-stale-resource-'));
  let now = 1000;
  const first = await acquireApplicationAlchemyOperationalLease(root, identity, { owner: 'first', ttlMs: 100, now: () => now });
  const stale = applicationAlchemyOperationalStateService(first);
  const request = { stack: identity.key, stage: 'development', fqn: resource.fqn };
  await Effect.runPromise(stale.set({ ...request, value: resource }));
  now = 1100;
  const second = await acquireApplicationAlchemyOperationalLease(root, identity, { owner: 'second', ttlMs: 100, now: () => now });
  try {
    await expect(Effect.runPromise(stale.set({ ...request, value: { ...resource, attr: { id: 'stale' } } }))).rejects.toThrow('authority was lost');
    await expect(Effect.runPromise(stale.setOutput({ ...request, value: { stale: true } }))).rejects.toThrow('authority was lost');
    await expect(Effect.runPromise(stale.delete(request))).rejects.toThrow('authority was lost');
    await expect(Effect.runPromise(stale.deleteStack(request))).rejects.toThrow('authority was lost');
    expect(await Effect.runPromise(applicationAlchemyOperationalStateService(second).get(request))).toEqual(resource);
  } finally {
    await expect(first.release()).rejects.toThrow('ownership was lost');
    await second.release(); await rm(root, { recursive: true, force: true });
  }
});

it('rejects foreign stack access and credential persistence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-state-authority-'));
  const lease = await acquireApplicationAlchemyOperationalLease(root, identity, { owner: 'owner' });
  try {
    const service = applicationAlchemyOperationalStateService(lease);
    await expect(Effect.runPromise(service.setOutput({ stack: 'foreign', stage: 'local', value: {} }))).rejects.toThrow('another deployment');
    await expect(Effect.runPromise(service.setOutput({ stack: identity.key, stage: 'local', value: { password: 'fixture-private' } }))).rejects.toThrow('credential material');
    expect(await Effect.runPromise(service.listStacks())).toEqual([]);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('attributes real operational-state roundtrips without exposing persisted values or changing custody', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-state-observation-'));
  const lease = await acquireApplicationAlchemyOperationalLease(root, identity, { owner: 'observer' });
  const observer = createApplicationParentRuntimeObserver();
  try {
    await observer.run(async () => {
      const service = applicationAlchemyOperationalStateService(lease);
      const request = { stack: identity.key, stage: 'local', value: { label: 'neutral-record-content', ready: true } };
      await Effect.runPromise(service.setOutput(request));
      expect(await Effect.runPromise(service.getOutput(request))).toEqual(request.value);
      await expect(Effect.runPromise(service.setOutput({ ...request, value: { password: 'neutral-rejected-private-value' } })))
        .rejects.toThrow('credential material');
      expect(await Effect.runPromise(service.getOutput(request))).toEqual(request.value);
    });
    const observation = observer.snapshot();
    expect(observation.synchronousSections.map(value => value.section)).toEqual(expect.arrayContaining([
      'state-credential-check', 'state-encode', 'state-decode', 'record-json-roundtrip',
    ]));
    expect(JSON.stringify(observation)).not.toContain('neutral-record-content');
    expect(JSON.stringify(observation)).not.toContain('neutral-rejected-private-value');
  } finally { observer.close(); await lease.release(); await rm(root, { recursive: true, force: true }); }
});
