// typecast-file-boundary: Schema execution is outside these receipt-policy tests; only the provider metadata is exercised.
import { expect, it } from 'vitest';
import { appendEffectReceipt, defineEffectContract, type EffectContract, EffectContractSchemaVersion, type EffectReceipt, EffectReceiptSchemaVersion } from '../src/effect-contracts.js';
import type { RuntimeSchema } from '../src/schema.js';

const schema = {} as RuntimeSchema<object>;
const identity = {
  effect: { application: 'app', capability: 'Database', method: 'initialize', revision: 'v1' },
  scope: 'database.primary', logicalId: 'initialize-1', attemptId: 'attempt-1', causalExecutionId: 'deployment-1',
};
const time = '2026-09-06T12:00:00.000Z';
const admitted: EffectReceipt = { apiVersion: EffectReceiptSchemaVersion, identity, receiptId: 'admitted-1', recordedAt: time, status: 'admitted', admittedAt: time };
const unknown: EffectReceipt = { apiVersion: EffectReceiptSchemaVersion, identity, receiptId: 'unknown-1', predecessorReceiptId: 'admitted-1', recordedAt: time, status: 'unknown', lastEvidence: { source: 'provider', observedAt: time } };
const absent: EffectReceipt = { apiVersion: EffectReceiptSchemaVersion, identity, receiptId: 'absent-1', predecessorReceiptId: 'unknown-1', recordedAt: time, status: 'absent', observedAt: time, evidence: { source: 'provider.lookup', observedAt: time }, safeToRetry: true };
const retry: EffectReceipt = { ...admitted, receiptId: 'admitted-2', predecessorReceiptId: 'absent-1', identity: { ...identity, attemptId: 'attempt-2' } };
const contract: EffectContract<object, object> = {
  apiVersion: EffectContractSchemaVersion, identity: identity.effect, input: schema, result: schema,
  guarantees: ['receipted'], authority: { operationId: 'database.initialize', reauthorizeOnRetry: true },
  idempotency: { mode: 'none' }, fencing: { mode: 'none' },
  receipt: { authority: 'provider', observation: 'byLogicalIdentity' }, cancellation: { mode: 'unsupported' },
  retry: { mode: 'afterProvenAbsent', maximumAttempts: 2 },
};
const history = [admitted, unknown, absent].reduce<readonly EffectReceipt[]>((prior, receipt) => appendEffectReceipt(prior, receipt), []);

it('admits a bounded new attempt after observed absence without changing logical identity or history', () => {
  const next = appendEffectReceipt(history, retry, { contract });
  expect(next).toHaveLength(4);
  expect(history).toHaveLength(3);
  expect(next.at(-1)?.identity.logicalId).toBe(identity.logicalId);
  expect(next.at(-1)?.identity.attemptId).toBe('attempt-2');
  const unknown2: EffectReceipt = { ...unknown, identity: retry.identity, receiptId: 'unknown-2', predecessorReceiptId: 'admitted-2' };
  const absent2: EffectReceipt = { ...absent, identity: retry.identity, receiptId: 'absent-2', predecessorReceiptId: 'unknown-2' };
  const twiceAbsent = appendEffectReceipt(appendEffectReceipt(next, unknown2, { contract }), absent2, { contract });
  expect(() => appendEffectReceipt(twiceAbsent, { ...retry, receiptId: 'admitted-3', predecessorReceiptId: 'absent-2', identity: { ...identity, attemptId: 'attempt-3' } }, { contract })).toThrow('maximumAttempts');
  expect(() => appendEffectReceipt(twiceAbsent, { ...retry, receiptId: 'reused', predecessorReceiptId: 'absent-2', identity }, { contract })).toThrow('new attempt ID');
});

it('requires the matching retryable contract and refuses unknown redispatch or attempt relabeling', () => {
  expect(() => appendEffectReceipt(history, retry)).toThrow('declared retryable effect contract');
  expect(() => appendEffectReceipt(history, retry, { contract: { ...contract, retry: { mode: 'never', maximumAttempts: 1 } } })).toThrow('declared retryable effect contract');
  expect(() => appendEffectReceipt(history, retry, { contract: { ...contract, identity: { ...identity.effect, revision: 'v2' } } })).toThrow('contract revision');
  expect(() => appendEffectReceipt(history, { ...retry, identity }, { contract })).toThrow('new attempt ID');
  expect(() => appendEffectReceipt(history.slice(0, 2), { ...retry, predecessorReceiptId: 'unknown-1' }, { contract })).toThrow('cannot transition from unknown');
  expect(() => appendEffectReceipt([admitted], { ...unknown, identity: retry.identity }, { contract })).toThrow('attempt identity changed');
});

it('snapshots retry metadata when defining the provider contract', () => {
  const mutable = { ...contract, identity: { ...identity.effect }, retry: { ...contract.retry }, authority: { ...contract.authority } };
  const defined = defineEffectContract(mutable);
  mutable.retry.maximumAttempts = 99;
  mutable.identity.revision = 'changed';
  mutable.authority.reauthorizeOnRetry = false;
  expect(defined.retry.maximumAttempts).toBe(2);
  expect(defined.identity.revision).toBe('v1');
  expect(defined.authority.reauthorizeOnRetry).toBe(true);
  expect(Object.isFrozen(defined.retry)).toBe(true);
});
