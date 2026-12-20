// typecast-file-boundary: This provider-author boundary validates structural capability contracts before attaching hidden generic implementation metadata.
import {
  type ApplicationCapabilityImplementation,
  type ApplicationCapabilityImplementationDependency,
  type ApplicationCapabilityImplementationOptions,
  type ApplicationImplementationDeclaration,
  type ApplicationImplementationDisplay,
  type ApplicationProviderConstructorReference,
  type ApplicationProviderMaturity,
  applicationCapabilityImplementationSource,
  canonicalJsonCompatibleV1Policy,
  canonicalJsonV1String,
  declareApplicationCapabilityImplementation,
  type JsonValue,
} from '@archimancy/core';
import { digestApplicationImplementationConfiguration } from '@archimancy/deployment-contract/value-digest';
import {
  applicationConfigurationProvenance,
  applicationConfigurationValueForDigest,
} from './application-configuration.js';
import {
  type ApplicationProviderToken,
  applicationProviderPrivateRuntimeFor,
  applicationProviderPrivateRuntimeMatches,
} from './application-providers.js';

export type { ApplicationCapabilityImplementation, ApplicationCapabilityImplementationDependency, ApplicationCapabilityImplementationOptions } from '@archimancy/core';

export interface ApplicationCapabilityImplementationMetadata {
  readonly token: ApplicationProviderToken<object>;
  readonly provider: ApplicationProviderConstructorReference;
  readonly configuration: JsonValue;
  readonly configurationDigest: string;
  readonly configurationSources: ApplicationImplementationDeclaration['configurationSources'];
  readonly guarantees: readonly string[];
  readonly display?: ApplicationImplementationDisplay;
  readonly runtimeAdapter: string;
  readonly deploymentFamily?: 'aws' | 'kubernetes';
  readonly deploymentContributor?: string;
  readonly readiness: string;
  readonly lifecycle: ApplicationImplementationDeclaration['lifecycle'];
  readonly migration: string;
  readonly evidence: readonly string[];
  readonly maturity: ApplicationProviderMaturity;
  readonly dependencies: readonly ApplicationCapabilityImplementationDependency[];
  readonly explicitIdentity?: string;
}

export interface MaintainedApplicationCapabilityImplementationOptions<
  TImplementation extends object,
> extends Omit<
  ApplicationCapabilityImplementationOptions<TImplementation>,
  'configurationDigest' | 'configurationSources' | 'value'
> {
  readonly value: TImplementation;
}

/**
 * Provider-author seam for an inspectable concrete implementation value.
 * Application authors normally receive these values from maintained provider
 * constructors and only call `.identified(...)` when a diagnostic asks them
 * to preserve identity across dynamic construction or source movement.
 */
export function defineApplicationCapabilityImplementation<TContract extends object, TImplementation extends TContract = TContract>(
  token: ApplicationProviderToken<TContract>,
  options: ApplicationCapabilityImplementationOptions<TImplementation>,
): ApplicationCapabilityImplementation<TImplementation> {
  const contract = providerContract(token);
  if (!contract) {
    throw new TypeError(
      `Capability implementation ${providerTokenName(token)} requires a versioned provider token.`,
    );
  }
  const privateRuntime = applicationProviderPrivateRuntimeFor(options.value);
  if (privateRuntime && !applicationProviderPrivateRuntimeMatches(privateRuntime.token, token)) {
    throw new TypeError(
      `Capability implementation ${providerTokenName(token)} received private runtime construction for another capability or qualifier.`,
    );
  }
  if (privateRuntime?.contract.parameters !== undefined
    && (options.configuration === undefined
      || canonicalJsonV1String(applicationConfigurationValueForDigest(options.configuration), canonicalJsonCompatibleV1Policy)
        !== canonicalJsonV1String(privateRuntime.contract.parameters, canonicalJsonCompatibleV1Policy))) {
    throw new TypeError('Private runtime parameters must equal the selected implementation configuration.');
  }
  if (token.accepts && !token.accepts(options.value) && !privateRuntime) {
    throw new TypeError(
      `Capability implementation does not satisfy ${contract.interface}/${contract.version}.`,
    );
  }
  const privateDependencies = privateRuntime?.dependencies ?? [];
  const implementationDependencies = options.dependencies ?? [];
  const privateSlots = new Set(privateDependencies.map(({ slot }) => slot));
  const duplicateSlot = implementationDependencies.find(({ slot }) =>
    privateSlots.has(slot));
  if (duplicateSlot) {
    throw new TypeError(
      `Private runtime provider dependency ${duplicateSlot.slot} must be declared once in defineApplicationProviderRuntime(...) or defineApplicationCapabilityImplementation(...).`,
    );
  }
  const dependencies = [...privateDependencies, ...implementationDependencies];
  return declareApplicationCapabilityImplementation(token, {
    value: options.value,
    ...normalizeImplementation(token, {
      ...options,
      ...(dependencies.length > 0 ? { dependencies } : {}),
    }),
  });
}

function normalizeImplementation<TImplementation extends object>(
  token: ApplicationProviderToken<TImplementation>,
  options: ApplicationCapabilityImplementationOptions<TImplementation>,
): ApplicationCapabilityImplementationMetadata {
  const contract = providerContract(token);
  if (!contract) throw new TypeError('Capability implementation requires a versioned provider token.');
  const configurationInput = options.configuration ?? options.value;
  const configuration = applicationConfigurationValueForDigest(configurationInput);
  const configurationDigest = options.configurationDigest ?? digestApplicationImplementationConfiguration(configuration);
  requireDigest(configurationDigest, 'Capability implementation configuration digest');
  const configurationSources = [...(options.configurationSources ?? applicationConfigurationProvenance(configurationInput))];
  for (const slot of applicationProviderPrivateRuntimeFor(options.value)?.contract.configuration ?? []) {
    const index = configurationSources.findIndex(source => source.kind === 'config' && source.reference === slot.reference);
    if (index < 0) configurationSources.push({ kind: 'config', reference: slot.reference, required: slot.required });
    else {
      const existing = configurationSources[index];
      if (!existing) throw new Error('Missing normalized configuration source');
      configurationSources[index] = { ...existing, required: existing.required || slot.required };
    }
  }
  configurationSources.sort((left, right) => left.kind.localeCompare(right.kind) || left.reference.localeCompare(right.reference));
  return Object.freeze({
    token: token as ApplicationProviderToken<object>,
    provider: Object.freeze({ ...options.provider }),
    configuration,
    configurationDigest,
    configurationSources: Object.freeze(configurationSources.map(source => Object.freeze({ ...source }))),
    guarantees: Object.freeze([...(options.guarantees ?? contract.guarantees)]),
    ...(options.display ? { display: Object.freeze({ ...options.display }) } : {}),
    runtimeAdapter: requiredText(options.runtimeAdapter, 'runtime adapter'),
    ...(options.deploymentFamily ? { deploymentFamily: options.deploymentFamily } : {}),
    ...(options.deploymentContributor
      ? { deploymentContributor: requiredText(options.deploymentContributor, 'deployment contributor') }
      : {}),
    readiness: requiredText(options.readiness, 'readiness contract'),
    lifecycle: options.lifecycle,
    migration: requiredText(options.migration, 'migration contract'),
    evidence: Object.freeze([...(options.evidence ?? [])]),
    maturity: options.maturity,
    dependencies: Object.freeze([...(options.dependencies ?? [])]),
  });
}

/** @internal Maintained constructors use one canonical, Secret-safe metadata path. */
export function maintainedApplicationCapabilityImplementation<TImplementation extends object>(
  token: ApplicationProviderToken<TImplementation>,
  options: MaintainedApplicationCapabilityImplementationOptions<TImplementation>,
): ApplicationCapabilityImplementation<TImplementation> {
  const normalizedConfiguration = applicationConfigurationValueForDigest(options.value);
  return defineApplicationCapabilityImplementation(token, {
    ...options,
    configurationDigest: digestApplicationImplementationConfiguration(normalizedConfiguration),
    configurationSources: applicationConfigurationProvenance(options.value),
  });
}

/** @internal Profile resolution reads metadata without exposing it in provider values. */
export function applicationCapabilityImplementationMetadata(
  value: object,
): ApplicationCapabilityImplementationMetadata | undefined {
  const source = applicationCapabilityImplementationSource(value);
  if (!source) return undefined;
  return Object.freeze({
    ...normalizeImplementation(source.token, source),
    ...(source.explicitIdentity ? { explicitIdentity: source.explicitIdentity } : {}),
  });
}

function providerContract(token: ApplicationProviderToken<unknown>) {
  const base = Reflect.get(token, 'base') as ApplicationProviderToken<unknown> | undefined;
  return (base ?? token).contract;
}

function providerTokenName(token: ApplicationProviderToken<unknown>): string {
  const qualification = Reflect.get(token, 'qualification') as { readonly name?: string } | undefined;
  return qualification?.name ? `${token.name}.${qualification.name}` : token.name;
}

function requiredText(value: string, label: string): string {
  if (!value.trim()) throw new TypeError(`${label} must not be empty.`);
  return value;
}

function requireDigest(value: string, label: string): void {
  if (!/^sha256:[a-f0-9]{64}$/u.test(value)) {
    throw new TypeError(`${label} must be a complete sha256 digest.`);
  }
}


/** @internal Original nominal value, not provider operation facades or copied declaration JSON. */
export function applicationCapabilityImplementationValue(value: object): object | undefined {
  return applicationCapabilityImplementationSource(value)?.value;
}
