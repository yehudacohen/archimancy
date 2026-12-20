// typecast-file-boundary: Profile resolution validates provider tokens and implementation metadata before erasing capability-specific generics into the canonical implementation graph.
import {
  type ApplicationCapabilityReference,
  type ApplicationImplementationToken,
  type ApplicationImplementationPlan,
  type ApplicationImplementationDeclaration,
  type ApplicationImplementationResolutionInput,
  type ApplicationMemberSlotProviderReference,
  type ApplicationProviderPrivateRuntimeContract,
  type ApplicationProviderCallbackRuntimeContract,
  type JsonValue,
  type ApplicationSourceProvenance,
  canonicalJsonV1String,
  resolveApplicationImplementationPlan,
  snapshotApplicationMemberSlotProviderReference,
  sourceProvenance,
} from '@archimancy/core';
import { type ApplicationLayout, type ApplicationLayoutHttpGroup, snapshotApplicationLayout } from '@archimancy/core/layout';
import { digestApplicationDeploymentValue, sha256Hex } from '@archimancy/deployment-contract/value-digest';
import {
  type ApplicationCapabilityImplementation,
  applicationCapabilityImplementationMetadata,
  applicationCapabilityImplementationValue,
} from './application-capability-implementation.js';
import type { ApplicationProviderToken, ApplicationQualifiedProviderToken } from './application-providers.js';
import {
  IdentityProvider,
  applicationCallableProviderRuntimeBinding,
  applicationProviderPrivateRuntimeFor,
  applicationProviderPrivateRuntimeMatches,
  applicationProviderQualificationFor,
  applicationProviderTokenName,
  isApplicationQualifiedProviderToken,
} from './application-providers.js';
import { portableClosedApplicationCallback, serializeApplicationCallback } from './application-callback.js';
import { applicationQueryBindingForOperation } from './application-queries.js';
import { analyzeApplicationServerRouteSource } from './application-route-source.js';
import { applicationTypeKroGraphValue } from './application-typekro-values.js';

interface ApplicationAssemblyProfilePolicies {
  readonly retention?: 'retain' | 'delete';
  readonly deletionApproval?: 'required' | 'automatic';
  /** Used by Local workers. Other deployment targets retain their normal runtime. */
  readonly memberReplacement?: ApplicationMemberSlotProviderReference;
  /**
   * Local development only, with `memberReplacement`: the stack-side member
   * update resource the Local Alchemy stack declares for an in-place edit.
   * The export implements `ApplicationLocalMemberUpdateResourceProvider`.
   */
  readonly memberUpdate?: ApplicationMemberSlotProviderReference;
}

/** What a profile writes to `defaults(...)`. */
export interface ApplicationAssemblyProfileDefaultsInput extends ApplicationAssemblyProfilePolicies {
  /**
   * The production layout this profile selects: a few groups per kind, each split
   * after the first carrying a reason. Source code is unchanged; without a layout
   * the authored placement compiles exactly as before.
   */
  readonly layout?: ApplicationProfileLayout;
}

/** What a profile stores: the layout is plain data, with gateway query handles already resolved to query ids, ready for `applicationGraphWithLayout`. */
export interface ApplicationAssemblyProfileDefaults extends ApplicationAssemblyProfilePolicies {
  readonly layout?: ApplicationLayout;
}

/** A layout as a profile writes it: gateway partitions may name queries by handle. */
export interface ApplicationProfileLayout extends Omit<ApplicationLayout, 'http'> {
  readonly http?: readonly (Omit<ApplicationLayoutHttpGroup, 'members'> & {
    readonly members: readonly { readonly gateway: string; readonly queries: readonly (string | object)[] | 'anonymous' }[];
  })[];
}

/** Stores a profile layout as data: query handles become their query ids, then the shape is validated. */
function snapshotProfileLayout(profile: string, layout: ApplicationProfileLayout): ApplicationLayout {
  const queryId = (query: unknown): unknown => {
    if (typeof query === 'string') return query;
    const binding = applicationQueryBindingForOperation(query) ?? query;
    const id = binding && (typeof binding === 'object' || typeof binding === 'function') && Reflect.get(binding, 'kind') === 'applicationQuery'
      ? Reflect.get(binding, 'id') : undefined;
    if (typeof id !== 'string') throw new Error(`LAYOUT_INVALID: profile ${profile} layout names a gateway query that is not a registered query handle or id.`);
    return id;
  };
  const http = layout.http?.map(group => ({ ...group, members: group.members.map(member => ({
    ...member, queries: member.queries === 'anonymous' ? member.queries : member.queries.map(queryId),
  })) }));
  return snapshotApplicationLayout(http === undefined ? layout : { ...layout, http });
}

/**
 * Opt out of in-place member updates on Local development:
 * `profile.defaults({ memberReplacement: localProcessMemberReplacement })`.
 * Every body edit then replaces the affected worker process, as on other targets.
 */
export const localProcessMemberReplacement: ApplicationMemberSlotProviderReference = Object.freeze({
  specifier: '@archimancy/runtime/member-slot', export: 'applicationProcessMemberSlotProvider',
});

export interface ApplicationAssemblyProfileQualification {
  readonly id: string;
}

export interface ApplicationProfileFragment {
  readonly id: string;
  readonly configure: (profile: ApplicationAssemblyProfileBuilder) => void;
}

export interface ApplicationAssemblyProfileBuilder {
  provide<TContract>(
    token: ApplicationProviderToken<TContract>,
    implementation: ApplicationCapabilityImplementation<NoInfer<Extract<TContract, object>>>,
  ): void;
  include(fragment: ApplicationProfileFragment): void;
  /** Whether this profile, including its fragments so far, already binds the capability. */
  provides(token: ApplicationProviderToken<unknown>): boolean;
  qualify(qualification: ApplicationAssemblyProfileQualification): void;
  defaults(defaults: ApplicationAssemblyProfileDefaultsInput): void;
}

export interface ApplicationAssemblyProfileDefinition {
  readonly apiVersion: 'archimancy.assemblyProfile/v1alpha1';
  readonly application: string;
  readonly name: string;
  readonly fragments: readonly string[];
  readonly defaults: ApplicationAssemblyProfileDefaults;
  readonly qualifications: readonly ApplicationAssemblyProfileQualification[];
  readonly resolutionInput: ApplicationImplementationResolutionInput;
  plan(): ApplicationImplementationPlan;
}

export interface ApplicationAssemblyProfileCatalog {
  profile(
    name: string,
    configure: (profile: ApplicationAssemblyProfileBuilder) => void,
    options?: { readonly provenance?: ApplicationSourceProvenance },
  ): ApplicationAssemblyProfileDefinition;
  get(name: string): ApplicationAssemblyProfileDefinition | undefined;
  list(): readonly ApplicationAssemblyProfileDefinition[];
  plan(name: string): ApplicationImplementationPlan;
}

interface CapturedProfileBinding {
  readonly token: ApplicationProviderToken<unknown>;
  readonly implementation: ApplicationCapabilityImplementation<object>;
}

const capturedBindings = new WeakMap<
  ApplicationAssemblyProfileCatalog,
  ReadonlyMap<string, ReadonlyMap<string, CapturedProfileBinding>>
>();

/** @internal Resolves authoring-time values from the same validated declarations used by the implementation plan. */
export function applicationAssemblyProfileBindingSelection<TImplementation>(
  catalog: ApplicationAssemblyProfileCatalog,
  token: ApplicationQualifiedProviderToken<TImplementation>,
): {
  readonly cases: Readonly<Record<string, TImplementation>>;
  readonly profiles: readonly { readonly name: string; readonly digest: string }[];
} {
  const profiles = catalog.list();
  if (profiles.length === 0) {
    throw new Error(`Application ${token.qualification.key} has no assembly profiles to inject.`);
  }
  const byProfile = capturedBindings.get(catalog);
  const key = capabilityKey(capabilityReference(token));
  const cases: Record<string, TImplementation> = {};
  const provenance: { name: string; digest: string }[] = [];
  for (const profile of profiles) {
    const binding = byProfile?.get(profile.name)?.get(key);
    if (!binding) continue;
    // typecast: catalog registration validated this implementation against the exact versioned capability key.
    cases[profile.name] = binding.implementation as TImplementation;
    provenance.push({ name: profile.name, digest: profile.resolutionInput.profile.digest });
  }
  if (provenance.length === 0) {
    throw new Error(`Application ${token.qualification.key} cannot be injected: no assembly profile binds it.`);
  }
  return { cases: Object.freeze(cases), profiles: Object.freeze(provenance) };
}

export function profileFragment(
  id: string,
  configure: (profile: ApplicationAssemblyProfileBuilder) => void,
): ApplicationProfileFragment {
  return Object.freeze({
    id: requiredStableName(id, 'Profile fragment'),
    configure,
  });
}

export function createApplicationAssemblyProfileCatalog(
  application: string,
): ApplicationAssemblyProfileCatalog {
  requiredStableName(application, 'Application');
  const profiles = new Map<string, ApplicationAssemblyProfileDefinition>();
  const bindingsByProfile = new Map<string, ReadonlyMap<string, CapturedProfileBinding>>();

  const catalog: ApplicationAssemblyProfileCatalog = {
    profile(
      name: string,
      configure: (profile: ApplicationAssemblyProfileBuilder) => void,
      options: { readonly provenance?: ApplicationSourceProvenance } = {},
    ) {
      requiredStableName(name, 'Application profile');
      if (profiles.has(name)) {
        throw new Error(`Application ${application} profile ${name} is already declared.`);
      }
      const provenance = options.provenance ?? sourceProvenance({
        origin: 'framework-generated',
        symbol: name,
        generatedBy: 'application.profile',
      });
      const bindings = new Map<string, {
        readonly token: ApplicationProviderToken<unknown>;
        readonly implementation: ApplicationCapabilityImplementation<object>;
      }>();
      const fragments = new Set<string>();
      const activeFragments: string[] = [];
      const qualifications = new Map<string, ApplicationAssemblyProfileQualification>();
      let defaults: ApplicationAssemblyProfileDefaults = {};

      const builder: ApplicationAssemblyProfileBuilder = {
        provide(token, implementation) {
          const capability = capabilityReference(token);
          const key = capabilityKey(capability);
          if (bindings.has(key)) {
            throw new Error(`Application profile ${name} binds ${key} more than once.`);
          }
          const metadata = applicationCapabilityImplementationMetadata(implementation);
          if (!metadata) {
            throw new Error(
              `Application profile ${name} provider ${key} is not an inspectable capability implementation. Maintained constructors must preserve provider metadata.`,
            );
          }
          const implementationCapability = capabilityReference(metadata.token);
          if (implementationCapability.interface !== capability.interface) {
            throw new Error(
              `Application profile ${name} cannot bind ${capabilityKey(implementationCapability)} to ${key}.`,
            );
          }
          bindings.set(key, {
            token,
            implementation: implementation as ApplicationCapabilityImplementation<object>,
          });
        },
        provides(token) {
          return bindings.has(capabilityKey(capabilityReference(token)));
        },
        include(fragment) {
          if (fragments.has(fragment.id)) return;
          if (activeFragments.includes(fragment.id)) {
            throw new Error(
              `Application profile fragment cycle: ${[...activeFragments, fragment.id].join(' -> ')}.`,
            );
          }
          activeFragments.push(fragment.id);
          try {
            fragment.configure(builder);
            fragments.add(fragment.id);
          } finally {
            activeFragments.pop();
          }
        },
        qualify(qualification) {
          const id = requiredStableName(qualification.id, 'Profile qualification');
          qualifications.set(id, Object.freeze({ id }));
        },
        defaults(next) {
          const { memberReplacement, memberUpdate, layout, ...policies } = next;
          defaults = Object.freeze({ ...defaults, ...policies, ...(layout === undefined ? {} : {
            layout: snapshotProfileLayout(name, layout),
          }), ...(memberReplacement === undefined ? {} : {
            memberReplacement: snapshotApplicationMemberSlotProviderReference(memberReplacement),
          }), ...(memberUpdate === undefined ? {} : {
            memberUpdate: snapshotApplicationMemberSlotProviderReference(memberUpdate),
          }) });
          if (defaults.memberUpdate && !defaults.memberReplacement) {
            throw new Error(`Application profile ${name} selects a member update resource without a member replacement provider.`);
          }
          if (defaults.memberUpdate && defaults.memberReplacement?.specifier === localProcessMemberReplacement.specifier
            && defaults.memberReplacement.export === localProcessMemberReplacement.export) {
            throw new Error(`Application profile ${name} opts out of in-place member updates but selects a member update resource.`);
          }
        },
      };
      configure(builder);
      if (bindings.size === 0) {
        throw new Error(`Application profile ${name} must provide at least one capability.`);
      }

      const resolutionInput = profileResolutionInput({
        application,
        name,
        provenance,
        bindings,
        fragments: [...fragments],
        defaults,
        qualifications: [...qualifications.values()],
      });
      const definition: ApplicationAssemblyProfileDefinition = Object.freeze({
        apiVersion: 'archimancy.assemblyProfile/v1alpha1',
        application,
        name,
        fragments: Object.freeze([...fragments].sort()),
        defaults,
        qualifications: Object.freeze([...qualifications.values()].sort((left, right) => left.id.localeCompare(right.id))),
        resolutionInput,
        plan: () => resolveApplicationImplementationPlan(resolutionInput),
      });
      profiles.set(name, definition);
      bindingsByProfile.set(name, new Map(bindings));
      return definition;
    },
    get(name: string) {
      return profiles.get(name);
    },
    list() {
      return Object.freeze([...profiles.values()].sort((left, right) => left.name.localeCompare(right.name)));
    },
    plan(name: string) {
      const profile = profiles.get(name);
      if (!profile) {
        throw new Error(
          `Application ${application} has no profile ${name}. Available profiles: ${[...profiles.keys()].sort().join(', ') || '<none>'}.`,
        );
      }
      return profile.plan();
    },
  };
  capturedBindings.set(catalog, bindingsByProfile);
  return Object.freeze(catalog);
}

function profileResolutionInput(input: {
  readonly application: string;
  readonly name: string;
  readonly provenance: ApplicationSourceProvenance;
  readonly bindings: ReadonlyMap<string, {
    readonly token: ApplicationProviderToken<unknown>;
    readonly implementation: ApplicationCapabilityImplementation<object>;
  }>;
  readonly fragments: readonly string[];
  readonly defaults: ApplicationAssemblyProfileDefaults;
  readonly qualifications: readonly ApplicationAssemblyProfileQualification[];
}): ApplicationImplementationResolutionInput {
  const declarations: ApplicationImplementationDeclaration[] = [];
  const bindings: ApplicationImplementationResolutionInput['bindings'][number][] = [];
  const keys = new Map<object, string>();
  const boundIdentities = new Map<object, string>();
  for (const [capability, entry] of [...input.bindings.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    // A reusable implementation retains its explicit binding identity even
    // when an alphabetically earlier consumer discovers it as a dependency.
    if (!boundIdentities.has(entry.implementation)) boundIdentities.set(entry.implementation, capability);
  }
  const visit = (
    implementation: ApplicationCapabilityImplementation<object>,
    identity: ApplicationImplementationDeclaration['identity'],
    fallbackKey: string,
    boundToken?: ApplicationProviderToken<unknown>,
  ): string => {
    const metadata = applicationCapabilityImplementationMetadata(implementation);
    if (!metadata) {
      throw new Error(`Implementation ${fallbackKey} lost its provider metadata.`);
    }
    const tokenSpecificCallableRuntime = Boolean(
      boundToken?.callableRuntime?.bind && !metadata.token.callableRuntime?.bind,
    );
    const existing = tokenSpecificCallableRuntime ? undefined : keys.get(implementation);
    if (existing) return existing;
    const boundCapability = boundIdentities.get(implementation);
    const key = `implementation:${fallbackKey}`;
    if (!tokenSpecificCallableRuntime) keys.set(implementation, key);
    const dependencies: ApplicationImplementationDeclaration['dependencies'][number][] = [];
    for (const dependency of metadata.dependencies) {
      const requirement = capabilityReference(dependency.requirement);
      if (isCapabilityToken(dependency.input)) {
        dependencies.push({
          slot: dependency.slot,
          requirement,
          requiredGuarantees: [...(dependency.requiredGuarantees ?? [])],
          operations: [...dependency.operations],
          input: { kind: 'capability-reference', capability: capabilityReference(dependency.input) },
          visibility: dependency.visibility ?? 'private',
        });
        continue;
      }
      const dependencyKey = visit(
        dependency.input,
        { kind: 'inline', parent: key, slot: dependency.slot },
        `${fallbackKey}/${dependency.slot}`,
      );
      dependencies.push({
        slot: dependency.slot,
        requirement,
        requiredGuarantees: [...(dependency.requiredGuarantees ?? [])],
        operations: [...dependency.operations],
        input: { kind: 'implementation', declaration: dependencyKey },
        visibility: dependency.visibility ?? 'private',
      });
    }
    const runtimeToken = boundToken?.callableRuntime?.bind ? boundToken : metadata.token;
    const callableRuntime = applicationCallableProviderRuntimeBinding(
      runtimeToken,
      implementation,
    );
    const privateRuntime = applicationProviderPrivateRuntimeFor(implementation);
    if (privateRuntime && !applicationProviderPrivateRuntimeMatches(privateRuntime.token, metadata.token)) {
      throw new Error(`Implementation ${key} has private runtime construction for another capability or qualifier.`);
    }
    // Identity callbacks run in the application's workloads whether the
    // identity service is external or an Ory stack the application owns.
    const callbackRuntime = privateRuntime === undefined && !metadata.deploymentFamily
      && ((metadata.lifecycle === 'external' && !metadata.deploymentContributor)
        || (metadata.lifecycle === 'application' && metadata.deploymentContributor === '@archimancy/deployment-compiler/providers/ory-identity'))
      ? capturedIdentityCallbackRuntime(implementation, metadata.token)
      : undefined;
    declarations.push({
      key,
      capability: capabilityReference(metadata.token),
      provider: metadata.provider,
      configuration: metadata.configuration,
      ...(callableRuntime === undefined
        ? {}
        : {
            callableRuntime: applicationTypeKroGraphValue(
              callableRuntime,
            ) as JsonValue,
          }),
      ...(privateRuntime === undefined
        ? {}
        : {
            // typecast: the typed constructor contract is lowered to its
            // portable graph representation without changing its fields.
            privateRuntime: applicationTypeKroGraphValue(
              privateRuntime.contract,
            ) as ApplicationProviderPrivateRuntimeContract,
          }),
      ...(callbackRuntime ? { callbackRuntime } : {}),
      identity: metadata.explicitIdentity
        ? { kind: 'named', name: metadata.explicitIdentity }
        : boundCapability
          ? { kind: 'binding', binding: boundCapability }
        : identity,
      provenance: input.provenance,
      configurationDigest: metadata.configurationDigest,
      configurationSources: metadata.configurationSources,
      guarantees: metadata.guarantees,
      ...(metadata.display ? { display: metadata.display } : {}),
      runtimeAdapter: metadata.runtimeAdapter,
      ...(metadata.deploymentFamily ? { deploymentFamily: metadata.deploymentFamily } : {}),
      ...(metadata.deploymentContributor ? { deploymentContributor: metadata.deploymentContributor } : {}),
      readiness: metadata.readiness,
      lifecycle: metadata.lifecycle,
      migration: metadata.migration,
      evidence: metadata.evidence,
      maturity: metadata.maturity,
      dependencies,
    });
    return key;
  };

  for (const [capability, entry] of [...input.bindings.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const key = visit(
      entry.implementation,
      { kind: 'binding', binding: capability },
      capability,
      entry.token,
    );
    bindings.push({
      id: `binding:${capability}`,
      capability: capabilityReference(entry.token),
      implementation: key,
      provenance: input.provenance,
    });
  }

  const profileDigest = `sha256:${sha256Hex(canonicalJsonV1String({
    application: input.application,
    profile: input.name,
    bindings: bindings.map(({ id, capability, implementation }) => ({ id, capability, implementation })),
    fragments: [...input.fragments].sort(),
    defaults: input.defaults,
    qualifications: input.qualifications.map(({ id }) => id).sort(),
  }))}`;
  return Object.freeze({
    application: input.application,
    profile: {
      id: input.name,
      digest: profileDigest,
      provenance: Object.freeze([input.provenance]),
      ...(input.defaults.memberReplacement ? { memberReplacement: input.defaults.memberReplacement } : {}),
      ...(input.defaults.memberUpdate ? { memberUpdate: input.defaults.memberUpdate } : {}),
      ...(input.defaults.layout ? { layout: input.defaults.layout } : {}),
    },
    declarations: Object.freeze(declarations),
    bindings: Object.freeze(bindings),
  });
}

function capabilityReference(token: ApplicationProviderToken<unknown>): ApplicationCapabilityReference {
  const base = isApplicationQualifiedProviderToken(token) ? token.base : token;
  const contract = base.contract;
  if (!contract) {
    throw new TypeError(
      `Capability ${applicationProviderTokenName(token)} requires a versioned provider contract.`,
    );
  }
  const qualification = applicationProviderQualificationFor(token);
  return Object.freeze({
    interface: `${contract.interface}@${contract.version}`,
    ...(qualification ? { qualifier: qualification.name } : {}),
  });
}

function capabilityKey(capability: ApplicationCapabilityReference): string {
  return `${capability.interface}:${capability.qualifier ?? 'default'}`;
}

function isCapabilityToken(value: unknown): value is ApplicationImplementationToken<object> {
  return Boolean(
    value
    && typeof value === 'object'
    && typeof Reflect.get(value, 'name') === 'string'
    && Reflect.get(value, 'contract'),
  );
}

function requiredText(value: string, label: string): string {
  if (!value.trim()) throw new TypeError(`${label} must not be empty.`);
  return value;
}

function requiredStableName(value: string, label: string): string {
  const normalized = requiredText(value, label);
  if (!/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u.test(normalized)) {
    throw new TypeError(`${label} ${JSON.stringify(value)} must be a stable lowercase identifier.`);
  }
  return normalized;
}


function capturedIdentityCallbackRuntime(implementation: object,
  token: ApplicationProviderToken<object>): ApplicationProviderCallbackRuntimeContract | undefined {
  const base = isApplicationQualifiedProviderToken(token) ? token.base : token;
  if (base !== IdentityProvider) return undefined;
  const value = applicationCapabilityImplementationValue(implementation);
  if (!value || !IdentityProvider.accepts) return undefined;
  const operations: readonly ('authenticate' | 'authenticateOptional' | 'handle' | 'ready')[] =
    ['authenticate', 'authenticateOptional', 'handle', 'ready'];
  const callbacks: ApplicationProviderCallbackRuntimeContract['callbacks'][number][] = [];
  for (const operation of operations) {
    const descriptor = Object.getOwnPropertyDescriptor(value, operation);
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || typeof descriptor.value !== 'function') return undefined;
    // typecast: own static function value was checked; no bound/injected facade is captured.
    const callback = serializeApplicationCallback({ registrar: 'IdentityProvider', argumentIndex: operation === 'authenticate' ? 0 : 1,
      property: operation, label: `Selected identity ${operation}`, callback: descriptor.value as (...args: never[]) => unknown,
      allowDeferredResolution: true });
    // The captured leaf reconstructs methods, not arbitrary instance fields.
    if (/\bthis\b/u.test(analyzeApplicationServerRouteSource(callback.source).strippedSource)) return undefined;
    callbacks.push({ operation, callback: portableClosedApplicationCallback(callback) });
  }
  const validate = portableClosedApplicationCallback(serializeApplicationCallback({
    registrar: 'IdentityProvider', argumentIndex: 1, property: 'validate',
    label: 'Selected identity runtime validator', callback: IdentityProvider.accepts, allowDeferredResolution: true,
  }));
  const mode = Object.getOwnPropertyDescriptor(value, 'authenticationMode');
  if (mode && (!Object.hasOwn(mode, 'value') || mode.value !== 'provider-evidence')) return undefined;
  const body = { kind: 'captured-identity-callbacks' as const,
    ...(mode ? { authenticationMode: 'provider-evidence' as const } : {}), callbacks, validate };
  return Object.freeze({ ...body, digest: digestApplicationDeploymentValue(body) });
}
