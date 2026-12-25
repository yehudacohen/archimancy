import type { RuntimeSchema } from '@archimancy/core';
import {
  type EffectContract,
  EffectContractSchemaVersion,
  defineCapabilityMethod,
} from '@archimancy/operations';
import { normalizeSchema } from '@archimancy/sdk';
import { type } from 'arktype';

export interface CreditInput {
  readonly ticketId: string;
  readonly amountCents: number;
}

export type CreditResult = {
  readonly creditId: string;
  readonly amountCents: number;
};

/** Minimal client boundary implemented by an external billing ledger. */
export interface CreditLedgerClient {
  issueCredit(input: {
    readonly idempotencyKey: string;
    readonly ticketId: string;
    readonly amountCents: number;
  }): Promise<CreditResult>;
  findCreditByKey(idempotencyKey: string): Promise<CreditResult | undefined>;
}

const creditInputSchema: RuntimeSchema<CreditInput> = normalizeSchema(
  type({
    ticketId: 'string >= 1',
    amountCents: 'number.integer > 0',
  }),
  'credits.issueCredit.input',
);

const creditResultSchema: RuntimeSchema<CreditResult> = normalizeSchema(
  type({
    creditId: 'string >= 1',
    amountCents: 'number.integer > 0',
  }),
  'credits.issueCredit.result',
);

export const issueCreditContract: EffectContract<CreditInput, CreditResult> = {
  apiVersion: EffectContractSchemaVersion,
  identity: {
    application: 'support',
    capability: 'Credits',
    method: 'issueCredit',
    revision: 'v1',
  },
  input: creditInputSchema,
  result: creditResultSchema,
  guarantees: ['idempotent', 'receipted'],
  authority: {
    operationId: 'credits.issue',
    reauthorizeOnRetry: false,
  },
  idempotency: {
    mode: 'logicalIdentity',
    providerKey: 'Idempotency-Key',
  },
  fencing: { mode: 'none' },
  receipt: {
    authority: 'provider',
    observation: 'byLogicalIdentity',
  },
  cancellation: { mode: 'unsupported' },
  retry: {
    mode: 'idempotent',
    maximumAttempts: 3,
  },
};

export const issueCreditMethod = defineCapabilityMethod<
  CreditInput,
  CreditResult,
  CreditLedgerClient
>({
  effect: issueCreditContract,
  async invoke(input, ledger, context) {
    return ledger.issueCredit({
      idempotencyKey: context.identity.logicalId,
      ticketId: input.ticketId,
      amountCents: input.amountCents,
    });
  },
  async observe(identity, _providerReceipt, ledger) {
    const observedAt = new Date().toISOString();
    const existing = await ledger.findCreditByKey(identity.logicalId);
    if (existing) {
      return {
        status: 'succeeded',
        result: existing,
        evidence: {
          source: 'credit-ledger',
          observedAt,
          reference: existing.creditId,
        },
      };
    }
    return {
      status: 'absent',
      evidence: {
        source: 'credit-ledger',
        observedAt,
      },
    };
  },
});
