// typecast-file-boundary: Profile validation narrows version-discriminated portable contracts before applying provider-private branch invariants.

import type { ApplicationSerializedCallbackContract } from './application-graph-gateway.js';
import { canonicalJsonV1Value } from './canonical-json.js';
import type { JsonObject } from './common.js';

/**
 * Portable construction metadata for one provider implementation. Values are
 * hydrated only inside the selected managed workload; the graph retains exact
 * references and closed callbacks, never credential contents or SQL clients.
 */
export interface ApplicationProviderPrivateRuntimeContract {
  readonly apiVersion: 'archimancy.providerRuntime/v1alpha1';
  readonly implementation: string;
  readonly construct: ApplicationSerializedCallbackContract;
  readonly validate: ApplicationSerializedCallbackContract;
  readonly credentials: readonly {
    readonly alias: string;
    readonly secret: {
      readonly apiVersion: 'v1';
      readonly kind: 'Secret';
      readonly name: string;
      readonly namespace?: string;
    };
    readonly key: string;
    /**
     * Where an application-owned Secret value comes from. `hostEnvironment`
     * names the operation-host variable: on Kubernetes it becomes this Secret
     * key's data, and Local reads the same name from the protected credential
     * file. Absent means the Secret already exists.
     */
    readonly source?: { readonly kind: 'hostEnvironment'; readonly name: string };
  }[];
  /**
   * Server-private configuration resolved only by the selected workload.
   * These are provenance references, never endpoint values embedded in graph
   * data or browser artifacts.
   */
  readonly configuration?: readonly {
    readonly alias: string;
    readonly reference: string;
    readonly valueType: 'string' | 'url' | 'integer' | 'boolean';
    readonly required: boolean;
    readonly default?: string | number | boolean;
    readonly kubernetes?: {
      readonly configMapKeyRef: {
        readonly name: string;
        readonly key: string;
        readonly namespace?: string;
      };
    };
  }[];
  /** Validated non-secret constructor policy, identical to the selected implementation configuration. */
  readonly parameters?: JsonObject;
  readonly postgres: readonly {
    readonly alias: string;
    readonly databaseProviderNodeId: string;
  }[];
  /** Slots and operations must match this implementation's canonical plan edges. */
  readonly providers?: readonly {
    readonly slot: string;
    readonly operations: readonly string[];
  }[];
  readonly isolation: {
    readonly secretDelivery: 'readOnlyVolume';
    readonly construction: 'selectedWorkloadOnly';
    readonly publicContractExposure: 'none';
  };
}

export interface ApplicationProviderQualificationContract {
  readonly apiVersion: 'archimancy.providerQualification/v1alpha1';
  readonly capability: string;
  readonly name: string;
  readonly compatibilityRevision: string;
  readonly key: `${string}@${string}:${string}`;
}

export interface ApplicationProfileDescriptor {
  readonly apiVersion: 'archimancy.profile/v1alpha1';
  readonly id: string;
  readonly application: string;
  readonly discriminator: string;
  readonly schemaRevision: string;
  readonly variants: readonly string[];
  readonly installationIdentity: string;
}

export type ApplicationProfileTransitionKind =
  | 'in-place'
  | 'replicate-cutover'
  | 'export-import'
  | 'replace'
  | 'unsupported';

export interface ApplicationProfileTransitionContract {
  readonly from: string;
  readonly to: string;
  readonly kind: ApplicationProfileTransitionKind;
  readonly destructive: boolean;
  readonly acknowledgement?: string;
  readonly authority: 'source-until-cutover' | 'destination-after-validation' | 'external';
  readonly drainDependents: boolean;
  readonly rollback: 'automatic' | 'manual' | 'unsupported';
}

export interface ApplicationProfileProviderBranch {
  readonly variant: string;
  readonly implementation: string;
  readonly config?: JsonObject;
  readonly credentialReferences: readonly string[];
  readonly resources: readonly string[];
  readonly provenance: 'application' | 'start-default' | 'application-override';
  readonly privateRuntime?: ApplicationProviderPrivateRuntimeContract;
}

export interface ApplicationProfileProviderSelectionContract {
  readonly apiVersion: 'archimancy.profileProvider/v1alpha1';
  readonly profileId: string;
  readonly descriptor: ApplicationProfileDescriptor;
  readonly qualification: ApplicationProviderQualificationContract;
  readonly branches: readonly ApplicationProfileProviderBranch[];
  readonly transitions: readonly ApplicationProfileTransitionContract[];
  readonly selectedBy: string;
  readonly inactiveBranches: 'plan-only';
}

export function validateApplicationProfileDescriptor(
  descriptor: ApplicationProfileDescriptor,
): readonly string[] {
  const diagnostics: string[] = [];
  if (!descriptor.id.trim() || !descriptor.application.trim()) {
    diagnostics.push('Application profile requires stable id and application identity.');
  }
  if (!descriptor.discriminator.trim()) {
    diagnostics.push(`Application profile ${descriptor.id} requires a discriminator path.`);
  }
  if (!descriptor.schemaRevision.trim()) {
    diagnostics.push(`Application profile ${descriptor.id} requires a schema revision.`);
  }
  const variants = descriptor.variants.map((variant) => variant.trim());
  if (variants.length < 2 || variants.some((variant) => !variant)) {
    diagnostics.push(`Application profile ${descriptor.id} requires at least two non-empty variants.`);
  }
  if (new Set(variants).size !== variants.length) {
    diagnostics.push(`Application profile ${descriptor.id} contains duplicate variants.`);
  }
  return diagnostics;
}

export function validateApplicationProfileProviderSelection(
  selection: ApplicationProfileProviderSelectionContract,
  descriptor: ApplicationProfileDescriptor,
): readonly string[] {
  const diagnostics: string[] = [];
  if (selection.profileId !== descriptor.id) {
    diagnostics.push(
      `Profile provider ${selection.qualification.key} belongs to ${selection.profileId}, not ${descriptor.id}.`,
    );
  }
  const branchVariants = new Set(selection.branches.map((branch) => branch.variant));
  const missing = descriptor.variants.filter((variant) => !branchVariants.has(variant));
  const extra = [...branchVariants].filter((variant) => !descriptor.variants.includes(variant));
  if (missing.length > 0) {
    diagnostics.push(
      `Profile provider ${selection.qualification.key} is missing variants: ${missing.join(', ')}.`,
    );
  }
  if (extra.length > 0) {
    diagnostics.push(
      `Profile provider ${selection.qualification.key} contains unknown variants: ${extra.join(', ')}.`,
    );
  }
  if (selection.branches.some((branch) => !branch.implementation.trim())) {
    diagnostics.push(
      `Profile provider ${selection.qualification.key} has a branch without an implementation identity.`,
    );
  }
  for (const branch of selection.branches) {
    const runtime = branch.privateRuntime;
    if (!runtime) continue;
    if (
      runtime.apiVersion !== 'archimancy.providerRuntime/v1alpha1'
      || !runtime.implementation.trim()
      || runtime.implementation !== branch.implementation
    ) {
      diagnostics.push(
        `Profile provider ${selection.qualification.key} branch ${branch.variant} has an invalid private runtime identity.`,
      );
    }
    if (
      runtime.isolation.secretDelivery !== 'readOnlyVolume'
      || runtime.isolation.construction !== 'selectedWorkloadOnly'
      || runtime.isolation.publicContractExposure !== 'none'
    ) {
      diagnostics.push(
        `Profile provider ${selection.qualification.key} branch ${branch.variant} must retain the provider-private isolation contract.`,
      );
    }
    for (const callback of [runtime.construct, runtime.validate]) {
      if (!callback.source.trim() || (callback.unresolved?.length ?? 0) > 0) {
        diagnostics.push(
          `Profile provider ${selection.qualification.key} branch ${branch.variant} private runtime callbacks must be closed and serializable.`,
        );
      }
    }
    if (runtime.parameters !== undefined) {
      try {
        if (!runtime.parameters || typeof runtime.parameters !== 'object'
          || Array.isArray(runtime.parameters)) throw new TypeError('Expected an object.');
        canonicalJsonV1Value(runtime.parameters);
      } catch {
        diagnostics.push(
          `Profile provider ${selection.qualification.key} branch ${branch.variant} private parameters must be canonical JSON.`,
        );
      }
    }
    for (const [kind, aliases] of [
      ['credential', runtime.credentials.map(({ alias }) => alias)],
      ['configuration', (runtime.configuration ?? []).map(({ alias }) => alias)],
      ['PostgreSQL', runtime.postgres.map(({ alias }) => alias)],
      ['provider', (runtime.providers ?? []).map(({ slot }) => slot)],
    ] as const) {
      if (
        aliases.some((alias) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(alias)
          || (kind === 'provider' && ['__proto__', 'prototype', 'constructor'].includes(alias)))
        || new Set(aliases).size !== aliases.length
      ) {
        diagnostics.push(
          `Profile provider ${selection.qualification.key} branch ${branch.variant} private ${kind} aliases must be stable identifiers and unique.`,
        );
      }
    }
    for (const configuration of runtime.configuration ?? []) {
      const configMap = configuration.kubernetes?.configMapKeyRef;
      if (!configuration.reference.trim()
        || !['string', 'url', 'integer', 'boolean'].includes(configuration.valueType)
        || (configuration.default !== undefined
          && typeof configuration.default !== 'string'
          && typeof configuration.default !== 'number'
          && typeof configuration.default !== 'boolean')
        || (configuration.kubernetes !== undefined
          && (!configMap?.name || !configMap.key))) {
        diagnostics.push(
          `Profile provider ${selection.qualification.key} branch ${branch.variant} private configuration ${configuration.alias} must retain typed environment provenance.`,
        );
      }
    }
    for (const credential of runtime.credentials) {
      if (
        credential.secret.apiVersion !== 'v1'
        || credential.secret.kind !== 'Secret'
        || !credential.secret.name.trim()
        || !credential.key.trim()
        || (credential.source !== undefined && (credential.source.kind !== 'hostEnvironment'
          || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(credential.source.name)))
      ) {
        diagnostics.push(
          `Profile provider ${selection.qualification.key} branch ${branch.variant} private credential ${credential.alias} must name one exact v1 Secret key.`,
        );
      }
    }
    if (runtime.postgres.some(({ databaseProviderNodeId }) => !databaseProviderNodeId.trim())) {
      diagnostics.push(
        `Profile provider ${selection.qualification.key} branch ${branch.variant} private PostgreSQL dependencies must reference TransactionalDatabase providers.`,
      );
    }
    if ((runtime.providers ?? []).some(({ operations }) =>
      !Array.isArray(operations)
      || new Set(operations).size !== operations.length
      || operations.some((operation) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(operation)
        || ['__proto__', 'prototype', 'constructor'].includes(operation)))) {
      diagnostics.push(
        `Profile provider ${selection.qualification.key} branch ${branch.variant} private provider dependencies require unique static operation names.`,
      );
    }
  }
  const transitionPairs = new Set<string>();
  for (const transition of selection.transitions) {
    const pair = `${transition.from}\u0000${transition.to}`;
    if (
      transition.from === transition.to
      || !descriptor.variants.includes(transition.from)
      || !descriptor.variants.includes(transition.to)
    ) {
      diagnostics.push(
        `Profile provider ${selection.qualification.key} has invalid transition ${transition.from} -> ${transition.to}.`,
      );
    }
    if (transitionPairs.has(pair)) {
      diagnostics.push(
        `Profile provider ${selection.qualification.key} duplicates transition ${transition.from} -> ${transition.to}.`,
      );
    }
    transitionPairs.add(pair);
    if (transition.destructive && !transition.acknowledgement?.trim()) {
      diagnostics.push(
        `Profile provider ${selection.qualification.key} destructive transition ${transition.from} -> ${transition.to} requires acknowledgement.`,
      );
    }
  }
  for (const from of descriptor.variants) {
    for (const to of descriptor.variants) {
      if (from !== to && !transitionPairs.has(`${from}\u0000${to}`)) {
        diagnostics.push(
          `Profile provider ${selection.qualification.key} has no transition policy for ${from} -> ${to}.`,
        );
      }
    }
  }
  return diagnostics;
}
