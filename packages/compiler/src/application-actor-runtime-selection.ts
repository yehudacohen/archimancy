import type { ApplicationGraph, ApplicationImplementationPlan } from '@archimancy/core';
import {
  authoredApplicationImplementationPlansAuthority,
  selectedApplicationImplementationPlanAuthority,
} from './application-profile-authority.js';

function implementationPlanSelectsRivetActorRuntime(plan: ApplicationImplementationPlan): boolean {
  return plan.implementations.some(implementation =>
    implementation.identity.capability.interface === 'ActorRuntime@v1alpha1'
    && implementation.identity.provider.package === '@archimancy/archimancy'
    && implementation.identity.provider.export === 'ActorRuntime.rivet');
}

/**
 * @internal Whether this graph selects the RivetKit-backed ActorRuntime: an
 * application-level `ActorRuntime.rivet(...)` provider node, a selected
 * assembly profile whose ActorRuntime implementation is `ActorRuntime.rivet`,
 * or (when building a profile-agnostic web/fetch host before profile selection)
 * an authored assembly profile catalog that declares `ActorRuntime.rivet`.
 * Generated gateways reference `@archimancy/runtime-rivet` only then, so its
 * SDK enters only the bundles (and installs) of applications that select it.
 */
export function applicationGraphSelectsRivetActorRuntime(graph: ApplicationGraph): boolean {
  if (graph.nodes.some(node => node.kind === 'provider' && node.interface === 'ActorRuntime' && node.implementation === 'rivet-actors')) {
    return true;
  }
  const plan = selectedApplicationImplementationPlanAuthority(graph);
  if (plan) {
    return implementationPlanSelectsRivetActorRuntime(plan);
  }
  const authoredPlans = authoredApplicationImplementationPlansAuthority(graph);
  return Boolean(authoredPlans?.plans.some(implementationPlanSelectsRivetActorRuntime));
}
