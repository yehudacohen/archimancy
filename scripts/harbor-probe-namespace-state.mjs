import { join } from 'node:path';
import { createRequire } from 'node:module';
import { applicationAlchemyStateService } from '../packages/deployment-alchemy/dist/index.js';

const Effect = createRequire(new URL('../packages/deployment-alchemy/package.json', import.meta.url))('effect/Effect');

/** Return a UID only when this probe's Alchemy stack recorded the same live Namespace. */
export async function trustedHarborProbeNamespaceUid({
  directory, deploymentPlan, namespace, liveNamespace, observedAfterApplyUid,
}) {
  if (liveNamespace?.metadata?.name !== namespace || !liveNamespace.metadata.uid) return undefined;
  const service = applicationAlchemyStateService({ root: join(directory, '.archimancy', 'state', 'alchemy') });
  const scope = { stack: deploymentPlan.stack.key, stage: deploymentPlan.stage };
  const fqns = await Effect.runPromise(service.list(scope));
  const matches = [];
  for (const fqn of fqns) {
    const state = await Effect.runPromise(service.get({ ...scope, fqn }));
    if (state?.resourceType !== 'TypeKro.KroResource'
      || !['created', 'updated'].includes(state.status)) continue;
    const deployed = state.attr?.deployedResource;
    if (deployed?.kind === 'Namespace' && deployed.metadata?.name === namespace) {
      matches.push(deployed.metadata?.uid);
    }
  }
  const ownedUid = matches.length === 1 ? matches[0] : undefined;
  return typeof ownedUid === 'string' && ownedUid === liveNamespace.metadata.uid
    && (!observedAfterApplyUid || observedAfterApplyUid === ownedUid)
    ? ownedUid : undefined;
}
