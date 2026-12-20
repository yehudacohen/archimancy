// typecast-file-boundary: Persisted JSON receipt arrays are replayed through the shared portable validator before use.
import {
  appendEffectReceipt,
  defineEffectContract,
  digestApplicationDeploymentValue,
  type EffectContract,
  type EffectInvocationIdentity,
  type EffectReceipt,
  validateEffectInvocationIdentity,
} from '@archimancy/deployment-contract';
import type { ApplicationAlchemyOperationalLease } from './operational-lease.js';
import { assertCredentialSafeState } from './state-credential-guard.js';

/** @internal One portable receipt chain, stored under the active operational epoch. */
export async function readApplicationAlchemyOperationalEffectReceipts(
  lease: ApplicationAlchemyOperationalLease,
  identity: EffectInvocationIdentity,
  options?: { readonly contract: EffectContract<object, object> },
): Promise<{ readonly revision: number; readonly receipts: readonly EffectReceipt[] }> {
  const key = receiptKey(lease, identity);
  const admittedOptions = options ? { contract: defineEffectContract(options.contract) } : undefined;
  await lease.assertCurrent();
  const record = await lease.readRecord(key);
  return { revision: record?.revision ?? 0, receipts: record ? admittedHistory(record.value, lease, key, admittedOptions) : [] };
}

/**
 * @internal Persistence only: this does not execute, retry, cancel or authorize an
 * external effect. Callers retain its explicit logical invocation identity and
 * observed revision. Unknown outcomes obey the same protocol as Operations.
 */
export async function appendApplicationAlchemyOperationalEffectReceipt(input: {
  readonly lease: ApplicationAlchemyOperationalLease;
  readonly expectedRevision: number;
  readonly receipt: EffectReceipt;
  /** Resolve the original provider contract from the admitted plan; never infer retry authority from a receipt. */
  readonly contract?: EffectContract<object, object>;
}): Promise<number> {
  assertCredentialSafeState(input.receipt);
  // Take an owned JSON snapshot before awaiting; later caller mutation cannot
  // change the validated chain or the identity used for the atomic commit.
  const receipt = JSON.parse(JSON.stringify(input.receipt)) as EffectReceipt;
  assertCredentialSafeState(receipt);
  const key = receiptKey(input.lease, receipt.identity);
  const options = input.contract ? { contract: defineEffectContract(input.contract) } : undefined;
  const current = await readApplicationAlchemyOperationalEffectReceipts(input.lease, receipt.identity, options);
  if (current.revision !== input.expectedRevision) throw new Error('Effect receipt revision changed.');
  const receipts = appendEffectReceipt(current.receipts, receipt, options);
  return input.lease.commitRecord({ key, expectedRevision: input.expectedRevision, value: receipts });
}

function receiptKey(lease: ApplicationAlchemyOperationalLease, identity: EffectInvocationIdentity): string {
  validateEffectInvocationIdentity(identity);
  if (identity.effect.application !== lease.identity.application) {
    throw new Error('Effect receipt belongs to a different application.');
  }
  // Attempt identity is deliberately excluded: retries retain one logical chain.
  const digest = digestApplicationDeploymentValue({
    effect: { ...identity.effect }, scope: identity.scope, logicalId: identity.logicalId,
    causalExecutionId: identity.causalExecutionId,
    ...(identity.causalPrincipalId === undefined ? {} : { causalPrincipalId: identity.causalPrincipalId }),
  });
  return `effect-receipts/v1/${digest}`;
}

function admittedHistory(value: unknown, lease: ApplicationAlchemyOperationalLease, key: string, options?: { readonly contract: EffectContract<object, object> }): readonly EffectReceipt[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error('Persisted effect receipt chain is invalid.');
  let receipts: readonly EffectReceipt[] = [];
  for (const candidate of value) {
    receipts = appendEffectReceipt(receipts, candidate as EffectReceipt, options);
    if (receiptKey(lease, candidate.identity) !== key) throw new Error('Persisted effect receipt identity does not match its record.');
  }
  return receipts;
}
