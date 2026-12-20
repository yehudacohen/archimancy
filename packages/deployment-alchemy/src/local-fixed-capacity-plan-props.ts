import { applicationLocalFixedCapacityPlan, applicationLocalFixedCapacityDriverOptions,
  snapshotApplicationLocalFixedCapacityBacking, digestApplicationDeploymentValue,
  type ApplicationDeploymentNode } from '@archimancy/deployment-contract';

/** Exact pure prefix regeneration only; never issues a host/mount execution capability. */
export function applicationLocalFixedCapacityPrefixProps(input: {
  readonly nodes: readonly ApplicationDeploymentNode[]; readonly implementationId: string; readonly context: string;
  readonly deletion: 'retain' | 'delete';
  readonly provider: { readonly interface: 'EventLog' | 'ObjectStorage'; readonly implementation: string; readonly version: '1' };
}) {
  if (input.nodes.length === 3) return undefined;
  if (input.nodes.length !== 5) throw new Error('LOCAL_FIXED_CAPACITY_PLAN_INVALID');
  const image = input.nodes[0];
  if (image?.kind !== 'externalProvider') throw new Error('LOCAL_FIXED_CAPACITY_PLAN_INVALID');
  const configuration = image.spec.configuration;
  if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration)
    || Reflect.ownKeys(configuration).some(key => typeof key !== 'string')
    || Object.keys(configuration).sort().join(',') !== 'capacityBytes,context,imagePath,kind,mountPath,rootPath,sectors') {
    throw new Error('LOCAL_FIXED_CAPACITY_PLAN_INVALID');
  }
  const descriptors = Object.getOwnPropertyDescriptors(configuration);
  for (const descriptor of Object.values(descriptors)) {
    if (!Object.hasOwn(descriptor, 'value') || descriptor.get || descriptor.set) throw new Error('LOCAL_FIXED_CAPACITY_PLAN_INVALID');
  }
  if (descriptors.context?.value !== input.context) throw new Error('LOCAL_FIXED_CAPACITY_PLAN_INVALID');
  const candidate = Object.fromEntries(Object.entries(descriptors).filter(([key]) => key !== 'context')
    .map(([key, descriptor]) => [key, descriptor.value]));
  const backing = snapshotApplicationLocalFixedCapacityBacking(candidate, input.implementationId);
  const expected = applicationLocalFixedCapacityPlan({ ...input, backing });
  if (digestApplicationDeploymentValue(input.nodes.slice(0, 2)) !== digestApplicationDeploymentValue(expected.nodes)) {
    throw new Error('LOCAL_FIXED_CAPACITY_PLAN_INVALID');
  }
  return { ...expected, backing, driverOpts: applicationLocalFixedCapacityDriverOptions(backing),
    imageNodeId: `${input.implementationId}.backing-image`, mountNodeId: `${input.implementationId}.backing-mount` };
}
