// typecast-file-boundary: Schema execution is outside the persisted receipt-policy fixture.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EffectContractError as CoreEffectContractError, type RuntimeSchema } from '@archimancy/core';
import { type EffectContract, EffectContractError, EffectContractSchemaVersion, type EffectReceipt, EffectReceiptSchemaVersion } from '@archimancy/deployment-contract';
import { EffectContractError as OperationsEffectContractError } from '@archimancy/operations';
import { expect, it } from 'vitest';
import { appendApplicationAlchemyOperationalEffectReceipt as append, readApplicationAlchemyOperationalEffectReceipts as read } from '../src/operational-effect-receipts.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';

const identity = {
  effect: { application: 'native-app', capability: 'Database', method: 'initialize', revision: 'v1' },
  scope: 'database.primary', logicalId: 'initialize-1', attemptId: 'attempt-1', causalExecutionId: 'deployment-1',
};
const admitted: EffectReceipt = {
  apiVersion: EffectReceiptSchemaVersion, identity, receiptId: 'admitted-1',
  recordedAt: '2026-09-06T12:00:00.000Z', status: 'admitted', admittedAt: '2026-09-06T12:00:00.000Z',
};
const unknown: EffectReceipt = {
  apiVersion: EffectReceiptSchemaVersion, identity, receiptId: 'unknown-1', predecessorReceiptId: 'admitted-1',
  recordedAt: '2026-09-06T12:00:01.000Z', status: 'unknown',
  lastEvidence: { source: 'database-provider', observedAt: '2026-09-06T12:00:01.000Z' },
};

it('shares protocol errors, persists unknown outcomes across leases and rejects terminal rewrites', async () => {
  expect(EffectContractError).toBe(CoreEffectContractError);
  expect(EffectContractError).toBe(OperationsEffectContractError);
  const root = await mkdtemp(join(tmpdir(), 'effect-receipts-'));
  const deployment = applicationAlchemyOperationalIdentity({ application: 'native-app', name: 'development' });
  let lease = await acquireApplicationAlchemyOperationalLease(root, deployment, { owner: 'first' });
  try {
    expect(await append({ lease, expectedRevision: 0, receipt: admitted })).toBe(1);
    expect(await append({ lease, expectedRevision: 1, receipt: unknown })).toBe(2);
    await expect(append({ lease, expectedRevision: 2, receipt: { ...admitted, receiptId: 'unsafe-retry', predecessorReceiptId: 'unknown-1', recordedAt: '2026-09-06T12:00:02.000Z' } })).rejects.toBeInstanceOf(EffectContractError);
    await lease.release();
    lease = await acquireApplicationAlchemyOperationalLease(root, deployment, { owner: 'second' });
    expect((await read(lease, { ...identity, attemptId: 'observation-2' })).receipts.map(receipt => receipt.status)).toEqual(['admitted', 'unknown']);
    const succeeded: EffectReceipt = { apiVersion: EffectReceiptSchemaVersion, identity, receiptId: 'succeeded-1', predecessorReceiptId: 'unknown-1', recordedAt: '2026-09-06T12:00:02.000Z', status: 'succeeded', result: { resource: 'database.primary' } };
    expect(await append({ lease, expectedRevision: 2, receipt: succeeded })).toBe(3);
    await expect(append({ lease, expectedRevision: 3, receipt: { ...unknown, receiptId: 'late-unknown', predecessorReceiptId: 'succeeded-1', recordedAt: '2026-09-06T12:00:03.000Z' } })).rejects.toBeInstanceOf(EffectContractError);
    expect((await read(lease, identity)).revision).toBe(3);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('rejects stale revisions, expired authority, foreign applications and credential material', async () => {
  const root = await mkdtemp(join(tmpdir(), 'effect-receipts-'));
  let now = 1000;
  const lease = await acquireApplicationAlchemyOperationalLease(root, applicationAlchemyOperationalIdentity({ application: 'native-app', name: 'development' }), { owner: 'owner', now: () => now, ttlMs: 1000 });
  try {
    const races = await Promise.allSettled([append({ lease, expectedRevision: 0, receipt: admitted }), append({ lease, expectedRevision: 0, receipt: { ...admitted, receiptId: 'competitor' } })]);
    expect(races.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(races.filter(result => result.status === 'rejected')).toHaveLength(1);
    await expect(append({ lease, expectedRevision: 0, receipt: unknown })).rejects.toThrow('revision');
    await expect(read(lease, { ...identity, effect: { ...identity.effect, application: 'foreign' } })).rejects.toThrow('different application');
    const secret: EffectReceipt = { ...admitted, receiptId: 'secret', status: 'succeeded', result: { password: 'fixture-secret' } };
    await expect(append({ lease, expectedRevision: 1, receipt: secret })).rejects.toThrow('credential material');
    now = 2000;
    await expect(append({ lease, expectedRevision: 1, receipt: unknown })).rejects.toThrow('expired');
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('refuses valid receipt history stored under the wrong logical identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'effect-receipts-'));
  const lease = await acquireApplicationAlchemyOperationalLease(root, applicationAlchemyOperationalIdentity({ application: 'native-app', name: 'development' }), { owner: 'owner' });
  try {
    await append({ lease, expectedRevision: 0, receipt: admitted });
    const keys = await lease.listRecordKeys('effect-receipts/v1/');
    expect(keys).toHaveLength(1);
    const key = keys[0];
    if (!key) throw new Error('Missing persisted receipt record.');
    await lease.commitRecord({ key, expectedRevision: 1, value: [{ ...admitted, identity: { ...identity, logicalId: 'different-operation' } }] });
    await expect(read(lease, identity)).rejects.toThrow('does not match its record');
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('retains policy-validated retry history under one logical record across lease reopening', async () => {
  const root = await mkdtemp(join(tmpdir(), 'effect-receipt-retry-'));
  const deployment = applicationAlchemyOperationalIdentity({ application: 'native-app', name: 'development' });
  let lease = await acquireApplicationAlchemyOperationalLease(root, deployment, { owner: 'first' });
  const schema = {} as RuntimeSchema<object>;
  const contract: EffectContract<object, object> = {
    apiVersion: EffectContractSchemaVersion, identity: identity.effect, input: schema, result: schema,
    guarantees: ['receipted'], authority: { operationId: 'database.initialize', reauthorizeOnRetry: true },
    idempotency: { mode: 'none' }, fencing: { mode: 'none' },
    receipt: { authority: 'provider', observation: 'byLogicalIdentity' }, cancellation: { mode: 'unsupported' },
    retry: { mode: 'afterProvenAbsent', maximumAttempts: 2 },
  };
  try {
    await append({ lease, expectedRevision: 0, receipt: admitted, contract });
    await append({ lease, expectedRevision: 1, receipt: unknown, contract });
    const time = '2026-09-06T12:00:02.000Z';
    const absent: EffectReceipt = { apiVersion: EffectReceiptSchemaVersion, identity, receiptId: 'absent-1', predecessorReceiptId: 'unknown-1', recordedAt: time, status: 'absent', observedAt: time, evidence: { source: 'provider.lookup', observedAt: time }, safeToRetry: true };
    await append({ lease, expectedRevision: 2, receipt: absent, contract });
    const retry: EffectReceipt = { ...admitted, receiptId: 'admitted-2', predecessorReceiptId: 'absent-1', recordedAt: time, admittedAt: time, identity: { ...identity, attemptId: 'attempt-2' } };
    await expect(append({ lease, expectedRevision: 3, receipt: retry })).rejects.toThrow('declared retryable effect contract');
    expect(await append({ lease, expectedRevision: 3, receipt: retry, contract })).toBe(4);
    await lease.release();
    lease = await acquireApplicationAlchemyOperationalLease(root, deployment, { owner: 'second' });
    await expect(read(lease, identity)).rejects.toThrow('declared retryable effect contract');
    const retained = await read(lease, identity, { contract });
    expect(retained.revision).toBe(4);
    expect(retained.receipts.map(receipt => receipt.status)).toEqual(['admitted', 'unknown', 'absent', 'admitted']);
    expect(retained.receipts.at(-1)?.identity.attemptId).toBe('attempt-2');
    expect(await lease.listRecordKeys('effect-receipts/v1/')).toHaveLength(1);
    await expect(read(lease, identity, { contract: { ...contract, identity: { ...identity.effect, revision: 'v2' } } })).rejects.toThrow('contract revision');
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});
