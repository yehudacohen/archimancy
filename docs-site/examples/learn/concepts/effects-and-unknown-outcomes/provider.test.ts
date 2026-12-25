import {
  appendEffectReceipt,
  defineCapabilityMethod,
  type EffectInvocationIdentity,
  type EffectReceipt,
  EffectReceiptSchemaVersion,
} from '@archimancy/operations';
import { describe, expect, it } from 'vitest';
import {
  type CreditLedgerClient,
  type CreditResult,
  issueCreditContract,
  issueCreditMethod,
} from './provider.js';

function inMemoryLedger(): CreditLedgerClient {
  const issued = new Map<string, CreditResult>();
  return {
    async issueCredit({ idempotencyKey, amountCents }) {
      const existing = issued.get(idempotencyKey);
      if (existing) return existing;
      const created: CreditResult = {
        creditId: `credit-${issued.size + 1}`,
        amountCents,
      };
      issued.set(idempotencyKey, created);
      return created;
    },
    async findCreditByKey(idempotencyKey) {
      return issued.get(idempotencyKey);
    },
  };
}

const identity: EffectInvocationIdentity = {
  effect: issueCreditContract.identity,
  scope: 'organization:acme',
  logicalId: 'credit:T-1',
  attemptId: 'attempt-1',
  causalExecutionId: 'workflow:refund-T-1',
  causalPrincipalId: 'principal:agent-1',
};

describe('effect contract provider example', () => {
  it('invokes idempotently under logicalId and observes absence before success', async () => {
    const ledger = inMemoryLedger();
    const before = await issueCreditMethod.observe?.(
      identity,
      undefined,
      ledger,
    );
    expect(before?.status).toBe('absent');

    const first = await issueCreditMethod.invoke(
      { ticketId: 'T-1', amountCents: 2500 },
      ledger,
      { identity, frameworkEpoch: 1 },
    );
    const retry = await issueCreditMethod.invoke(
      { ticketId: 'T-1', amountCents: 2500 },
      ledger,
      { identity: { ...identity, attemptId: 'attempt-2' }, frameworkEpoch: 2 },
    );
    expect(retry).toEqual(first);

    const after = await issueCreditMethod.observe?.(
      identity,
      undefined,
      ledger,
    );
    expect(after).toMatchObject({
      status: 'succeeded',
      result: first,
      evidence: { source: 'credit-ledger', reference: first.creditId },
    });
  });

  it('tracks immutable outcome history across unknown -> absent -> admitted -> succeeded', () => {
    const admitted1: EffectReceipt = {
      apiVersion: EffectReceiptSchemaVersion,
      receiptId: 'r-1',
      identity,
      recordedAt: '2026-12-20T12:00:00.000Z',
      status: 'admitted',
      admittedAt: '2026-12-20T12:00:00.000Z',
    };
    const unknown: EffectReceipt = {
      apiVersion: EffectReceiptSchemaVersion,
      receiptId: 'r-2',
      predecessorReceiptId: 'r-1',
      identity,
      recordedAt: '2026-12-20T12:00:05.000Z',
      status: 'unknown',
      lastEvidence: {
        source: 'credit-ledger-client',
        observedAt: '2026-12-20T12:00:05.000Z',
        details: { reason: 'connection dropped before reply' },
      },
    };
    const absent: EffectReceipt = {
      apiVersion: EffectReceiptSchemaVersion,
      receiptId: 'r-3',
      predecessorReceiptId: 'r-2',
      identity,
      recordedAt: '2026-12-20T12:00:06.000Z',
      status: 'absent',
      observedAt: '2026-12-20T12:00:06.000Z',
      safeToRetry: true,
      evidence: { source: 'credit-ledger', observedAt: '2026-12-20T12:00:06.000Z' },
    };
    const retryIdentity: EffectInvocationIdentity = {
      ...identity,
      attemptId: 'attempt-2',
    };
    const admitted2: EffectReceipt = {
      apiVersion: EffectReceiptSchemaVersion,
      receiptId: 'r-4',
      predecessorReceiptId: 'r-3',
      identity: retryIdentity,
      recordedAt: '2026-12-20T12:00:07.000Z',
      status: 'admitted',
      admittedAt: '2026-12-20T12:00:07.000Z',
    };
    const succeeded: EffectReceipt = {
      apiVersion: EffectReceiptSchemaVersion,
      receiptId: 'r-5',
      predecessorReceiptId: 'r-4',
      identity: retryIdentity,
      recordedAt: '2026-12-20T12:00:08.000Z',
      status: 'succeeded',
      result: { creditId: 'credit-1', amountCents: 2500 },
    };
    const history = appendEffectReceipt(
      appendEffectReceipt(
        appendEffectReceipt(
          appendEffectReceipt(appendEffectReceipt([], admitted1), unknown),
          absent,
        ),
        admitted2,
        { contract: issueCreditContract },
      ),
      succeeded,
    );
    expect(history.map((entry) => entry.status)).toEqual([
      'admitted',
      'unknown',
      'absent',
      'admitted',
      'succeeded',
    ]);
    expect(() =>
      appendEffectReceipt(history, {
        apiVersion: EffectReceiptSchemaVersion,
        receiptId: 'r-6',
        predecessorReceiptId: 'r-5',
        identity: retryIdentity,
        recordedAt: '2026-12-20T12:00:09.000Z',
        status: 'failed',
        error: { name: 'LateTimeout', message: 'cannot overwrite success', retryable: false },
      }),
    ).toThrow(/cannot transition from succeeded to failed/u);
  });

  it('refuses a provider that declares idempotent/receipted guarantees without an observer', () => {
    expect(() =>
      defineCapabilityMethod({
        effect: issueCreditContract,
        async invoke() {
          return { creditId: 'credit-1', amountCents: 2500 };
        },
      }),
    ).toThrow(/observer/u);
  });
});
