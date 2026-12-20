import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { admitApplicationAlchemyDeploymentTransition as admit, type ApplicationAlchemyDeploymentTransitionRequest } from '../src/operational-deployment-admission.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';

const request: ApplicationAlchemyDeploymentTransitionRequest = {
  operation: 'apply', applicationArtifactDigest: `sha256:${'1'.repeat(64)}`,
  implementationPlanDigest: `sha256:${'2'.repeat(64)}`, physicalPlanDigest: `sha256:${'3'.repeat(64)}`,
  executionRequirementsDigest: `sha256:${'5'.repeat(64)}`,
};
const deployment = applicationAlchemyOperationalIdentity({ application: 'app', name: 'owned' });
const authorize = async () => {};

it('requires complete execution identity and preserves older admission without silently upgrading it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'transition-admission-completeness-'));
  const lease = await acquireApplicationAlchemyOperationalLease(root, deployment, { owner: 'owner' });
  try {
    const { executionRequirementsDigest: _requirements, ...olderRequest } = request;
    await expect(Reflect.apply(admit, undefined, [{ lease, request: olderRequest, authorize }]))
      .rejects.toThrow('exact admitted artifact digests');
    expect(await lease.listRecordKeys('')).toEqual([]);
    const key = 'deployment-transition/v1/initial';
    const value = {
      version: 'archimancy.deploymentTransitionAdmission/v1',
      transitionId: '00000000-0000-4000-8000-000000000001', request: olderRequest,
    };
    await lease.commitRecord({ key, expectedRevision: 0, value });
    await expect(admit({ lease, request, authorize })).rejects.toThrow('recover the original artifacts');
    expect(await lease.readRecord(key)).toEqual({ revision: 1, value });
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('retains one transition after reopening, including lost commit acknowledgement, and rejects changed artifacts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'transition-admission-'));
  let lease = await acquireApplicationAlchemyOperationalLease(root, deployment, { owner: 'first' });
  try {
    await expect(admit({ request, authorize, lease: { ...lease, async commitRecord(input) {
      await lease.commitRecord(input);
      throw new Error('Controlled lost acknowledgement');
    } } })).rejects.toThrow('lost acknowledgement');
    const [key] = await lease.listRecordKeys('deployment-transition/v1/');
    if (!key) throw new Error('Missing transition');
    const original = await lease.readRecord(key);
    await lease.release();
    lease = await acquireApplicationAlchemyOperationalLease(root, deployment, { owner: 'recovered' });
    const recovered = await admit({ lease, request, authorize });
    expect(original).toMatchObject({ revision: 1, value: recovered });
    for (const field of ['applicationArtifactDigest', 'implementationPlanDigest', 'physicalPlanDigest', 'executionRequirementsDigest']) {
      await expect(admit({ lease, request: { ...request, [field]: `sha256:${'4'.repeat(64)}` }, authorize }))
        .rejects.toThrow('recover the original artifacts');
    }
    expect(await lease.readRecord(key)).toEqual(original);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('does not persist denied admission and captures the request before authorization callbacks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'transition-admission-grants-'));
  const lease = await acquireApplicationAlchemyOperationalLease(root, deployment, { owner: 'owner' });
  try {
    await expect(admit({ lease, request, authorize: async () => { throw new Error('private-denial'); } }))
      .rejects.toThrow('authorization was denied');
    expect(await lease.listRecordKeys('')).toEqual([]);
    const source = { ...request };
    const admitted = await admit({ lease, request: source, authorize: async observed => {
      expect(observed.deployment.key).toBe(deployment.key);
      expect(observed.request).toEqual(request);
      source.physicalPlanDigest = `sha256:${'9'.repeat(64)}`;
      source.executionRequirementsDigest = `sha256:${'9'.repeat(64)}`;
    } });
    expect(admitted.request).toEqual(request);
    expect(Object.isFrozen(admitted.request)).toBe(true);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('atomically refuses existing state arriving after inspection, including tombstones', async () => {
  for (const value of [{ retained: true }, null]) {
    const root = await mkdtemp(join(tmpdir(), 'transition-admission-existing-'));
    const lease = await acquireApplicationAlchemyOperationalLease(root, deployment, { owner: 'owner' });
    try {
      let checks = 0;
      await expect(admit({ lease, request, authorize: async () => {
        if (++checks === 2) await lease.commitRecord({ key: 'prior-state', expectedRevision: 0, value });
      } })).rejects.toThrow('revision changed');
      expect(await lease.listRecordKeys('deployment-transition/v1/')).toEqual([]);
      expect(await lease.readRecord('prior-state')).toMatchObject({ revision: 1, value });
    } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
  }
});

it('does not mint another transition after disclosure revocation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'transition-admission-disclosure-'));
  const lease = await acquireApplicationAlchemyOperationalLease(root, deployment, { owner: 'owner' });
  try {
    let checks = 0;
    await expect(admit({ lease, request, authorize: async () => {
      if (++checks === 3) throw new Error('revoked after persistence');
    } })).rejects.toThrow('authorization was denied');
    const [key] = await lease.listRecordKeys('deployment-transition/v1/');
    if (!key) throw new Error('Missing transition');
    const original = await lease.readRecord(key);
    const recovered = await admit({ lease, request, authorize });
    expect(original).toMatchObject({ revision: 1, value: recovered });
    expect(await lease.readRecord(key)).toEqual(original);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});
