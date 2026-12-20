import type {
  ApplicationCallableProviderBinding,
  ApplicationGraph,
  ApplicationProviderNode,
} from '@archimancy/core';
import {
  selectedApplicationAssemblyProviderProfileAuthority,
  selectedApplicationProfileAuthority,
  selectedApplicationProfileAuthorityKind,
  selectedApplicationProfileProviderExecutionAuthority,
} from './application-profile-authority.js';
import {
  managedPrivateProviderEffects,
  type WorkflowPrivateProviderEffectsContract,
} from './application-workflows/contracts.js';

export interface ApplicationPrivateIdentityRuntime {
  readonly binding: ApplicationCallableProviderBinding;
  readonly effects: WorkflowPrivateProviderEffectsContract;
}

/**
 * Resolve one selected provider-private identity for every managed admission
 * workload. Fetch/ApplicationHost and typed HTTP must execute the same exact
 * constructor closure; neither may fall back to the graph's intentional trap.
 */
export function applicationPrivateIdentityRuntime(
  graph: ApplicationGraph,
  identity: ApplicationProviderNode,
  namespace: string,
  workloadId: string,
): ApplicationPrivateIdentityRuntime | undefined {
  const aliasOf = stringValue(identity.config?.aliasOf);
  const runtimeProvider = aliasOf
    ? graph.nodes.find((node): node is ApplicationProviderNode =>
        node.kind === 'provider'
        && node.id === aliasOf
        && node.interface === 'IdentityProvider'
      )
    : identity;
  if (!runtimeProvider) {
    throw new Error(
      `IdentityProvider alias ${identity.id} references missing provider ${aliasOf}.`,
    );
  }
  const selected = selectedApplicationAssemblyProviderProfileAuthority(
    graph,
    runtimeProvider.id,
  );
  const assemblyBinding = objectValue(runtimeProvider.config?.assemblyBinding);
  const selectedPrivateRuntime = runtimeProvider.config?.selectedPrivateRuntime;
  if (
    assemblyBinding.apiVersion === 'archimancy.assemblyBinding/v1alpha1'
    && (selectedPrivateRuntime !== undefined || runtimeProvider.config?.selectedCallbackRuntimeDigest !== undefined)
    && selected === undefined
  ) {
    throw new Error(
      `Managed admission workload ${workloadId} IdentityProvider ${runtimeProvider.id} has no trusted selected assembly-profile branch.`,
    );
  }
  const profile = objectValue(runtimeProvider.config?.profile);
  const installationProfile = selectedApplicationProfileAuthorityKind(graph) === 'installation'
    ? selectedApplicationProfileProviderExecutionAuthority(graph, runtimeProvider.id)
    : undefined;
  const selectedInstallationBranch = installationProfile?.branches.find(branch =>
    branch.variant === selectedApplicationProfileAuthority(graph));
  const profileHasPrivateRuntime = selected === undefined
    && Array.isArray(profile.branches)
    && profile.branches.length > 0
    && profile.branches.every((branch) =>
      isObject(branch) && branch.privateRuntime !== undefined
    );
  if (selected?.privateRuntime === undefined && selected?.callbackRuntime === undefined
    && selectedInstallationBranch?.privateRuntime === undefined && !profileHasPrivateRuntime) {
    return undefined;
  }
  const binding: ApplicationCallableProviderBinding = Object.freeze({
    identifier: '__archimancyIdentityProvider',
    provider: Object.freeze({
      interface: 'IdentityProvider',
      nodeId: runtimeProvider.id,
    }),
    projection: 'implementation',
    privateRuntime: true,
  });
  const effects = managedPrivateProviderEffects(
    graph,
    new Map(graph.nodes.map((node) => [node.id, node])),
    [{ handler: { id: workloadId, providerBindings: [binding] } }],
    namespace,
    { id: workloadId },
  );
  if (!effects) {
    throw new Error(
      `Managed admission workload ${workloadId} has no selected private IdentityProvider effects.`,
    );
  }
  return { binding, effects };
}

function objectValue(value: unknown): Readonly<Record<string, unknown>> {
  return isObject(value) ? value : {};
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}
