import {
  type ApplicationCapabilityImplementation,
  defineApplicationCapabilityImplementation,
  defineApplicationProvider,
} from '@archimancy/archimancy';
import type {
  ApplicationResearchEvidenceProvider,
} from './contracts.js';
import { disabledResearchEvidence as rawDisabledResearchEvidence } from './disabled.js';
import {
  createDeterministicResearchEvidenceProvider,
  type DeterministicResearchEvidenceOptions,
} from './memory.js';
import {
  createPostgresResearchEvidenceProvider,
  type PostgresResearchEvidenceOptions,
} from './postgres.js';
import {
  bindResearchEvidenceRuntime,
  researchEvidenceRuntime,
} from './runtime-contract.js';

export * from './contracts.js';
export * from './research-agent.js';
export type { DeterministicResearchEvidenceOptions } from './memory.js';
export type { PostgresResearchEvidenceOptions } from './postgres.js';
export { createDeterministicResearchEvidenceProvider } from './memory.js';
export { createPostgresResearchEvidenceProvider } from './postgres.js';

export const ResearchEvidence = defineApplicationProvider<ApplicationResearchEvidenceProvider>({
  interface: 'ResearchEvidence',
  version: 'v1alpha1',
  description: 'Append-only research source evidence and artifact citation linkage.',
  requirements: [
    'logical retrieval and content digest commits are idempotent and immutable',
    'evidence visibility is scoped by admitted principal authority',
    'artifact claims reference committed evidence from the same run and scope',
  ],
  guarantees: [
    'mutable source pages create new content-addressed evidence versions',
    'transport loss never fabricates an empty successful evidence record',
    'artifact linkage is append-safe and inspectable independently from synthesis',
  ],
  runtime: {
    operations: {
      commit: {
        module: '@archimancy/research/runtime',
        export: 'commitResearchEvidence',
        access: { kind: 'provider', operations: ['model.write'] },
      },
      list: {
        module: '@archimancy/research/runtime',
        export: 'listResearchEvidence',
        access: { kind: 'provider', operations: ['model.read'] },
      },
      linkArtifact: {
        module: '@archimancy/research/runtime',
        export: 'linkResearchArtifactEvidence',
        access: { kind: 'provider', operations: ['model.read', 'model.write'] },
      },
    },
    bind(implementation) {
      const runtime = researchEvidenceRuntime(implementation);
      if (!runtime) throw new Error(`ResearchEvidence provider ${implementation.kind} has no portable managed-worker runtime binding.`);
      return runtime;
    },
  },
  accepts(value): value is ApplicationResearchEvidenceProvider {
    return Boolean(
      value
      && typeof value === 'object'
      && typeof Reflect.get(value, 'provider') === 'string'
      && typeof Reflect.get(value, 'storeIdentity') === 'string'
      && (Reflect.get(value, 'mode') === 'deterministic' || Reflect.get(value, 'mode') === 'durable')
      && typeof Reflect.get(value, 'commit') === 'function'
      && typeof Reflect.get(value, 'list') === 'function'
      && typeof Reflect.get(value, 'linkArtifact') === 'function',
    );
  },
});

export const LocalResearchEvidence = Object.freeze({
  deterministic(
    options: DeterministicResearchEvidenceOptions = {},
  ): ApplicationCapabilityImplementation<ReturnType<typeof createDeterministicResearchEvidenceProvider>> {
    const provider = createDeterministicResearchEvidenceProvider(options);
    const bound = Object.freeze(bindResearchEvidenceRuntime({ ...provider }, {
      env: { ARCHIMANCY_RESEARCH_EVIDENCE_KIND: 'memory' },
    }));
    return defineApplicationCapabilityImplementation(ResearchEvidence, {
      provider: { package: '@archimancy/research', export: 'LocalResearchEvidence.deterministic', version: '0.1.0' },
      configuration: {
        provider: bound.provider,
        kind: bound.kind,
        mode: bound.mode,
        storeIdentity: bound.storeIdentity,
      },
      runtimeAdapter: '@archimancy/research/runtime',
      readiness: 'archimancy.research-evidence.memory.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.research-evidence.memory.migration/v1alpha1',
      evidence: ['LocalResearchEvidence.deterministic.conformance'],
      maturity: 'stable',
      value: bound,
    });
  },
});

export const PostgresResearchEvidence = Object.freeze({
  create(
    options: Omit<PostgresResearchEvidenceOptions, 'sql'> = {},
  ): ApplicationCapabilityImplementation<ReturnType<typeof createPostgresResearchEvidenceProvider>> {
    const provider = createPostgresResearchEvidenceProvider(options);
    const bound = Object.freeze(bindResearchEvidenceRuntime({ ...provider }, {
      env: {
        ARCHIMANCY_RESEARCH_EVIDENCE_KIND: 'postgres',
        ARCHIMANCY_RESEARCH_EVIDENCE_CONNECTION_ENV: provider.connectionEnvName,
        ARCHIMANCY_RESEARCH_EVIDENCE_SCHEMA: provider.schema,
      },
      ...(options.connectionSecret
        ? {
            secretEnv: {
              [provider.connectionEnvName]: {
                secret: {
                  apiVersion: 'v1',
                  kind: 'Secret',
                  name: options.connectionSecret.name,
                  ...(options.connectionSecret.namespace
                    ? { namespace: options.connectionSecret.namespace }
                    : {}),
                },
                key: options.connectionSecret.key ?? 'uri',
              },
            },
          }
        : {}),
    }));
    return defineApplicationCapabilityImplementation(ResearchEvidence, {
      provider: { package: '@archimancy/research', export: 'PostgresResearchEvidence.create', version: '0.1.0' },
      configuration: {
        provider: bound.provider,
        kind: bound.kind,
        mode: bound.mode,
        storeIdentity: bound.storeIdentity,
        connectionEnvName: bound.connectionEnvName,
        schema: bound.schema,
        ...(options.connectionSecret
          ? {
              connectionSecret: {
                name: options.connectionSecret.name,
                ...(options.connectionSecret.namespace ? { namespace: options.connectionSecret.namespace } : {}),
                key: options.connectionSecret.key ?? 'uri',
              },
            }
          : {}),
      },
      runtimeAdapter: '@archimancy/research/runtime',
      readiness: 'archimancy.research-evidence.postgres.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.research-evidence.postgres.migration/v1alpha1',
      evidence: ['PostgresResearchEvidence.create.conformance'],
      maturity: 'beta',
      value: bound,
    });
  },
});

export const disabledResearchEvidence: ApplicationCapabilityImplementation<ApplicationResearchEvidenceProvider> =
  defineApplicationCapabilityImplementation(ResearchEvidence, {
    provider: { package: '@archimancy/research', export: 'disabledResearchEvidence', version: '0.1.0' },
    configuration: {
      provider: rawDisabledResearchEvidence.provider,
      kind: rawDisabledResearchEvidence.kind,
      mode: rawDisabledResearchEvidence.mode,
      storeIdentity: rawDisabledResearchEvidence.storeIdentity,
    },
    runtimeAdapter: '@archimancy/research/runtime',
    readiness: 'archimancy.research-evidence.disabled.readiness/v1alpha1',
    lifecycle: 'application',
    migration: 'archimancy.research-evidence.disabled.migration/v1alpha1',
    evidence: ['disabledResearchEvidence.conformance'],
    maturity: 'stable',
    value: rawDisabledResearchEvidence,
  });
