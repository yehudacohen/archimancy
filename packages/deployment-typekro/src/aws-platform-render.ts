import { type } from 'arktype';
import { kubernetesComposition } from 'typekro';
import type { AlchemyResourceDeclaration } from 'typekro/alchemy';
import type { ApplicationTypeKroPlatformCompositionInput } from './aws-platform-compositions.js';

const PlatformInstanceSpec = type({ name: 'string' });
const PlatformInstanceStatus = type({ ready: 'boolean', phase: "'Ready' | 'Installing' | 'Failed'", failed: 'boolean' });

/** The status every platform composition instance reports. */
export type PlatformInstanceStatus = typeof PlatformInstanceStatus.infer;

/**
 * Renders one platform composition in TypeKro's direct mode into Alchemy
 * resource declarations named from the plan resource id. `build` declares the
 * composition's resources and returns its instance status.
 */
export async function renderPlatformComposition(
  input: ApplicationTypeKroPlatformCompositionInput,
  name: string,
  kind: string,
  targetNamespace: string,
  build: () => PlatformInstanceStatus,
): Promise<readonly AlchemyResourceDeclaration[]> {
  const composition = kubernetesComposition({
    name,
    apiVersion: 'platform.archimancy.com/v1alpha1',
    kind,
    spec: PlatformInstanceSpec,
    status: PlatformInstanceStatus,
  }, build);
  return composition
    .factory('direct', { namespace: targetNamespace, plan: input.plan })
    .toAlchemyResources({ name: input.resourceId.replace(/[^a-z0-9-]+/gu, '-') });
}
