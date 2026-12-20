import type { ApplicationImplementationPlan, ApplicationImplementationPlanNode, ApplicationImplementationDependencyPlan } from '@archimancy/core';

/** Pure selected dependency check; it grants no SDK credential or resource effect. */
export function applicationLocalHatchetSchedulerDependency(implementation: ApplicationImplementationPlanNode,
  plan: Pick<ApplicationImplementationPlan, 'implementations' | 'dependencies'>): ApplicationImplementationDependencyPlan | undefined {
  if (implementation.identity.capability.interface !== 'Scheduler@v1alpha1'
    || implementation.identity.provider.package !== '@archimancy/archimancy'
    || implementation.identity.provider.export !== 'Scheduler.hatchet' || implementation.identity.provider.version !== '0.1.0'
    || implementation.runtimeAdapter !== '@archimancy/runtime-hatchet/scheduler'
    || implementation.readiness !== 'archimancy.scheduler.hatchet.readiness/v1alpha1'
    || implementation.lifecycle !== 'application' || implementation.deploymentContributor || implementation.deploymentFamily
    || implementation.privateRuntime || implementation.callableRuntime !== undefined || implementation.configurationSources?.length
    || !implementation.configuration || typeof implementation.configuration !== 'object' || Array.isArray(implementation.configuration)
    || Object.keys(implementation.configuration).join(',') !== 'kind' || Reflect.get(implementation.configuration, 'kind') !== 'hatchet-scheduler') return undefined;
  const edges = plan.dependencies.filter(edge => edge.consumer === implementation.id);
  const edge = edges[0], engine = plan.implementations.find(value => value.id === edge?.dependency);
  if (edges.length !== 1 || !edge || edge.visibility !== 'private' || edge.slot !== 'workflow-engine'
    || edge.requirement.interface !== 'WorkflowEngine@v1alpha1'
    || edge.operations.length !== 1 || edge.operations[0] !== 'workflow.schedule'
    || !engine || engine.identity.provider.package !== '@archimancy/archimancy'
    || engine.identity.provider.export !== 'WorkflowEngine.hatchet' || engine.identity.provider.version !== '0.1.0'
    || engine.lifecycle !== 'application' || engine.deploymentContributor !== '@archimancy/deployment-compiler/providers/hatchet') return undefined;
  return edge;
}
