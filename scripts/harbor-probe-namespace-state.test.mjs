import { test, expect } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationAlchemyStateService } from '../packages/deployment-alchemy/dist/index.js';
import { trustedHarborProbeNamespaceUid } from './harbor-probe-namespace-state.mjs';

const Effect = createRequire(new URL('../packages/deployment-alchemy/package.json', import.meta.url))('effect/Effect');

test('deletes a probe Namespace only with one matching persisted TypeKro creation UID', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-harbor-namespace-state-'));
  const deploymentPlan = { stack: { key: 'probe-stack' }, stage: 'installation' };
  const namespace = 'archimancy-harbor-probe-test';
  const liveNamespace = { metadata: { name: namespace, uid: 'created-by-graph' } };
  const input = { directory, deploymentPlan, namespace, liveNamespace };
  const service = applicationAlchemyStateService({ root: join(directory, '.archimancy', 'state', 'alchemy') });
  const scope = { stack: deploymentPlan.stack.key, stage: deploymentPlan.stage };
  const state = (fqn, uid, status = 'created') => ({
    resourceType: 'TypeKro.KroResource', fqn, logicalId: fqn, status,
    attr: { deployedResource: { kind: 'Namespace', metadata: { name: namespace, uid } } },
  });
  try {
    expect(await trustedHarborProbeNamespaceUid(input)).toBeUndefined();
    await Effect.runPromise(service.set({ ...scope, fqn: 'namespace', value: state('namespace', 'created-by-graph') }));
    expect(await trustedHarborProbeNamespaceUid(input)).toBe('created-by-graph');
    expect(await trustedHarborProbeNamespaceUid({ ...input,
      liveNamespace: { metadata: { name: namespace, uid: 'created-by-another-actor' } } })).toBeUndefined();
    expect(await trustedHarborProbeNamespaceUid({ ...input,
      observedAfterApplyUid: 'replaced-after-apply' })).toBeUndefined();
    await Effect.runPromise(service.set({ ...scope, fqn: 'namespace-two',
      value: state('namespace-two', 'created-by-graph') }));
    expect(await trustedHarborProbeNamespaceUid(input)).toBeUndefined();
    await Effect.runPromise(service.delete({ ...scope, fqn: 'namespace-two' }));
    await Effect.runPromise(service.set({ ...scope, fqn: 'namespace',
      value: state('namespace', 'created-by-graph', 'creating') }));
    expect(await trustedHarborProbeNamespaceUid(input)).toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
