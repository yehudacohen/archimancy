import { defineEffectContract, type DeploymentJsonObject, type EffectContract } from '@archimancy/deployment-contract';
import { readApplicationAlchemyDeploymentOperation } from './operational-deployment-admission.js';
import { readApplicationAlchemyOperationalEffectReceipts } from './operational-effect-receipts.js';

type Operation = Parameters<typeof readApplicationAlchemyDeploymentOperation>[0];
type EvidenceRequest = Omit<Operation, 'lease' | 'effect'> & {
  readonly deployment: Operation['lease']['identity'];
  readonly effect: Operation['effect'];
  readonly operationId: string;
};

/**
 * @internal Inspect only retained evidence for an exact admitted provider method.
 * No missing admission is created and no provider is queried or invoked. A
 * succeeded receipt is provider evidence, not overall deployment readiness or
 * proof that a previous observation remains fresh.
 */
export async function inspectApplicationAlchemyDeploymentEvidence(input: Omit<Operation, 'effect'> & {
  readonly contract: EffectContract<DeploymentJsonObject, DeploymentJsonObject>;
  readonly authorize: (request: EvidenceRequest) => Promise<void>;
}) {
  const lease = input.lease;
  const authorize = input.authorize;
  const contract = defineEffectContract({ ...input.contract,
    input: Object.freeze({ ...input.contract.input, validate: input.contract.input.validate.bind(input.contract.input) }),
    result: Object.freeze({ ...input.contract.result, validate: input.contract.result.validate.bind(input.contract.result) }),
  });
  const binding = Object.freeze({
    transitionId: input.transitionId, implementationId: input.implementationId,
    operation: input.operation, planDigest: input.planDigest, inputDigest: input.inputDigest,
    effect: contract.identity,
    ...(input.causalPrincipalId === undefined ? {} : { causalPrincipalId: input.causalPrincipalId }),
  });
  const request = Object.freeze({ ...binding, deployment: Object.freeze({ ...lease.identity }), operationId: contract.authority.operationId });
  const check = async () => {
    try { await authorize(request); }
    catch { throw new Error('Deployment evidence inspection authorization was denied.'); }
    await lease.assertCurrent();
  };
  await check();
  const identity = await readApplicationAlchemyDeploymentOperation({ ...binding, lease });
  if (!identity) {
    await check();
    return Object.freeze({ identity: undefined, revision: 0, receipt: undefined });
  }
  const history = await readApplicationAlchemyOperationalEffectReceipts(lease, identity, { contract });
  await check();
  return freeze({ identity, revision: history.revision, receipt: history.receipts.at(-1) });
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
