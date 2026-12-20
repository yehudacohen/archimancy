import { randomUUID } from 'node:crypto';
import {
  type CapabilityEffectMethod,
  type DeploymentJsonObject,
  defineCapabilityMethod,
  type EffectInvocationIdentity,
  type EffectObservation,
  type EffectReceipt,
  EffectReceiptSchemaVersion,
  validateEffectReceipt,
} from '@archimancy/deployment-contract';
import { OperationalEffectOutcomeUnrecordedError } from './operational-effect-invocation.js';
import { appendApplicationAlchemyOperationalEffectReceipt, readApplicationAlchemyOperationalEffectReceipts } from './operational-effect-receipts.js';
import type { ApplicationAlchemyOperationalLease } from './operational-lease.js';
import { assertCredentialSafeState } from './state-credential-guard.js';

/** @internal Observe an existing attempt; never invoke, cancel or infer absence. */
export async function observeApplicationAlchemyOperationalEffect<TInput extends object, TResult extends DeploymentJsonObject, TProvider>(input: {
  readonly lease: ApplicationAlchemyOperationalLease;
  readonly method: CapabilityEffectMethod<TInput, TResult, TProvider>;
  readonly provider: TProvider;
  readonly identity: EffectInvocationIdentity;
  readonly expectedRevision: number;
  /** Admitted-plan authority must cover observing and disclosing this invocation. */
  readonly authorize: (request: { readonly identity: EffectInvocationIdentity; readonly operationId: string }) => Promise<void>;
}): Promise<EffectReceipt> {
  const lease = input.lease;
  const provider = input.provider;
  const expectedRevision = input.expectedRevision;
  const authorizeCurrent = input.authorize;
  const method = defineCapabilityMethod(input.method);
  const identity = Object.freeze({ ...input.identity, effect: Object.freeze({ ...input.identity.effect }) });
  const authorize = async () => {
    try { await authorizeCurrent({ identity, operationId: method.effect.authority.operationId }); }
    catch { throw new Error('Provider effect observation was not authorized.'); }
  };
  await authorize();
  const current = await readApplicationAlchemyOperationalEffectReceipts(lease, identity, { contract: method.effect });
  if (current.revision !== expectedRevision) throw new Error('Effect receipt revision changed before observation.');
  let previous = current.receipts.at(-1);
  if (!previous || previous.identity.attemptId !== identity.attemptId) throw new Error('Observation requires the current admitted attempt.');
  if (previous.status === 'succeeded' || previous.status === 'failed' || previous.status === 'cancelled' || previous.status === 'absent') {
    await authorize();
    await lease.assertCurrent();
    return previous;
  }
  // A recorded terminal outcome needs no external observer. Unresolved effects
  // still require the original provider's declared observation capability.
  if (!method.observe || method.effect.receipt.observation === 'unsupported') throw new Error('Provider observation is unsupported.');
  let revision = current.revision;
  const base = () => {
    if (!previous) throw new Error('Effect admission disappeared.');
    return { apiVersion: EffectReceiptSchemaVersion, receiptId: randomUUID(), identity, predecessorReceiptId: previous.receiptId, recordedAt: new Date().toISOString() };
  };
  const append = async (receipt: EffectReceipt) => {
    try {
      revision = await appendApplicationAlchemyOperationalEffectReceipt({ lease, receipt, expectedRevision: revision, contract: method.effect });
      previous = receipt;
      return receipt;
    } catch { throw new OperationalEffectOutcomeUnrecordedError('attempted'); }
  };
  const providerReceipt = [...current.receipts].reverse().find(receipt => receipt.identity.attemptId === identity.attemptId && receipt.status === 'accepted');
  // A recovered admission cannot establish whether the former worker dispatched.
  if (previous.status === 'admitted' || previous.status === 'accepted') {
    await append({ ...base(), status: 'unknown', lastEvidence: { source: 'framework.recovery', observedAt: new Date().toISOString() } });
  }
  await authorize();
  await lease.assertCurrent();
  if (method.effect.receipt.observation === 'byProviderReceipt' && providerReceipt?.status !== 'accepted') {
    // Missing a required provider receipt is not a negative lookup result.
    if (!previous) throw new Error('Effect admission disappeared.');
    return previous;
  }
  let resolution: EffectReceipt | undefined;
  try {
    const observed = await method.observe(identity, providerReceipt?.status === 'accepted' ? providerReceipt.providerReceipt : undefined, provider);
    assertCredentialSafeState(observed);
    const snapshot: EffectObservation<TResult> = JSON.parse(JSON.stringify(observed));
    // Validate evidence independently, including successful/failed observations.
    validateEffectReceipt({ ...base(), status: 'unknown', lastEvidence: snapshot.evidence });
    switch (snapshot.status) {
      case 'succeeded': {
        const checked = method.effect.result.validate(snapshot.result);
        if (!checked.ok) throw new Error('Invalid observed result.');
        resolution = { ...base(), status: 'succeeded', result: checked.value, evidence: snapshot.evidence };
        break;
      }
      case 'failed': resolution = { ...base(), status: 'failed', error: snapshot.error, evidence: snapshot.evidence }; break;
      case 'absent': resolution = { ...base(), status: 'absent', observedAt: snapshot.evidence.observedAt, evidence: snapshot.evidence, safeToRetry: true }; break;
      case 'unknown': break;
      default: throw new Error('Invalid provider observation.');
    }
    if (resolution) { validateEffectReceipt(resolution); assertCredentialSafeState(resolution); }
  } catch {
    // An observer outage or malformed/private response cannot resolve the effect.
    resolution = undefined;
  }
  // Recheck before either disclosing evidence or committing its resolution.
  await authorize();
  await lease.assertCurrent();
  if (resolution) {
    const receipt = await append(resolution);
    // Persistence may await external work. A durable result remains recorded
    // after revocation, but it must not be disclosed under an expired grant.
    await authorize();
    await lease.assertCurrent();
    return receipt;
  }
  // Preserve operator disposition and unresolved history if observation is unknown.
  if (!previous) throw new Error('Effect admission disappeared.');
  return previous;
}
