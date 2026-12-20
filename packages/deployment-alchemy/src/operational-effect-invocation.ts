import { randomUUID } from 'node:crypto';
import {
  type CapabilityEffectMethod,
  type DeploymentJsonObject,
  defineCapabilityMethod,
  type EffectInvocationIdentity,
  type EffectReceipt,
  EffectReceiptSchemaVersion,
} from '@archimancy/deployment-contract';
import { appendApplicationAlchemyOperationalEffectReceipt, readApplicationAlchemyOperationalEffectReceipts } from './operational-effect-receipts.js';
import type { ApplicationAlchemyOperationalLease } from './operational-lease.js';
import { assertCredentialSafeState } from './state-credential-guard.js';

/** @internal Distinguishes a persistence failure from a provider's durable outcome. */
export class OperationalEffectOutcomeUnrecordedError extends Error {
  readonly code = 'EFFECT_OUTCOME_UNRECORDED';
  constructor(readonly dispatch: 'notStarted' | 'attempted') {
    super(dispatch === 'attempted'
      ? 'Provider outcome was not committed; recover by observation before retry.'
      : 'Provider invocation did not start, but its admission outcome could not be committed.');
    this.name = 'OperationalEffectOutcomeUnrecordedError';
  }
}

/**
 * @internal One direct provider attempt, not a transaction/outbox dispatcher.
 * The framework caller resolves the method and authorizer from the admitted plan.
 * This runner neither selects a provider nor grants authority from its metadata.
 */
export async function invokeApplicationAlchemyOperationalEffect<TInput extends object, TResult extends DeploymentJsonObject, TProvider>(input: {
  readonly lease: ApplicationAlchemyOperationalLease;
  readonly method: CapabilityEffectMethod<TInput, TResult, TProvider>;
  readonly provider: TProvider;
  readonly identity: EffectInvocationIdentity;
  readonly input: DeploymentJsonObject;
  readonly expectedRevision: number;
  /** Must check current operation grants; never use a caller-supplied authorization boolean. */
  readonly authorize: (request: { readonly identity: EffectInvocationIdentity; readonly operationId: string }) => Promise<void>;
}): Promise<EffectReceipt> {
  // Retain execution services and authority before schema or authorization callbacks.
  const lease = input.lease;
  const provider = input.provider;
  const expectedRevision = input.expectedRevision;
  const authorizeRequest = input.authorize;
  const method = defineCapabilityMethod({ ...input.method, effect: {
    ...input.method.effect,
    // Keep the selected schema methods fixed for both invocation and receipt checks.
    input: Object.freeze({ ...input.method.effect.input,
      validate: input.method.effect.input.validate.bind(input.method.effect.input),
    }),
    result: Object.freeze({ ...input.method.effect.result,
      validate: input.method.effect.result.validate.bind(input.method.effect.result),
    }),
  } });
  if (method.effect.guarantees.includes('transactionalIntent')) {
    throw new Error('Transactional effect intent requires its owning transaction dispatcher.');
  }
  const identity = Object.freeze({ ...input.identity, effect: Object.freeze({ ...input.identity.effect }) });
  const validateInput = () => {
    try {
      const snapshot: DeploymentJsonObject = JSON.parse(JSON.stringify(input.input));
      const checked = method.effect.input.validate(snapshot);
      if (checked.ok) return checked.value;
    } catch { /* Never surface schema diagnostics containing private input. */ }
    throw new Error('Provider effect input is invalid.');
  };
  const normalized = validateInput();
  const authorize = () => authorizeRequest({ identity, operationId: method.effect.authority.operationId });
  try { await authorize(); } catch { throw new Error('Provider effect authorization was denied before admission.'); }
  const current = await readApplicationAlchemyOperationalEffectReceipts(lease, identity, { contract: method.effect });
  if (current.revision !== expectedRevision) throw new Error('Effect receipt revision changed before invocation.');
  if (current.receipts.length > 0 && current.receipts.at(-1)?.status !== 'absent') {
    throw new Error('Existing effect outcome must be inspected or resolved; provider was not invoked.');
  }
  const recordedAt = new Date().toISOString();
  const previous = current.receipts.at(-1);
  const admitted: EffectReceipt = {
    apiVersion: EffectReceiptSchemaVersion, receiptId: randomUUID(), identity,
    recordedAt, status: 'admitted', admittedAt: recordedAt,
    ...(previous ? { predecessorReceiptId: previous.receiptId } : {}),
  };
  const revision = await appendApplicationAlchemyOperationalEffectReceipt({ lease, receipt: admitted, expectedRevision: current.revision, contract: method.effect });
  let dispatched = false;
  const record = async (receipt: EffectReceipt) => {
    try {
      await appendApplicationAlchemyOperationalEffectReceipt({ lease, receipt, expectedRevision: revision, contract: method.effect });
      return receipt;
    } catch {
      throw new OperationalEffectOutcomeUnrecordedError(dispatched ? 'attempted' : 'notStarted');
    }
  };
  const base = () => ({ apiVersion: EffectReceiptSchemaVersion, receiptId: randomUUID(), identity: admitted.identity, predecessorReceiptId: admitted.receiptId, recordedAt: new Date().toISOString() });
  try {
    // Recheck after admission persistence, immediately before the external call.
    await authorize();
    await lease.assertCurrent();
  } catch {
    const cancelledAt = new Date().toISOString();
    return record({ ...base(), status: 'cancelled', cancelledAt });
  }
  let result: TResult;
  try {
    dispatched = true;
    result = await method.invoke(normalized, provider, { identity: admitted.identity, frameworkEpoch: lease.epoch });
    assertCredentialSafeState(result);
    const snapshot: DeploymentJsonObject = JSON.parse(JSON.stringify(result));
    const checked = method.effect.result.validate(snapshot);
    if (!checked.ok) throw new Error('Invalid provider result.');
    result = checked.value;
    assertCredentialSafeState(result);
  } catch {
    // Exception details can contain private client/request data. Neither a
    // transport failure nor an invalid result proves that no effect occurred.
    return record({ ...base(), status: 'unknown', lastEvidence: { source: 'framework.invocation', observedAt: new Date().toISOString() } });
  }
  // Lost lease/revision after a successful call must reject this write, leaving
  // unresolved evidence for observation. It cannot manufacture durable success.
  return record({ ...base(), status: 'succeeded', result });
}
