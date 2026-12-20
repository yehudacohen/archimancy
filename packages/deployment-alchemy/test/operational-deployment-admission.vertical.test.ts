import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EffectReceiptSchemaVersion } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { admitApplicationAlchemyDeploymentOperation as admit, readApplicationAlchemyDeploymentOperation as recover } from '../src/operational-deployment-admission.js';
import { appendApplicationAlchemyOperationalEffectReceipt as append, readApplicationAlchemyOperationalEffectReceipts as read } from '../src/operational-effect-receipts.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';

const binding = {
  transitionId: 'original-transition', implementationId: 'database.primary', operation: 'apply',
  planDigest: `sha256:${'1'.repeat(64)}`,
  inputDigest: `sha256:${'3'.repeat(64)}`,
  effect: { application: 'app', capability: 'NativePostgresDeployment', method: 'apply', revision: 'v1' },
  causalPrincipalId: 'operator',
} satisfies Omit<Parameters<typeof admit>[0], 'lease'>;

it('reads missing or retained operation identity without creating or rewriting state', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deployment-admission-read-'));
  const deployment = applicationAlchemyOperationalIdentity({ application: 'app', name: 'owned' });
  const lease = await acquireApplicationAlchemyOperationalLease(root, deployment, { owner: 'reader' });
  const readOnlyLease = { ...lease, commitRecord: async () => { throw new Error('Read must not commit'); } };
  try {
    expect(await recover({ lease: readOnlyLease, ...binding })).toBeUndefined();
    expect(await lease.listRecordKeys('')).toEqual([]);
    const admitted = await admit({ lease, ...binding });
    const keys = await lease.listRecordKeys('');
    const before = await Promise.all(keys.map(key => lease.readRecord(key)));
    expect(await recover({ lease: readOnlyLease, ...binding })).toEqual(admitted);
    expect(await recover({ lease: readOnlyLease, ...binding, operation: 'readiness' })).toBeUndefined();
    await expect(recover({ lease: readOnlyLease, ...binding, inputDigest: `sha256:${'8'.repeat(64)}` })).rejects.toThrow('admission changed');
    expect(await lease.listRecordKeys('')).toEqual(keys);
    expect(await Promise.all(keys.map(key => lease.readRecord(key)))).toEqual(before);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('recovers the original operation after lease reopening and rejects changed plan, provider and principal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deployment-admission-'));
  const deployment = applicationAlchemyOperationalIdentity({ application: 'app', name: 'owned' });
  let lease = await acquireApplicationAlchemyOperationalLease(root, deployment, { owner: 'first' });
  try {
    const original = await admit({ lease, ...binding });
    const recordedAt = '2026-09-07T04:00:00.000Z';
    await append({ lease, expectedRevision: 0, receipt: {
      apiVersion: EffectReceiptSchemaVersion, identity: original, receiptId: 'first-admission',
      recordedAt, status: 'admitted', admittedAt: recordedAt,
    } });
    await append({ lease, expectedRevision: 1, receipt: {
      apiVersion: EffectReceiptSchemaVersion, identity: original, receiptId: 'uncertain',
      predecessorReceiptId: 'first-admission', recordedAt, status: 'unknown',
      lastEvidence: { source: 'controlled-provider', observedAt: recordedAt },
    } });
    await lease.release();
    lease = await acquireApplicationAlchemyOperationalLease(root, deployment, { owner: 'recovered' });
    const recovered = await recover({ lease, ...binding });
    expect(recovered).toEqual(original);
    if (!recovered) throw new Error('Missing original admission');
    expect((await read(lease, recovered)).receipts.map(receipt => receipt.status))
      .toEqual(['admitted', 'unknown']);
    for (const changed of [
      { planDigest: `sha256:${'2'.repeat(64)}` },
      { inputDigest: `sha256:${'4'.repeat(64)}` },
      { effect: { ...binding.effect, revision: 'v2' } },
      { causalPrincipalId: 'another-operator' },
    ]) {
      await expect(admit({ lease, ...binding, ...changed })).rejects.toThrow('recover the original');
    }
    expect(await lease.listRecordKeys('deployment-operations/v1/')).toHaveLength(1);
    expect(await admit({ lease, ...binding })).toEqual(original);
    expect(Object.isFrozen(original.effect)).toBe(true);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('commits at most one concurrent admission and gives a losing caller the durable identity on reread', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deployment-admission-race-'));
  const lease = await acquireApplicationAlchemyOperationalLease(root,
    applicationAlchemyOperationalIdentity({ application: 'app', name: 'owned' }), { owner: 'owner' });
  try {
    const results = await Promise.allSettled([admit({ lease, ...binding }), admit({ lease, ...binding })]);
    const recovered = await admit({ lease, ...binding });
    const successes = results.filter(result => result.status === 'fulfilled');
    expect(successes.length).toBeGreaterThan(0);
    for (const result of successes) if (result.status === 'fulfilled') expect(result.value).toEqual(recovered);
    const keys = await lease.listRecordKeys('deployment-operations/v1/');
    expect(keys).toHaveLength(1);
    const [key] = keys;
    if (!key) throw new Error('Missing admission');
    expect((await lease.readRecord(key))?.revision).toBe(1);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('rejects foreign and expired authority and never replaces a corrupt stored identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deployment-admission-invalid-'));
  let now = 1000;
  const lease = await acquireApplicationAlchemyOperationalLease(root,
    applicationAlchemyOperationalIdentity({ application: 'app', name: 'owned' }), { owner: 'owner', now: () => now, ttlMs: 1000 });
  try {
    await expect(admit({ lease, ...binding, effect: { ...binding.effect, application: 'foreign' } })).rejects.toThrow('original transition');
    await admit({ lease, ...binding });
    const [key] = await lease.listRecordKeys('deployment-operations/v1/');
    if (!key) throw new Error('Missing admission');
    await lease.commitRecord({ key, expectedRevision: 1, value: { identity: 'invalid' } });
    await expect(admit({ lease, ...binding })).rejects.toThrow('recover the original');
    expect((await lease.readRecord(key))?.revision).toBe(2);
    now = 2000;
    await expect(admit({ lease, ...binding, transitionId: 'new-transition' })).rejects.toThrow('expired');
    expect(await lease.listRecordKeys('deployment-operations/v1/')).toHaveLength(1);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('projects only protocol fields before awaited admission, excluding mutable caller metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deployment-admission-capture-'));
  const lease = await acquireApplicationAlchemyOperationalLease(root,
    applicationAlchemyOperationalIdentity({ application: 'app', name: 'owned' }), { owner: 'owner' });
  const metadata = { note: 'private-before' };
  const effect = { ...binding.effect, metadata };
  try {
    const identity = await admit({ ...binding, effect, lease: {
      ...lease, async assertCurrent() {
        await Promise.resolve();
        metadata.note = 'private-after';
        effect.revision = 'mutated';
        await lease.assertCurrent();
      },
    } });
    expect(identity.effect).toEqual(binding.effect);
    const [key] = await lease.listRecordKeys('deployment-operations/v1/');
    if (!key) throw new Error('Missing admission');
    const stored = JSON.stringify(await lease.readRecord(key));
    expect(stored).not.toContain('metadata');
    expect(stored).not.toContain('private-');
    expect(stored).not.toContain('mutated');
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('recovers the committed identity when the admission acknowledgement is lost', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deployment-admission-ack-'));
  const deployment = applicationAlchemyOperationalIdentity({ application: 'app', name: 'owned' });
  let lease = await acquireApplicationAlchemyOperationalLease(root, deployment, { owner: 'first' });
  try {
    await expect(admit({ ...binding, lease: {
      ...lease, async commitRecord(input) {
        await lease.commitRecord(input);
        throw new Error('Controlled lost acknowledgement');
      },
    } })).rejects.toThrow('lost acknowledgement');
    const [key] = await lease.listRecordKeys('deployment-operations/v1/');
    if (!key) throw new Error('Missing admission');
    const committed = await lease.readRecord(key);
    await lease.release();
    lease = await acquireApplicationAlchemyOperationalLease(root, deployment, { owner: 'recovered' });
    const recovered = await admit({ ...binding, lease });
    expect(committed).toMatchObject({ revision: 1, value: { identity: recovered } });
    expect(await lease.readRecord(key)).toEqual(committed);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});
