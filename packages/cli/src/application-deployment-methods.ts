import { canonicalJsonV1String, type ApplicationImplementationPlan, type ApplicationProviderConstructorReference } from '@archimancy/core';
import { defineCapabilityMethod, digestApplicationDeploymentValue, type CapabilityEffectMethod, type DeploymentJsonObject } from '@archimancy/deployment-contract';
import {
  compileApplicationImplementationExecutionRequirements,
  type ApplicationImplementationExecutionRequirement,
  type ApplicationImplementationPhysicalContribution,
  type ApplicationImplementationPhysicalContributor,
} from '@archimancy/deployment-compiler/implementation-contributions';

/** @internal Reviewed factories are supplied by framework composition, never imported from plan strings. */
export interface ApplicationDeploymentMethodFactory<TProvider> {
  readonly contract: string;
  readonly phase: ApplicationImplementationExecutionRequirement['phase'];
  readonly providers: readonly ApplicationProviderConstructorReference[];
  create(requirement: ApplicationImplementationExecutionRequirement, contribution: ApplicationImplementationPhysicalContribution): {
    readonly method: CapabilityEffectMethod<DeploymentJsonObject, DeploymentJsonObject, TProvider>;
    readonly input: DeploymentJsonObject;
  };
}

/**
 * @internal Compile once and resolve every required provider method before dispatch.
 * This is private method preparation, not execution, readiness evidence or authority.
 * The coordinator must retain the returned requirements digest and separately admit
 * method identities/inputs under its original transition before invoking them.
 */
export function prepareApplicationDeploymentMethods<TProvider>(input: {
  readonly resolved: ApplicationImplementationPlan;
  readonly contributors: readonly ApplicationImplementationPhysicalContributor[];
  readonly factories: readonly ApplicationDeploymentMethodFactory<TProvider>[];
}) {
  // Capture all registrations before contributor or method factory callbacks run.
  const factories = input.factories.map(factory => Object.freeze({
    contract: factory.contract, phase: factory.phase,
    providers: structuredClone(factory.providers), create: factory.create,
  }));
  const registry = new Map<string, typeof factories[number]>();
  const key = (contract: string, phase: string) => canonicalJsonV1String([contract, phase]);
  for (const factory of factories) {
    const slot = key(factory.contract, factory.phase);
    if (!factory.contract.trim() || !['apply', 'readiness'].includes(factory.phase) || registry.has(slot)) {
      throw new Error('DEPLOYMENT_METHOD_REGISTRATION_INVALID');
    }
    registry.set(slot, factory);
  }
  const requirements = compileApplicationImplementationExecutionRequirements(input.resolved, input.contributors);
  const contributions = new Map<string, ApplicationImplementationPhysicalContribution>(requirements.artifact.contributions.map(entry => [entry.implementation.id, entry]));
  // Missing readiness must reject before even an apply factory is evaluated.
  const selected = requirements.artifact.requirements.map(requirement => {
    const contribution = contributions.get(requirement.implementationId);
    const factory = registry.get(key(requirement.contract, requirement.phase));
    if (!contribution || !factory || !factory.providers.some(provider =>
      canonicalJsonV1String(provider) === canonicalJsonV1String(contribution.implementation.identity.provider))) {
      throw new Error('DEPLOYMENT_METHOD_BINDING_MISSING');
    }
    return { requirement, contribution, factory };
  });
  const bindings = selected.map(({ requirement, contribution, factory }) => {
    const created = factory.create(requirement, contribution);
    const method = defineCapabilityMethod(created.method);
    if (method.effect.identity.application !== requirements.artifact.application) {
      throw new Error('DEPLOYMENT_METHOD_APPLICATION_MISMATCH');
    }
    // Use the canonical serializer before schema callbacks; never retain caller input.
    const canonicalInput = canonicalJsonV1String(created.input);
    const captured: DeploymentJsonObject = JSON.parse(canonicalInput);
    const checked = method.effect.input.validate(captured);
    if (!checked.ok || canonicalJsonV1String(checked.value) !== canonicalInput
      || canonicalJsonV1String(captured) !== canonicalInput) {
      throw new Error('DEPLOYMENT_METHOD_INPUT_INVALID');
    }
    return Object.freeze({
      requirement, method,
      input: freezeInput(captured),
      inputDigest: digestApplicationDeploymentValue(captured),
    });
  });
  return Object.freeze({ requirements, bindings: Object.freeze(bindings) });
}

function freezeInput<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeInput(child);
    Object.freeze(value);
  }
  return value;
}
