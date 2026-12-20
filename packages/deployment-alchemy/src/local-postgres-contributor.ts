import { canonicalJsonV1String, isApplicationConfigurationBinding, type JsonObject, type JsonValue } from '@archimancy/core';
import type { ApplicationImplementationPhysicalContributor } from '@archimancy/deployment-compiler/implementation-contributions';
import { type ApplicationLocalPostgresResourceInput, applicationLocalPostgresResourcePlan } from './local-postgres.js';

/** @internal Captured by the authorized execution boundary, never inferred from ambient state. */
export interface ApplicationLocalPostgresContributionBinding {
  readonly implementationId: string;
  readonly configurationDigest: string;
  readonly resources: ApplicationLocalPostgresResourceInput;
  /** Provenance of private credential artifacts; no credential values. */
  readonly administratorCredential: { readonly source: 'generated' } | { readonly source: 'environment'; readonly reference: string };
  readonly runtimeCredential: { readonly source: 'generated' } | { readonly source: 'environment'; readonly reference: string };
  readonly configuration: readonly { readonly reference: string; readonly value: string | number }[];
}

/**
 * @internal Reviewed registration for the existing resolved-DAG contribution pass.
 * This validates the declared configuration against explicit execution bindings;
 * it neither resolves sources nor acquires authority, ports, credentials or resources.
 */
export function applicationLocalPostgresContributor(
  bindings: readonly ApplicationLocalPostgresContributionBinding[],
): ApplicationImplementationPhysicalContributor {
  const captured = new Map<string, ApplicationLocalPostgresContributionBinding>();
  for (const binding of bindings) {
    if (captured.has(binding.implementationId) || binding.resources.implementationId !== binding.implementationId) {
      throw new Error('LOCAL_POSTGRES_BINDING_IDENTITY_INVALID');
    }
    captured.set(binding.implementationId, structuredClone(binding));
  }
  return {
    id: '@archimancy/deployment-alchemy/providers/local-postgres',
    providers: [{ package: '@archimancy/archimancy', export: 'Database.postgres.local', version: '0.1.0' }],
    contribute(implementation, dependencies) {
      const binding = captured.get(implementation.id);
      if (!binding || binding.configurationDigest !== implementation.identity.configurationDigest || dependencies.length) {
        throw new Error('LOCAL_POSTGRES_BINDING_MISMATCH');
      }
      const configuration = implementation.configuration;
      if (!isConfigurationObject(configuration)
        || configuration.kind !== 'local-postgres' || configuration.retention !== 'retain'
        || implementation.lifecycle !== 'retained') {
        throw new Error('LOCAL_POSTGRES_CONFIGURATION_INVALID');
      }
      if (Object.keys(configuration).some(key => ![
        'kind', 'retention', 'context', 'image', 'physical', 'maxConnections', 'administratorCredential', 'runtimeCredential', 'access',
      ].includes(key))) throw new Error('LOCAL_POSTGRES_CONFIGURATION_FIELD_UNSUPPORTED');
      if (configuration.access !== undefined) assertRequiredAccessIdentity(configuration.access);
      if (configuration.physical !== undefined) {
        const physical = configuration.physical;
        if (!isConfigurationObject(physical)
          || Object.keys(physical).length !== 3
          || physical.port !== binding.resources.port
          || physical.containerName !== binding.resources.containerName
          || physical.volumeName !== binding.resources.volumeName) {
          throw new Error('LOCAL_POSTGRES_PHYSICAL_BINDING_MISMATCH');
        }
      }
      const resolved = new Map<string, string | number>();
      for (const entry of binding.configuration) {
        if (resolved.has(entry.reference)) throw new Error('LOCAL_POSTGRES_CONFIGURATION_SOURCE_DUPLICATE');
        resolved.set(entry.reference, entry.value);
      }
      const consumed = new Set<string>();
      // typecast: literal fields select the validated native resource configuration keys.
      for (const field of ['context', 'image', 'maxConnections'] as const) {
        const declared = configuration[field];
        if (declared === undefined) continue;
        let expected: unknown = declared;
        if (isApplicationConfigurationBinding(declared)) {
          if (declared.kind !== 'config' || declared.source !== 'environment'
            || declared.valueType !== (field === 'maxConnections' ? 'integer' : 'string')) {
            throw new Error('LOCAL_POSTGRES_CONFIGURATION_SOURCE_INVALID');
          }
          expected = resolved.get(declared.reference) ?? declared.default;
          if (resolved.has(declared.reference)) consumed.add(declared.reference);
        }
        if (expected === undefined || expected !== binding.resources[field]) {
          throw new Error('LOCAL_POSTGRES_CONFIGURATION_VALUE_MISMATCH');
        }
      }
      if (consumed.size !== resolved.size) throw new Error('LOCAL_POSTGRES_CONFIGURATION_SOURCE_UNUSED');
      // typecast: literal credential roles bind each reference to its matching artifact provenance.
      for (const field of ['administratorCredential', 'runtimeCredential'] as const) {
        const declared = configuration[field];
        const source = binding[field];
        if (declared === undefined ? source.source !== 'generated'
          : !isApplicationConfigurationBinding(declared) || declared.kind !== 'secret'
            || source.source !== 'environment' || source.reference !== declared.reference) {
          throw new Error('LOCAL_POSTGRES_CREDENTIAL_PROVENANCE_MISMATCH');
        }
      }
      if (!binding.resources.runtimeBootstrap) throw new Error('LOCAL_POSTGRES_RUNTIME_BOOTSTRAP_REQUIRED');
      // Validate the exact native plan with the maintained provider's physical checks.
      const plan = applicationLocalPostgresResourcePlan(binding.resources);
      // Pure JSON check also rejects non-finite resolved configuration values.
      canonicalJsonV1String(plan);
      return { ...plan, compositionFragments: [] };
    },
  };
}

function isConfigurationObject(value: JsonValue): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A digest-bound policy identity, never a trusted value, schema or SQL grant. */
function assertRequiredAccessIdentity(value: JsonValue): void {
  const fail = (): never => { throw new Error('LOCAL_POSTGRES_ACCESS_IDENTITY_INVALID'); };
  if (!isConfigurationObject(value)) throw new Error('LOCAL_POSTGRES_ACCESS_IDENTITY_INVALID');
  if (Object.keys(value).length !== 5
    || !['kind', 'default', 'column', 'setting', 'context'].every(key => Object.hasOwn(value, key))
    || value.kind !== 'postgresRls' || value.default !== 'required'
    || typeof value.column !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(value.column)
    || typeof value.setting !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_.-]*$/u.test(value.setting)) fail();
  const context = value.context;
  if (!context || !isConfigurationObject(context) || Object.keys(context).length !== 3
    || !['name', 'source', 'trust'].every(key => Object.hasOwn(context, key))
    || context.trust !== 'server-admitted'
    || (context.source !== 'identity-provider' && context.source !== 'application-provider')
    || typeof context.name !== 'string' || !/^[A-Za-z][A-Za-z0-9._-]*$/u.test(context.name)) fail();
}
