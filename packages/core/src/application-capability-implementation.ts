// typecast-file-boundary: Hidden provider declarations preserve the validated implementation value and add only the stable identity authoring method.
import type { ApplicationImplementationDeclaration, ApplicationProviderConstructorReference } from './application-implementation-plan.js';
import type { ApplicationProviderMaturity } from './application-foundation.js';
import type { JsonValue } from './common.js';

/** Portable structural capability token; application tokens may add runtime authoring methods. */
export interface ApplicationImplementationToken<TImplementation = unknown> {
  readonly name: string;
  readonly contract?: {
    readonly apiVersion: 'archimancy.provider/v1alpha1';
    readonly interface: string;
    readonly version: string;
    readonly requirements: readonly string[];
    readonly guarantees: readonly string[];
  };
  readonly accepts?: (value: unknown) => value is TImplementation;
}

/** Explanation-only label for a capability implementation. Excluded from identity and every digest. */
export interface ApplicationImplementationDisplay {
  /** The constructor the author called, such as `Capability.variant`. */
  readonly constructor: string;
  /** A short statement of what the constructor does for this environment. */
  readonly detail?: string;
}

export interface ApplicationCapabilityImplementationOptions<TImplementation extends object> {
  readonly provider: ApplicationProviderConstructorReference;
  /**
   * Secret-safe deployment/runtime configuration when the implementation
   * value also contains callable methods. Omit for data-only providers.
   */
  readonly configuration?: JsonValue;
  /**
   * Optional precomputed digest for generated/provider-tooling callers. Normal
   * provider constructors should omit it and let the framework derive the
   * canonical Secret-safe configuration digest and provenance.
   */
  readonly configurationDigest?: string;
  readonly configurationSources?: ApplicationImplementationDeclaration['configurationSources'];
  readonly guarantees?: readonly string[];
  /**
   * How an environment explanation names this implementation. Display only:
   * it is never part of implementation identity, configuration digests or
   * plan digests, so labelling a constructor cannot move a deployed environment.
   */
  readonly display?: ApplicationImplementationDisplay;
  readonly runtimeAdapter: string;
  readonly deploymentFamily?: 'aws' | 'kubernetes';
  readonly deploymentContributor?: string;
  readonly readiness: string;
  readonly lifecycle: ApplicationImplementationDeclaration['lifecycle'];
  readonly migration: string;
  readonly evidence?: readonly string[];
  readonly maturity: ApplicationProviderMaturity;
  readonly dependencies?: readonly ApplicationCapabilityImplementationDependency[];
  readonly value: TImplementation;
}

export interface ApplicationCapabilityImplementationDependency {
  readonly slot: string;
  readonly requirement: ApplicationImplementationToken<object>;
  readonly requiredGuarantees?: readonly string[];
  readonly operations: readonly string[];
  readonly input:
    | ApplicationCapabilityImplementation<object>
    | ApplicationImplementationToken<object>;
  readonly visibility?: 'private' | 'explicitly-provided';
}

export type ApplicationCapabilityImplementation<TImplementation extends object> = TImplementation & {
  identified(name: string): ApplicationCapabilityImplementation<TImplementation>;
};


export interface ApplicationCapabilityImplementationSource extends ApplicationCapabilityImplementationOptions<object> {
  readonly token: ApplicationImplementationToken<object>;
  readonly explicitIdentity?: string;
}

const declarations = new WeakMap<object, ApplicationCapabilityImplementationSource>();

/** Provider-author boundary. Carries declarations only; configuration normalization and resolution remain in the application assembly boundary. */
export function declareApplicationCapabilityImplementation<TContract extends object, TImplementation extends TContract = TContract>(
  token: ApplicationImplementationToken<TContract>,
  options: ApplicationCapabilityImplementationOptions<TImplementation>,
): ApplicationCapabilityImplementation<TImplementation> {
  if (!token.contract) throw new TypeError('Capability implementation requires a versioned provider token.');
  if (token.accepts && !token.accepts(options.value) && !isMatchingPrivateRuntime(token, options.value)) {
    throw new TypeError(`Capability implementation does not satisfy ${token.contract.interface}/${token.contract.version}.`);
  }
  return implementationProxy(options.value, Object.freeze({
    ...options,
    token,
    provider: Object.freeze({ ...options.provider }),
    ...(options.guarantees ? { guarantees: Object.freeze([...options.guarantees]) } : {}),
    ...(options.evidence ? { evidence: Object.freeze([...options.evidence]) } : {}),
    // Capture declared authority without cloning implementation/token identities:
    // those references are the canonical resolver's explicit sharing signal.
    dependencies: Object.freeze((options.dependencies ?? []).map(dependency => Object.freeze({
      ...dependency,
      operations: Object.freeze([...dependency.operations]),
      ...(dependency.requiredGuarantees
        ? { requiredGuarantees: Object.freeze([...dependency.requiredGuarantees]) }
        : {}),
    }))),
  }));
}

/** A private constructor is validated by its provider author, then materialized only at runtime. */
function isMatchingPrivateRuntime(
  token: ApplicationImplementationToken<object>,
  value: object,
): boolean {
  const metadata = Reflect.get(value, Symbol.for('archimancy.applicationProviderPrivateRuntime'));
  return Boolean(metadata && typeof metadata === 'object'
    && Reflect.get(metadata, 'token') === token
    && Reflect.get(Reflect.get(metadata, 'contract') ?? {}, 'apiVersion') === 'archimancy.providerRuntime/v1alpha1');
}

/** @internal One registry shared by portable and application-package constructors. */
export function applicationCapabilityImplementationSource(value: object): ApplicationCapabilityImplementationSource | undefined {
  return declarations.get(value);
}

function implementationProxy<TImplementation extends object>(
  value: TImplementation,
  source: ApplicationCapabilityImplementationSource,
): ApplicationCapabilityImplementation<TImplementation> {
  const proxy = new Proxy(value, {
    get(target, property, receiver) {
      if (property === 'identified') {
        return (name: string) => {
          if (!/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u.test(name)) {
            throw new TypeError('Capability implementation identity must be a stable lowercase identifier.');
          }
          return implementationProxy(target, Object.freeze({ ...source, explicitIdentity: name }));
        };
      }
      return Reflect.get(target, property, receiver);
    },
  }) as ApplicationCapabilityImplementation<TImplementation>;
  declarations.set(proxy, source);
  return proxy;
}
