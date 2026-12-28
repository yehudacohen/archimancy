// typecast-file-boundary: Public provider-runtime generics are serialized only after qualified-token, Secret-reference, callback-closure, and database-binding validation.
import type {
  ApplicationCapabilityImplementation,
  ApplicationCapabilityImplementationDependency,
  ApplicationProviderPrivateRuntimeContract,
  ApplicationResourceRef,
  JsonObject,
} from '@archimancy/core';
import { canonicalJsonV1Value } from '@archimancy/core';
import { assertApplicationConfigurationSetting } from '@archimancy/deployment-contract';
import { serializeApplicationCallback } from './application-callback.js';
import { applicationCapabilityImplementationMetadata } from './application-capability-implementation.js';
import {
  type ApplicationConfigSourceBinding,
  type ApplicationSecretSourceBinding,
  isApplicationConfigurationBinding,
} from './application-configuration.js';
import { applicationProviderGraphNodeId } from './application-identifiers.js';
import type { ApplicationQualifiedProviderBinding } from './application-profiles.js';
import {
  bindApplicationProviderDependencies,
  bindApplicationProviderOperation,
} from './application-provider-dependencies.js';
import {
  type ApplicationProviderBinding,
  type ApplicationProviderToken,
  type ApplicationQualifiedProviderToken,
  type ApplicationTransactionalDatabaseProvider,
  applicationProviderPrivateRuntimeImplementation,
  applicationProviderQualificationFor,
  applicationProviderTokenName,
  isApplicationQualifiedProviderToken,
} from './application-providers.js';
import { resolveActiveApplicationProviderOperation } from './application-provider-telemetry-runtime.js';
import type { ApplicationPostgresSql } from './postgres-runtime-contract.js';
import type { ApplicationDatabaseClient } from './relational-runtime.js';

export type ApplicationProviderPrivatePostgresSql = Omit<ApplicationPostgresSql, 'end'>;

export interface ApplicationProviderPrivatePostgresRuntime {
  readonly sql: ApplicationProviderPrivatePostgresSql;
  readonly database: string;
  /** Drizzle transaction on this exact provider-owned PostgreSQL dependency.
   * Await the work inside the callback. This does not install application-model
   * trusted context or participate in an enclosing managed model transaction. */
  readonly transaction: ApplicationDatabaseClient<Readonly<Record<string, unknown>>>['transaction'];
}

export interface ApplicationProviderPrivateProviderDependency<
  TInput extends object = object,
  TOperations extends readonly string[] = readonly string[],
> {
  /** A qualified capability reference or an inspectable implementation value. */
  readonly input: TInput;
  readonly operations: TOperations;
  readonly requiredGuarantees?: readonly string[];
}

type PrivateDependencyImplementation<TInput> =
  TInput extends ApplicationQualifiedProviderToken<infer TImplementation> ? TImplementation
    : TInput extends ApplicationCapabilityImplementation<infer TImplementation> ? TImplementation
    : never;

type PrivateDependencyCallableKey<TInput> = Exclude<Extract<{
  [K in keyof PrivateDependencyImplementation<TInput>]:
    PrivateDependencyImplementation<TInput>[K] extends (...args: never[]) => unknown ? K : never;
}[keyof PrivateDependencyImplementation<TInput>], string>, 'identified'>;

type CheckedPrivateProviderDependencies<TProviders> = {
  readonly [K in keyof TProviders]: TProviders[K] extends ApplicationProviderPrivateProviderDependency<infer TInput>
    ? TProviders[K] & { readonly operations: readonly PrivateDependencyCallableKey<TInput>[] }
    : never;
};

type PrivateDependencyOperations<TDependency> =
  TDependency extends ApplicationProviderPrivateProviderDependency<infer TInput, infer TOperations>
    ? Pick<PrivateDependencyImplementation<TInput>, Extract<TOperations[number], keyof PrivateDependencyImplementation<TInput>>>
    : never;

type HydratedPrivateConfigurationValue<TBinding> =
  TBinding extends ApplicationConfigSourceBinding<infer TValue>
    ? TValue extends URL ? string
      : TValue extends string | number | boolean | undefined ? TValue
      : never
    : string | number | boolean;

/** Selected assembly metadata supplied by the owning generated workload.
 * Informational context, not a credential, principal or reusable authority. */
export interface ApplicationProviderAssemblyProfile {
  readonly application: string;
  readonly name: string;
  readonly digest: string;
  readonly implementationId: string;
}

export interface ApplicationRuntimeSecretReader<
  TValue extends object = Readonly<Record<string, unknown>>,
> {
  use<TResult>(
    callback: (value: TValue, metadata: { readonly generation: number }) => TResult | Promise<TResult>,
  ): Promise<TResult>;
  useGeneration<TResult>(
    generation: number,
    callback: (value: TValue) => TResult | Promise<TResult>,
  ): Promise<TResult>;
}

export interface ApplicationProviderPrivateRuntime<
  TCredentials extends Readonly<Record<string, unknown>>,
  TPostgres extends Readonly<Record<string, unknown>>,
  TConfiguration extends Readonly<Record<string, unknown>> = Record<string, unknown>,
  TProviders extends Readonly<Record<string, ApplicationProviderPrivateProviderDependency>> = Record<string, never>,
  TParameters extends Readonly<Record<string, unknown>> = Record<string, never>,
> {
  readonly credentials: { readonly [K in keyof TCredentials]: string };
  readonly postgres: {
    readonly [K in keyof TPostgres]: ApplicationProviderPrivatePostgresRuntime;
  };
  readonly configuration: { readonly [K in keyof TConfiguration]: HydratedPrivateConfigurationValue<TConfiguration[K]> };
  readonly providers: { readonly [K in keyof TProviders]: PrivateDependencyOperations<TProviders[K]> };
  readonly parameters: Readonly<TParameters>;
  /** Readers for `application.runtimeSecret(...)` declarations that name this runtime as a reader. */
  readonly runtimeSecrets?: Readonly<Record<string, ApplicationRuntimeSecretReader>>;
  /** Actual selected assembly plan; absent for legacy installation selection.
   * Never reconstructed from provider parameters or request/environment input. */
  readonly assemblyProfile?: ApplicationProviderAssemblyProfile;
}

export interface ApplicationProviderPrivateCredentialReference {
  readonly secret: ApplicationResourceRef & {
    readonly apiVersion: 'v1';
    readonly kind: 'Secret';
    readonly name: string;
  };
  readonly key: string;
  /**
   * For an application-owned Secret: `secret.env('NAME')` supplies the value
   * from the operation host. On Kubernetes the variable becomes this Secret
   * key's data; Local reads `NAME` from the protected credential file. Omit
   * it when the Secret already exists.
   */
  readonly source?: ApplicationSecretSourceBinding;
}

export interface DefineApplicationProviderRuntimeOptions<
  TImplementation,
  TCredentials extends Readonly<Record<string, ApplicationProviderPrivateCredentialReference>>,
  TPostgres extends Readonly<
    Record<string,
      ApplicationProviderBinding<ApplicationTransactionalDatabaseProvider>
      | ApplicationQualifiedProviderToken<ApplicationTransactionalDatabaseProvider>>
  >,
  TConfiguration extends Readonly<Record<string, ApplicationConfigSourceBinding<string | URL | number | boolean | undefined>>>,
  TProviders extends Readonly<Record<string, ApplicationProviderPrivateProviderDependency>>,
  TParameters extends Readonly<Record<string, unknown>>,
> {
  readonly implementation: string;
  readonly credentials?: TCredentials;
  /** Qualified tokens resolve through the selected assembly profile; injected bindings remain compatible. */
  readonly postgres?: TPostgres;
  readonly configuration?: TConfiguration;
  readonly providers?: TProviders & CheckedPrivateProviderDependencies<TProviders>;
  /** Non-secret provider policy; must equal the enclosing implementation configuration. */
  readonly parameters?: TParameters;
  readonly validate: (candidate: unknown) => candidate is TImplementation;
  readonly construct: (
    runtime: ApplicationProviderPrivateRuntime<TCredentials, TPostgres, TConfiguration, TProviders, TParameters>,
  ) => TImplementation | Promise<TImplementation>;
}

/**
 * Declares one callable leaf of a selected private provider for a managed
 * HTTP/native or workflow callback. The property path is resolved only after
 * the selected constructor has received its Secret/configuration/PostgreSQL
 * projections; the authoring placeholder never resolves a private value.
 *
 * Callback discovery uses the returned function's attached provider metadata
 * and generated workloads replace it with the selected implementation
 * operation (or activate it inside the invocation provider-binding scope when
 * invoked through a maintained module closure). Calling the unreplaced
 * function outside a bound workload scope throws
 * `ARCHIMANCY_PRIVATE_PROVIDER_OPERATION_UNBOUND`.
 */
export function privateProviderOperation<
  TImplementation,
  TArguments extends readonly unknown[] = readonly unknown[],
  TResult = unknown,
>(
  provider: ApplicationQualifiedProviderBinding<TImplementation>,
  path: string,
): (...args: TArguments) => TResult {
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/u.test(path)) {
    throw new Error(
      `Provider-private operation path ${JSON.stringify(path)} must be a static JavaScript property path.`,
    );
  }
  const missingPrivateRuntime = provider.profile.branches.find((branch) =>
    branch.privateRuntime === undefined);
  if (missingPrivateRuntime) {
    throw new Error(
      `Provider-private operation ${provider.qualification.key}.${path} requires a selected private runtime for profile ${missingPrivateRuntime.variant}.`,
    );
  }
  // Never construct or read a private client at authoring time. A managed
  // workload replaces this placeholder with its selected operation; a call
  // that reaches the placeholder was never bound, so it refuses by name.
  const nodeId = applicationProviderGraphNodeId(
    provider.token.base.name,
    provider.qualification,
  );
  const label = `${provider.qualification.key}.${path}`;
  const operation = ((...args: TArguments) => {
    const activeBound = resolveActiveApplicationProviderOperation(nodeId, path);
    if (activeBound) {
      return Reflect.apply(activeBound, undefined, args);
    }
    throw Object.assign(new Error(`Provider-private operation ${label} is not bound in this workload. Only a managed workload that selected its provider runtime can call it; the compiler binds it where a route, workflow or feed source adapter reaches it.`), { code: 'ARCHIMANCY_PRIVATE_PROVIDER_OPERATION_UNBOUND' });
  }) as unknown as (...args: TArguments) => TResult;
  bindApplicationProviderDependencies(operation, [provider]);
  bindApplicationProviderOperation(operation, { member: path });
  return operation;
}

/**
 * Declares a provider implementation constructed only in its selected managed
 * workload. Secret values and SQL clients never enter graph data, application
 * inputs, callback metadata, or the public provider handle.
 */
export function defineApplicationProviderRuntime<
  TImplementation,
  const TCredentials extends Readonly<
    Record<string, ApplicationProviderPrivateCredentialReference>
  > = Record<string, never>,
  const TPostgres extends Readonly<
    Record<string,
      ApplicationProviderBinding<ApplicationTransactionalDatabaseProvider>
      | ApplicationQualifiedProviderToken<ApplicationTransactionalDatabaseProvider>>
  > = Record<string, never>,
  const TConfiguration extends Readonly<Record<string, ApplicationConfigSourceBinding<string | URL | number | boolean | undefined>>> = Record<string, never>,
  const TProviders extends Readonly<Record<string, ApplicationProviderPrivateProviderDependency>> = Record<string, never>,
  const TParameters extends Readonly<Record<string, unknown>> = Record<string, never>,
>(
  token: ApplicationProviderToken<TImplementation>,
  options: DefineApplicationProviderRuntimeOptions<TImplementation, TCredentials, TPostgres, TConfiguration, TProviders, TParameters>,
): TImplementation {
  const qualified = isApplicationQualifiedProviderToken(token);
  if (token.contract?.apiVersion !== 'archimancy.provider/v1alpha1'
    || token.contract.interface !== token.name) {
    throw new Error('defineApplicationProviderRuntime(...) requires a versioned capability token.');
  }
  const providerKey = qualified ? token.qualification.key : token.name;
  if (!/^[a-z][a-z0-9]*(?:[-/][a-z0-9]+)*$/u.test(options.implementation)) {
    throw new Error(
      'defineApplicationProviderRuntime(...) implementation must be a stable lowercase adapter identity.',
    );
  }
  const providerGuard = qualified ? token.base.accepts : token.accepts;
  if (!providerGuard) {
    throw new Error(
      `Provider ${providerKey} requires an accepts guard for fail-closed runtime construction.`,
    );
  }
  if (options.validate !== providerGuard) {
    throw new Error(
      `Provider ${providerKey} private runtime validator must be the exact accepts guard used by defineApplicationProvider(...).`,
    );
  }
  const credentials = Object.entries(options.credentials ?? {}).map(
    ([alias, reference]) => {
      assertAlias(alias, 'credential');
      if (
        reference.secret.apiVersion !== 'v1'
        || reference.secret.kind !== 'Secret'
        || !required(reference.secret.name)
        || !required(reference.key)
      ) {
        throw new Error(
          `Provider ${providerKey} credential ${alias} must reference one exact v1 Secret key.`,
        );
      }
      const source = reference.source;
      if (source !== undefined && (!isApplicationConfigurationBinding(source) || source.kind !== 'secret'
        || source.source !== 'environment' || source.required !== true || !required(source.reference))) {
        throw new Error(
          `Provider ${providerKey} credential ${alias} source must be one required secret.env(...) binding.`,
        );
      }
      return Object.freeze({
        alias,
        secret: Object.freeze({ ...reference.secret }),
        key: reference.key,
        ...(source ? { source: Object.freeze({ kind: 'hostEnvironment' as const, name: source.reference }) } : {}),
      });
    },
  );
  const postgres = Object.entries(options.postgres ?? {}).map(([alias, binding]) => {
    assertAlias(alias, 'PostgreSQL');
    const databaseToken = isApplicationQualifiedProviderToken(binding) ? binding : binding?.token;
    if (
      !isApplicationQualifiedProviderToken(databaseToken)
      || applicationProviderTokenName(databaseToken) !== 'TransactionalDatabase'
    ) {
      throw new Error(
        `Provider ${providerKey} PostgreSQL dependency ${alias} must be a qualified TransactionalDatabase token or injected binding.`,
      );
    }
    return Object.freeze({
      alias,
      databaseProviderNodeId: applicationProviderGraphNodeId(
        'TransactionalDatabase',
        applicationProviderQualificationFor(databaseToken),
      ),
    });
  });
  const configuration = Object.entries(options.configuration ?? {}).map(([alias, binding]) => {
    assertAlias(alias, 'configuration');
    if (!isApplicationConfigurationBinding(binding) || binding.kind !== 'config'
      || binding.source !== 'environment'
      || !required(binding.reference)) {
      throw new Error(
        `Provider ${providerKey} configuration ${alias} must reference one typed environment config binding.`,
      );
    }
    const defaultValue = privateRuntimeConfigurationDefault(binding);
    // Configuration is printed and never redacted: a secret, by name or by default value, is refused here.
    assertApplicationConfigurationSetting(`Provider ${providerKey} configuration ${alias}`, binding.reference,
      defaultValue === undefined ? undefined : String(defaultValue), binding.valueType);
    return Object.freeze({
      alias,
      reference: binding.reference,
      valueType: binding.valueType,
      required: binding.required,
      ...(defaultValue !== undefined
        ? { default: defaultValue }
        : {}),
      ...(binding.kubernetes ? { kubernetes: binding.kubernetes } : {}),
    });
  });
  if (options.parameters !== undefined && (typeof options.parameters !== 'object' || Array.isArray(options.parameters))) {
    throw new TypeError(`Provider ${providerKey} private parameters must be a JSON object.`);
  }
  if (options.parameters !== undefined) assertPrivateParametersShape(options.parameters, new WeakSet<object>());
  const parameters = options.parameters === undefined
    ? undefined
    : freezePrivateParameters(canonicalJsonV1Value(options.parameters) as JsonObject);
  const providerDependencies: ApplicationCapabilityImplementationDependency[] = [];
  const providers = Object.entries(options.providers ?? {}).map(([slot, selection]) => {
    assertAlias(slot, 'provider');
    if (['__proto__', 'prototype', 'constructor'].includes(slot)) {
      throw new Error(`Provider ${providerKey} dependency slot ${slot} is reserved.`);
    }
    const input = selection.input;
    const requirement = isApplicationQualifiedProviderToken(input)
      ? input
      : input && typeof input === 'object'
        ? applicationCapabilityImplementationMetadata(input)?.token
        : undefined;
    if (!isApplicationQualifiedProviderToken<object>(requirement)) {
      throw new Error(
        `Provider ${providerKey} dependency ${slot} must use a qualified capability token or inspectable qualified implementation.`,
      );
    }
    const operations = [...selection.operations];
    if (new Set(operations).size !== operations.length
      || operations.some((operation) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(operation)
        || ['__proto__', 'prototype', 'constructor'].includes(operation))) {
      throw new Error(
        `Provider ${providerKey} dependency ${slot} requires unique static operation names.`,
      );
    }
    // typecast: the qualified token or inspected implementation was validated
    // before preserving its identity in the canonical declaration registry.
    providerDependencies.push(Object.freeze({
      slot,
      requirement,
      operations: Object.freeze(operations),
      input: input as ApplicationCapabilityImplementation<object> | ApplicationQualifiedProviderToken<object>,
      ...(selection.requiredGuarantees
        ? { requiredGuarantees: Object.freeze([...selection.requiredGuarantees]) }
        : {}),
    }));
    return Object.freeze({ slot, operations: Object.freeze(operations) });
  });
  const construct = serializeApplicationCallback({
    registrar: 'defineApplicationProviderRuntime',
    argumentIndex: 1,
    property: 'construct',
    label: `Provider ${providerKey} private runtime constructor`,
    callback: options.construct as (...args: never[]) => unknown,
  });
  const validate = serializeApplicationCallback({
    registrar: 'defineApplicationProviderRuntime',
    argumentIndex: 1,
    property: 'validate',
    label: `Provider ${providerKey} runtime validator`,
    callback: options.validate as (...args: never[]) => unknown,
  });
  if (construct.unresolved?.length || validate.unresolved?.length) {
    throw new Error(
      `Provider ${providerKey} private runtime callbacks must close over resolvable module dependencies.`,
    );
  }
  const contract: ApplicationProviderPrivateRuntimeContract = Object.freeze({
    apiVersion: 'archimancy.providerRuntime/v1alpha1',
    implementation: options.implementation,
    construct: Object.freeze(construct),
    validate: Object.freeze(validate),
    credentials: Object.freeze(credentials),
    configuration: Object.freeze(configuration),
    ...(parameters ? { parameters } : {}),
    postgres: Object.freeze(postgres),
    providers: Object.freeze(providers),
    isolation: Object.freeze({
      secretDelivery: 'readOnlyVolume',
      construction: 'selectedWorkloadOnly',
      publicContractExposure: 'none',
    }),
  });
  return applicationProviderPrivateRuntimeImplementation(token, contract, providerDependencies);
}

function freezePrivateParameters<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezePrivateParameters(child);
    Object.freeze(value);
  }
  return value;
}

function assertPrivateParametersShape(value: unknown, ancestors: WeakSet<object>): void {
  if (!value || typeof value !== 'object') return;
  if (isApplicationConfigurationBinding(value)) {
    throw new TypeError('Private parameter bindings must use typed configuration or credential dependencies.');
  }
  if (ancestors.has(value)) throw new TypeError('Private parameters cannot contain cycles.');
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
    throw new TypeError('Private parameters require plain JSON records.');
  }
  if (Reflect.ownKeys(value).some((key) => typeof key !== 'string')) {
    throw new TypeError('Private parameters cannot contain symbol properties.');
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value) && (Object.keys(value).length !== value.length
      || Object.keys(value).some((key) => !/^(0|[1-9][0-9]*)$/u.test(key) || Number(key) >= value.length))) {
      throw new TypeError('Private parameter arrays must be dense.');
    }
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) {
        throw new TypeError(`Private parameter key ${key} is reserved.`);
      }
      if (!('value' in descriptor) || (!descriptor.enumerable && !(Array.isArray(value) && key === 'length'))) {
        throw new TypeError('Private parameters cannot contain accessors or hidden fields.');
      }
      assertPrivateParametersShape(descriptor.value, ancestors);
    }
  } finally {
    ancestors.delete(value);
  }
}

/** Serializes a URL default as portable text; runtime revalidates it as a URL. */
function privateRuntimeConfigurationDefault(
  binding: ApplicationConfigSourceBinding<string | URL | number | boolean | undefined>,
): string | number | boolean | undefined {
  if (binding.default === undefined) return undefined;
  if (binding.valueType === 'url') {
    const value = binding.default instanceof URL
      ? binding.default.toString()
      : String(binding.default);
    try {
      return new URL(value).toString();
    } catch {
      throw new Error(
        `Provider-private configuration ${binding.reference} URL default must be an absolute URL.`,
      );
    }
  }
  if (
    typeof binding.default !== 'string'
    && typeof binding.default !== 'number'
    && typeof binding.default !== 'boolean'
  ) {
    throw new Error(
      `Provider-private configuration ${binding.reference} default must be a portable scalar.`,
    );
  }
  return binding.default;
}

function assertAlias(alias: string, kind: string): void {
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(alias)) {
    throw new Error(
      `Provider-private ${kind} alias ${JSON.stringify(alias)} must be a stable JavaScript identifier.`,
    );
  }
}

function required(value: string): boolean {
  return value.trim().length > 0;
}
