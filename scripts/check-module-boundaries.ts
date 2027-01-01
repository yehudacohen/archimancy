import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import ts from 'typescript';

// A group must be admitted explicitly. Prefix type-only names with "type ".
type NamedImportClause = string | readonly string[];

interface BoundaryRule {
  readonly roots: readonly string[];
  readonly forbidden: readonly RegExp[];
  readonly rationale: string;
  readonly allowedByFile?: Readonly<Record<string, readonly string[]>>;
  readonly namedImportsByFile?: Readonly<Record<string, Readonly<Record<string, readonly NamedImportClause[]>>>>;
  readonly forbiddenByFile?: Readonly<Record<string, readonly RegExp[]>>;
}

const rules: readonly BoundaryRule[] = [
  {
    roots: ['packages/core/src'],
    forbidden: [/^node:/, /^@archimancy\/(?:archimancy|compiler|runtime|sdk|typekro-adapter)$/, /^typekro(?:\/|$)/],
    rationale: 'Core contracts must remain portable and independent from authoring, compiler, runtime, and infrastructure packages.',
  },
  {
    roots: ['packages/ai/src'],
    forbidden: [/^node:/, /^@archimancy\/(?!core(?:\/|$))/, /^@kubernetes\//, /^typekro(?:\/|$)/, /^alchemy(?:\/|$)/],
    rationale: 'Provider-neutral AI contracts and durable attempt semantics may depend only on portable core authority, never infrastructure or framework adapters.',
  },
  {
    roots: ['packages/ai-tanstack/src'],
    forbidden: [/^node:/, /^@archimancy\/(?!ai(?:\/|$)|client(?:\/|$)|core(?:\/|$)|sdk\/schema-runtime$)/, /^@kubernetes\//, /^typekro(?:\/|$)/, /^alchemy(?:\/|$)/],
    rationale: 'The TanStack AI adapter may bridge portable AI, operation, authority, and focused schema-validation contracts to released upstream TanStack APIs, but may not own infrastructure or application runtime semantics.',
  },
  {
    roots: ['packages/identity/src'],
    forbidden: [/^@archimancy\/(?!core(?:\/|$)|runtime\/node-integrity$)/, /^@kubernetes\//, /^typekro(?:\/|$)/, /^alchemy(?:\/|$)/],
    rationale: 'Provider-neutral identity and OAuth flow authority may depend on portable core principals and the focused Node integrity algebra, but never provider SDKs, Kubernetes, TypeKro, or deployment effects.',
  },
  {
    roots: ['packages/runtime-ai/src'],
    forbidden: [/^@archimancy\/(?!ai(?:\/|$)|ai-tanstack(?:\/|$)|client(?:\/|$)|core(?:\/|$)|operations(?:\/|$))/, /^@kubernetes\//, /^typekro(?:\/|$)/, /^alchemy(?:\/|$)/],
    allowedByFile: {
      'packages/runtime-ai/src/postgres-attempt-store.ts': ['@archimancy/runtime/postgres-schema'],
    },
    namedImportsByFile: {
      'packages/runtime-ai/src/physical-call-reservation.ts': {
        '@archimancy/runtime/postgres-schema': [['postgresFrameworkTablesPresent', 'withPostgresSharedSchema']],
      },
      // No broad allowedByFile fallback: removing this exact named exception
      // must close the path, rather than permit the whole runtime module.
      'packages/runtime-ai/src/agent-gateway.ts': {
        '@archimancy/runtime/http-body': ['readBoundedHttpRequestText'],
      },
    },
    rationale: 'The AI execution runtime may join AI, TanStack, operation, and authority contracts but must remain independent of infrastructure and deployment implementations.',
  },
  {
    roots: ['packages/ml/src'],
    forbidden: [
      /^@kubernetes\//,
      /^typekro(?:\/|$)/,
      /^alchemy(?:\/|$)/,
    ],
    rationale: 'The ML module may use application-authoring contracts and the focused provider-extension entrypoint, but never infrastructure implementation packages.',
  },
  {
    roots: ['packages/deployment-contract/src'],
    namedImportsByFile: {
      'packages/deployment-contract/src/value-digest.node.ts': {
        'node:util': ['types'],
      },
    },
    // Only the Node condition of this focused, pure digest adapter may use
    // native SHA. Root/default contracts and deployment lowering stay portable.
    allowedByFile: { 'packages/deployment-contract/src/value-digest.node.ts': ['node:crypto'] },
    forbidden: [/^node:/, /^@archimancy\/(?!core(?:\/|$))/, /^@kubernetes\//, /^alchemy(?:\/|$)/, /^typekro(?:\/|$)/],
    rationale: 'Deployment contracts may consume portable core identities, guarantees, and Canonical JSON, but no runtime, provider, Kubernetes, TypeKro, or Alchemy dependency.',
  },
  {
    roots: ['packages/deployment-compiler/src'],
    namedImportsByFile: {
      'packages/deployment-compiler/src/aws-cdn-plan.ts': {
        '@archimancy/archimancy/cdn-runtime': ['type ApplicationCdnViewerAccessPolicy'],
      },
    },
    forbidden: [/^node:/, /^@archimancy\/(?!core(?:\/|$)|deployment-contract(?:\/|$))/, /^@kubernetes\//, /^alchemy(?:\/|$)/, /^typekro(?:\/|$)/],
    rationale: 'Deployment lowering must remain a pure ApplicationGraph-to-deployment-contract transform.',
  },
  {
    roots: ['packages/deployment-typekro/src'],
    forbidden: [/^node:/, /^@archimancy\/(?!deployment-contract(?:\/|$)|deployment-compiler\/runtime-access-parity$|celld-operator\/typekro$)/, /^@kubernetes\//, /^alchemy(?:\/|$)/],
    allowedByFile: {
      // The adapter borrows exactly the nominal operation-host safety
      // capability that authenticates discovery receipts. Kubernetes clients
      // and Alchemy effects remain isolated in the provider package.
      'packages/deployment-typekro/src/types.ts': [
        '@archimancy/deployment-provider-kubernetes',
      ],
      'packages/deployment-typekro/src/adapter.ts': [
        '@archimancy/deployment-provider-kubernetes',
      ],
      'packages/deployment-typekro/src/readiness.ts': [
        '@archimancy/core/kubernetes-schema',
      ],
      'packages/deployment-typekro/src/providers.ts': [
        '@archimancy/core/kubernetes-schema',
      ],
    },
    rationale: 'The TypeKro adapter may consume the portable deployment contract, the focused pure parity validator, provider-owned TypeKro compositions, and released TypeKro APIs; Alchemy runtime ownership belongs in the deployment backend.',
  },
  {
    roots: ['packages/deployment-alchemy/src'],
    forbidden: [/^@archimancy\/(?!deployment-contract(?:\/|$)|deployment-provider-harbor(?:\/|$)|deployment-provider-kubernetes(?:\/|$)|deployment-provider-oci(?:\/|$)|deployment-typekro(?:\/|$))/, /^@kubernetes\//],
    // The process seams read fixed nominal issuance and the Local member
    // selection. No compiler factory or caller-injected verifier is allowed.
    namedImportsByFile: {
      'packages/deployment-alchemy/src/local-member-update-deferral.ts': {
        '@archimancy/core': ['canonicalJsonV1String'],
      },
      'packages/deployment-alchemy/src/local-postgres-connection.ts': {
        '@archimancy/runtime/postgres-schema': ['isTransientPostgresConnectionError'],
      },
      'packages/deployment-alchemy/src/operation-catalog-activation.ts': {
        '@archimancy/core': [['type ApplicationOperationCatalog', 'type ApplicationStaticAuthorityManifest']],
        '@archimancy/operations': [[
          'type ApplicationAuthorityPostgresSql',
          'ApplicationCatalogError',
          'PostgresApplicationOperationCatalogRepository',
          'createApplicationOperationAuthorityRuntime',
        ]],
      },
      'packages/deployment-alchemy/src/postgres-retained-migration-executor.ts': {
        '@archimancy/operations/postgres-privileged-setup': ['postgresPrivilegedSetupVersionTable'],
      },
      // EKS and Local share the pure role and grant scripts from Operations.
      'packages/deployment-alchemy/src/eks-product-database-setup.ts': {
        '@archimancy/operations/postgres-privileged-setup': [[
          'applicationPostgresWorkloadGrantScript',
          'applicationPostgresWorkloadRolePsqlScript',
          'type PostgresWorkloadRoleAccess',
        ]],
      },
      'packages/deployment-alchemy/src/local-application-private-credentials.ts': {
        '@archimancy/core': ['canonicalJsonV1String'],
        '@archimancy/deployment-compiler/selected-local-alchemy-plan': ['applicationLocalRuntimePrivateCredentialProofs'],
      },
      ...Object.fromEntries([
        'packages/deployment-alchemy/src/application-process-resource.ts',
        'packages/deployment-alchemy/src/local-application-environment.ts',
        'packages/deployment-alchemy/src/local-postgres-fenced-execution.ts',
        'packages/deployment-alchemy/src/application-process-member-update.ts',
        'packages/deployment-alchemy/src/initial-process-custody.ts',
      ].map(file => [file, {
        '@archimancy/deployment-compiler/selected-local-alchemy-plan':
          file === 'packages/deployment-alchemy/src/local-postgres-fenced-execution.ts'
            ? ['isIssuedLocalRuntimeWorkloadContributions',
              ['isRetainedLocalRuntimeProcess', 'localRuntimeRelocatedLaunchIds', 'rebindLocalRuntimeWorkloadArtifacts'], 'localDevelopmentMemberProcess',
              'localDevelopmentMemberUpdateResource', 'localRuntimeMemberUpdates']
            : file === 'packages/deployment-alchemy/src/application-process-member-update.ts'
            ? ['isIssuedLocalRuntimeWorkloadContributions', 'localDevelopmentMemberProcess', 'localRuntimeMemberUpdates']
            : ['isIssuedLocalRuntimeWorkloadContributions'],
        ...(file === 'packages/deployment-alchemy/src/local-postgres-fenced-execution.ts' ? {
          // The selected Local apply rebinds the exact launches of retained workers
          // and of unchanged processes whose artifacts only changed generation.
          '@archimancy/compiler/local-runtime-launch-identity': [['bindLocalRuntimeLaunchIdentities', 'localRuntimeLaunchRestartIdentity']],
          // Per-workload PostgreSQL roles: only the role names, as in the Local environment.
          '@archimancy/operations/postgres-privileged-setup': ['applicationPostgresRoleNames'],
        } : {}),
      }])),
    },
    forbiddenByFile: Object.fromEntries([
      'packages/deployment-alchemy/src/application-process-resource.ts',
      'packages/deployment-alchemy/src/local-application-environment.ts',
      'packages/deployment-alchemy/src/local-postgres-fenced-execution.ts',
    ].map(file => [file, [/^@kubernetes\//, /^@distilled\.cloud\/aws(?:\/|$)/, /^typekro(?:\/|$)/]])),
    // Profiles RFP invariants21–23: only this selected Stream executor consumes
    // and revalidates the compiler's process-private current-discovery receipt.
    // Portable contribution/identity imports do not grant application authority.
    allowedByFile: {
      'packages/deployment-alchemy/src/application-process-restart-owner.ts': ['@archimancy/runtime/member-slot'],
      'packages/deployment-alchemy/src/application-process-resource.ts': ['@archimancy/runtime/member-slot'],
      'packages/deployment-alchemy/src/application-process-qualification-pipe.ts': ['@archimancy/runtime/member-slot'],
      'packages/deployment-alchemy/src/application-process-member-update.ts': ['@archimancy/runtime/member-slot'],
      'packages/deployment-alchemy/src/local-member-update.ts': ['@archimancy/runtime/member-slot'],
      'packages/deployment-alchemy/src/application-process-member-update-host.ts': ['@archimancy/runtime/member-slot'],
      'packages/deployment-alchemy/src/jetstream-stream.ts': [
        '@archimancy/compiler',
        '@archimancy/core',
        '@archimancy/deployment-compiler',
        '@archimancy/deployment-compiler/implementation-contributions',
      ],
      'packages/deployment-alchemy/src/jetstream-stream-contributor.ts': [
        '@archimancy/deployment-compiler/implementation-contributions',
      ],
      // The retained-migration executor consumes only the compiler's focused
      // byte-verification receipt plus the existing selected graph/plan
      // authority. It does not load the compiler umbrella or own a provider.
      // Same-open-scope comparison reuses source byte verification only; no SQL or compiler factory.
      'packages/deployment-alchemy/src/local-completed-migration-continuation.ts': [
        '@archimancy/compiler/postgres-retained-migration-source',
      ],
      'packages/deployment-alchemy/src/postgres-retained-migration-executor.ts': [
        '@archimancy/compiler/postgres-retained-migration-source',
      ],
      // Fresh local framework initialization reuses canonical framework SQL;
      // no application migration inputs or compiler umbrella are permitted.
      'packages/deployment-alchemy/src/local-application-framework-schema.ts': [
        '@archimancy/compiler/local-framework-schema',
        '@archimancy/runtime/postgres-schema',
      ],
      // These two source-owned local PostgreSQL seams consume the compiler's
      // issued implementation plan and portable core values. The permission
      // is deliberately not inherited by the rest of the Alchemy backend.
      // Same selected-contribution validation seam as native PostgreSQL;
      // only this fixed resource translator imports the focused pure lowering.
      'packages/deployment-alchemy/src/local-hatchet-resources.ts': [
        '@archimancy/core',
        '@archimancy/deployment-compiler/implementation-contributions',
      ],
      'packages/deployment-alchemy/src/local-postgres-contributor.ts': [
        '@archimancy/core',
        '@archimancy/deployment-compiler/implementation-contributions',
      ],
      // The fixed Ory resource translator reads the compiler's Ory allocation, endpoints and settings.
      'packages/deployment-alchemy/src/local-ory-resources.ts': ['@archimancy/core', '@archimancy/deployment-compiler'],
      // The versioned privileged setup script; no operation runtime or authority service.
      // Per-workload PostgreSQL roles: role names, grants and the owner role from the privileged setup.
      'packages/deployment-alchemy/src/local-application-environment.ts': ['@archimancy/operations/postgres-privileged-setup'],
      'packages/deployment-alchemy/src/local-postgres-workload-grants.ts': ['@archimancy/operations/postgres-privileged-setup'],
      'packages/deployment-alchemy/src/local-postgres-privileged-setup.ts': [
        '@archimancy/operations/postgres-privileged-setup',
      ],
      // The shared cluster's tenant database script: the same privileged setup SQL as Local.
      'packages/deployment-alchemy/src/aws-postgres-tenant-setup.ts': ['@archimancy/operations/postgres-privileged-setup'],
      // The platform apply path: the state location and final-backup step the compiler derives from the platform spec.
      'packages/deployment-alchemy/src/aws-platform-deployment.ts': ['@archimancy/deployment-compiler'],
      'packages/deployment-alchemy/src/local-postgres-fenced-execution.ts': [
        // Only the nominal lookup above; capture/bind and compiler factories remain forbidden.
        '@archimancy/compiler/local-runtime-launch-identity',
        '@archimancy/core',
        '@archimancy/deployment-compiler',
        '@archimancy/deployment-compiler/implementation-contributions',
      ],
    },
    rationale: 'The Alchemy backend may compose focused provider layers but may not own provider SDK clients directly.',
  },
  {
    roots: ['packages/deployment-provider-harbor/src'],
    forbidden: [/^@archimancy\//, /^@kubernetes\//],
    rationale: 'The Harbor Alchemy provider is an isolated external-effect adapter that may reuse released TypeKro Harbor/container clients but must not depend on Archimancy semantics or own a Kubernetes client.',
  },
  {
    roots: ['packages/deployment-provider-kubernetes/src'],
    forbidden: [/^@archimancy\//, /^typekro(?:\/|$)/],
    allowedByFile: {
      // This isolated adapter implements the portable discovery receipt and
      // transition contracts; no application compiler/runtime dependency is
      // admitted for any other provider source.
      'packages/deployment-provider-kubernetes/src/cluster-infrastructure-discovery.ts': [
        '@archimancy/deployment-contract',
      ],
    },
    rationale: 'The Kubernetes Alchemy provider is an isolated effect adapter and must not depend on application semantics or TypeKro composition internals.',
  },
  {
    roots: ['packages/deployment-provider-oci/src'],
    forbidden: [/^@archimancy\//, /^@kubernetes\//],
    rationale: 'The OCI Alchemy provider may reuse released TypeKro container machinery but must not depend on Archimancy semantics or Kubernetes clients.',
  },
  {
    roots: ['packages/cli/src/cli.ts', 'packages/cli/src/application-deployment-command.ts'],
    namedImportsByFile: {
      'packages/cli/src/application-deployment-command.ts': {
        '@archimancy/deployment-compiler': ['applicationEksProductTenantNamespace'],
      },
    },
    forbidden: [/^@archimancy\/(?!compiler(?:\/diagnostics)?$|core(?:\/|$)|deployment-contract(?:\/|$))/, /^typekro(?:\/|$)/, /^@kubernetes\//],
    rationale: 'The CLI may consume portable compiler diagnostics, core authority, and deployment contracts, but must not reach provider, TypeKro, or Kubernetes implementations directly.',
  },
  {
    roots: ['packages/runtime-s3/src'],
    forbidden: [/^@archimancy\/(?!archimancy$)/, /^@kubernetes\//, /^typekro(?:\/|$)/, /^alchemy(?:\/|$)/],
    rationale: 'The S3 runtime may implement the provider-neutral Archimancy object contract but must not depend on compiler, deployment, Kubernetes, TypeKro, or Alchemy packages.',
  },
  {
    roots: ['packages/runtime-hatchet/src'],
    forbidden: [/^@archimancy\/(?!archimancy(?:\/|$)|core(?:\/|$)|runtime-postgres\/schedule-(?:state|occurrence)$)/, /^@kubernetes\//, /^typekro(?:\/|$)/, /^alchemy(?:\/|$)/],
    rationale: 'The Hatchet runtime may implement Archimancy/core contracts and compose the focused PostgreSQL schedule authority, but must not depend on compiler, deployment, Kubernetes, TypeKro, or Alchemy packages.',
  },
  {
    roots: ['packages/runtime-nats/src'],
    forbidden: [/^@archimancy\/(?!archimancy(?:\/|$)|core(?:\/|$))/, /^@kubernetes\//, /^typekro(?:\/|$)/, /^alchemy(?:\/|$)/],
    rationale: 'The NATS runtime may implement provider-neutral Archimancy and core authority contracts but must not depend on compiler, deployment, Kubernetes, TypeKro, or Alchemy packages.',
  },
  {
    roots: ['packages/biomancy/src'],
    forbidden: [/^@archimancy\/(?!runtime\/member-slot$)/, /^@kubernetes\//, /^typekro(?:\/|$)/, /^alchemy(?:\/|$)/],
    rationale: 'The Biomancy adapter maps only the Archimancy member-slot seam onto the Biomancy core; compiler, deployment and Alchemy lifecycle stay outside it.',
  },
  {
    roots: ['packages/biomancy/src/member-slot.ts'],
    forbidden: [/^effect(?:\/|$)/, /^@effect\//, /^biomancy\/member-update$/],
    rationale: 'The worker entry is preloaded into Local workers and must stay free of Alchemy and Effect.',
  },
  {
    roots: ['packages/runtime-rivet/src'],
    namedImportsByFile: {
      'packages/runtime-rivet/src/actor-runtime.ts': {
        '@archimancy/archimancy/event-loop-health-probe': ['runApplicationEventLoopWork'],
      },
      'packages/runtime-rivet/src/schedule-instance-actor.ts': {
        '@archimancy/archimancy/schedule-provider-runtime': ['type ApplicationScheduleMisfirePolicy'],
      },
      'packages/runtime-rivet/src/workflow-runtime.ts': {
        '@archimancy/archimancy': ['type ApplicationRivetWorkflowEngineProvider'],
        '@archimancy/archimancy/workflow-runtime': [[
          'ApplicationDurableError',
          'type ApplicationWorkflowInvocationMetadata',
          'ApplicationWorkflowObservationError',
          'type ApplicationWorkflowProviderObservation',
          'type ApplicationWorkflowProviderRun',
          'type ApplicationWorkflowResultOptions',
          'type ApplicationWorkflowRuntime',
          'type ApplicationWorkflowScheduleResult',
          'type ApplicationWorkflowScheduleSpec',
          'type ApplicationWorkflowScheduleSummary',
        ]],
      },
      'packages/runtime-rivet/src/scheduler.ts': {
        '@archimancy/archimancy/event-loop-health-probe': ['runApplicationEventLoopWork'],
        '@archimancy/archimancy/schedule-execution-runtime': [['type ApplicationScheduleExecutableHandle', 'executeApplicationScheduleAdmission']],
        '@archimancy/archimancy/schedule-provider-runtime': [[
          'type ApplicationScheduleAdmission',
          'type ApplicationScheduleAdmissionRunner',
          'type ApplicationScheduleConvergenceResult',
          'type ApplicationScheduleDefinitionContract',
          'type ApplicationScheduleHandle',
          'type ApplicationScheduleHandler',
          'type ApplicationScheduleInstance',
          'type ApplicationScheduleManagementReceipt',
          'type ApplicationScheduleOccurrenceReceipt',
          'type ApplicationScheduleRuntime',
          'type ApplicationScheduleStateAuthority',
          'applicationScheduleImmediateInvocationAdmission',
          'applicationScheduleOccurrenceId',
          'applicationScheduleProjectedDesiredState',
        ]],
        '@archimancy/archimancy/schedule-state-runtime': ['applicationScheduleDesiredStateDigest'],
        '@archimancy/core': ['type ApplicationAdmissionInvocationContextV1'],
      },
      'packages/runtime-rivet/src/event-log.ts': {
        '@archimancy/archimancy/event-log-refusal': [['ApplicationEventLogRefusalError', 'isApplicationEventLogRefusal', 'transientEventLogProviderErrorKeys']],
      },
      'packages/runtime-rivet/src/workflow-schedule-actor.ts': {
        '@archimancy/archimancy/workflow-runtime': [[
          'type ApplicationWorkflowPhase',
          'type ApplicationWorkflowScheduleOverlapPolicy',
          'type ApplicationWorkflowScheduleResult',
          'type ApplicationWorkflowScheduleSpec',
        ]],
      },
      'packages/runtime-rivet/src/command-processor.ts': {
        '@archimancy/archimancy/processor-runtime': [[
          'type ApplicationCommandProcessorBinding',
          'executeApplicationCommandDelivery',
          'type RunningApplicationCommandProcessor',
          'validateApplicationCommandProcessorBindings',
        ]],
      },
      'packages/runtime-rivet/src/workflow-run-actor.ts': {
        '@archimancy/archimancy/workflow-runtime': [[
          'ApplicationDurableError',
          'type ApplicationWorkflowExecutionFailure',
          'type ApplicationWorkflowInvocationMetadata',
          'type ApplicationWorkflowPhase',
          'type ApplicationWorkflowProviderObservation',
          'applicationWorkflowCausalPrincipalMetadata',
          'applicationWorkflowDeliveryProofMetadata',
          'applicationWorkflowProviderAdmissionMetadata',
          'applicationWorkflowTelemetryMetadata',
          'isApplicationDurableError',
        ]],
        '@archimancy/archimancy/event-loop-health-probe': ['runApplicationEventLoopWork'],
      },
      'packages/runtime-rivet/src/workflow-shard-actor.ts': {
        '@archimancy/archimancy/workflow-runtime': [[
          'ApplicationDurableError',
          'type ApplicationWorkflowExecutionFailure',
          'type ApplicationWorkflowPhase',
          'isApplicationDurableError',
        ]],
      },
    },
    forbidden: [/^@archimancy\/(?!archimancy\/(?:actor-runtime|dsl|event-log-runtime)$)/, /^@kubernetes\//, /^typekro(?:\/|$)/, /^alchemy(?:\/|$)/],
    allowedByFile: {
      // The Pi workbench extension surface composes Archimancy's provider-neutral
      // research, web-search, browser, usage, code-agent, and AI federation
      // seams inside @rivet-dev/pi without admitting compiler, deployment,
      // Kubernetes, TypeKro, or Alchemy packages.
      'packages/runtime-rivet/src/pi/types.ts': [
        '@archimancy/browser',
        '@archimancy/code-agent',
        '@archimancy/core',
        '@archimancy/research',
        '@archimancy/runtime-ai',
        '@archimancy/runtime-aws',
        '@archimancy/usage',
        '@archimancy/web-search',
      ],
      'packages/runtime-rivet/src/pi/extensions/federated-anthropic.ts': [
        '@archimancy/runtime-ai',
        '@archimancy/runtime-aws',
      ],
      'packages/runtime-rivet/src/pi/extensions/policy-guard.ts': [
        '@archimancy/core',
        '@archimancy/usage',
      ],
      'packages/runtime-rivet/src/pi/extensions/web-search.ts': [
        '@archimancy/core',
        '@archimancy/research',
        '@archimancy/web-search',
      ],
      'packages/runtime-rivet/src/pi/extensions/browser-inspect.ts': [
        '@archimancy/browser',
        '@archimancy/browser-process',
        '@archimancy/core',
        '@archimancy/research',
      ],
      'packages/runtime-rivet/src/pi/workbench-actor.ts': [
        '@archimancy/browser',
        '@archimancy/core',
        '@archimancy/research',
        '@archimancy/runtime-ai',
        '@archimancy/runtime-aws',
        '@archimancy/usage',
        '@archimancy/web-search',
      ],
      'packages/runtime-rivet/src/pi/harness-provider.ts': [
        '@archimancy/code-agent',
        '@archimancy/code-agent/runtime-contract',
        '@archimancy/core',
      ],
    },
    rationale: 'The Rivet runtime may implement the named provider-neutral Archimancy event, actor, schedule, workflow, processor and Pi contracts; engine lifecycle, compiler, deployment, Kubernetes, TypeKro, and Alchemy stay outside it.',
  },
  {
    roots: ['packages/runtime-kubernetes/src'],
    forbidden: [/^@archimancy\/(?!archimancy(?:\/|$)|core(?:\/|$)|runtime-postgres\/(?:job-store|schedule-(?:state|occurrence))$)/, /^typekro(?:\/|$)/, /^alchemy(?:\/|$)/],
    rationale: 'The Kubernetes runtime may implement provider-neutral installation transports and compose focused PostgreSQL Job and schedule authorities, but must not depend on compiler, deployment, TypeKro, or Alchemy packages.',
  },
  {
    roots: ['packages/runtime-postgres/src'],
    forbidden: [/^@archimancy\/(?!archimancy(?:\/|$)|core(?:\/|$))/, /^@kubernetes\//, /^typekro(?:\/|$)/, /^alchemy(?:\/|$)/],
    allowedByFile: {
      'packages/runtime-postgres/src/managed-model-store.ts': ['@archimancy/runtime/postgres-schema'],
      'packages/runtime-postgres/src/saga-store.ts': ['@archimancy/runtime/postgres-schema'],
      'packages/runtime-postgres/src/schedule-state.ts': ['@archimancy/runtime/postgres-schema'],
      'packages/runtime-postgres/src/schedule-occurrence.ts': ['@archimancy/runtime/postgres-schema'],
      'packages/runtime-postgres/src/query-batch.ts': ['@archimancy/runtime/postgres-schema'],
      'packages/runtime-postgres/src/job-store.ts': ['@archimancy/runtime/postgres-schema'],
      'packages/runtime-postgres/src/sql.ts': ['@archimancy/runtime/postgres-schema'],
      // The PostgreSQL store implements ML's provider-neutral retained
      // decision-custody contract. No other ML runtime surface is admitted.
      'packages/runtime-postgres/src/decision-invocation-store.ts': [
        '@archimancy/ml',
        '@archimancy/runtime/postgres-schema',
      ],
    },
    rationale: 'The PostgreSQL runtime may implement provider-neutral Archimancy and core SQL contracts but must not depend on compiler, deployment, Kubernetes, TypeKro, or Alchemy packages.',
  },
  {
    roots: ['packages/runtime-aws/src'],
    namedImportsByFile: {
      'packages/runtime-aws/src/schedule.ts': {
        '@archimancy/runtime-postgres/sql': ['leaseApplicationPostgresClient'],
      },
    },
    forbidden: [/^@archimancy\/(?!archimancy(?:\/|$)|core(?:\/|$)|sdk(?:\/|$)|runtime-postgres\/schedule-state$)/, /^@kubernetes\//, /^typekro(?:\/|$)/, /^alchemy(?:\/|$)/],
    allowedByFile: {
      'packages/runtime-aws/src/schedule.ts': ['@archimancy/runtime/postgres-schema'],
    },
    rationale: 'The AWS runtime may implement Archimancy/core contracts, validate focused SDK schemas, and compose the focused PostgreSQL schedule authority, but must not depend on compiler, deployment, Kubernetes, TypeKro, or Alchemy packages.',
  },
  {
    roots: ['packages/runtime-celld/src'],
    forbidden: [/^@archimancy\/(?!archimancy(?:\/|$)|core(?:\/|$)|deployment-contract(?:\/|$)|runtime\/signed-envelope$|sdk(?:\/|$))/, /^@kubernetes\//, /^typekro(?:\/|$)/, /^alchemy(?:\/|$)/],
    rationale: 'The celld runtime may implement actor/core contracts and use the focused signed-envelope, stable hashing, and schema-validation contracts, but must not depend on compiler, Kubernetes, TypeKro, or Alchemy packages.',
  },
  {
    roots: ['packages/runtime-otel/src'],
    forbidden: [/^@archimancy\/(?!archimancy(?:\/|$)|core(?:\/|$))/, /^@kubernetes\//, /^typekro(?:\/|$)/, /^alchemy(?:\/|$)/],
    rationale: 'The OpenTelemetry runtime may implement the portable core telemetry contract but must not depend on compiler, deployment, Kubernetes, TypeKro, or Alchemy packages.',
  },
  {
    roots: ['packages/runtime-duckdb/src'],
    forbidden: [/^@archimancy\/(?!archimancy(?:\/|$)|core(?:\/|$)|sdk(?:\/|$))/, /^@kubernetes\//, /^typekro(?:\/|$)/, /^alchemy(?:\/|$)/],
    rationale: 'The DuckDB runtime may implement the provider-neutral lakehouse contract and validate focused SDK schemas, but must not depend on compiler, deployment, Kubernetes, TypeKro, or Alchemy packages.',
  },
  {
    roots: ['packages/runtime-opensearch/src'],
    forbidden: [/^@archimancy\/(?!archimancy(?:\/|$))/, /^@kubernetes\//, /^typekro(?:\/|$)/, /^alchemy(?:\/|$)/],
    rationale: 'The OpenSearch runtime may implement provider-neutral search contracts but must not depend on compiler, deployment, Kubernetes, TypeKro, or Alchemy packages.',
  },
  {
    roots: ['packages/archimancy/src/operator.ts', 'packages/archimancy/src/dns.ts'],
    forbidden: [/^node:/, /^@archimancy\/(?:archimancy|compiler|runtime|typekro-adapter)$/, /^typekro(?:\/|$)/],
    rationale: 'Operator closure entrypoints must stay WASM-safe and free of Node, compiler, and TypeKro dependencies.',
  },
  {
    roots: ['packages/client/src', 'packages/react/src'],
    forbidden: [/^node:/, /^@kubernetes\/client-node$/, /^@archimancy\/(?!client(?:\/|$)|core(?:\/|$)|identity\/client$)/, /^typekro(?:\/|$)/],
    rationale: 'Browser packages may depend only on browser-safe client, focused identity-client, and portable core authority contracts.',
  },
  {
    roots: ['packages/vite/src/index.ts'],
    forbidden: [/^@kubernetes\/client-node$/, /^@archimancy\/(?!compiler(?:\/|$))/, /^typekro(?:\/|$)/],
    rationale: 'The generic Vite build adapter may consume compiler metadata only; runtime and framework integration belong elsewhere.',
  },
  {
    roots: ['packages/server/src'],
    namedImportsByFile: {
      'packages/server/src/local-native-host-configuration.ts': {
        '@archimancy/deployment-compiler': [[
          'applicationLocalHostDockerContextKey',
          'applicationLocalHostFixedCapacityEventLogsKey',
        ]],
      },
      'packages/server/src/kubernetes-gateway.ts': {
        '@archimancy/runtime/http-body': ['assertHttpRequestBodyBudget', 'readBoundedHttpRequestText'],
      },
      'packages/server/src/local-native-operation-api.ts': {
        '@archimancy/compiler/local-query-qualification': ['type LocalRuntimeArtifactRefreshObservation'],
        '@archimancy/deployment-alchemy/operation-failure': ['applicationReaggregateFailure'],
        '@archimancy/deployment-contract': ['type ApplicationLocalProcessManifest'],
      },
      'packages/server/src/local-native-atomic-operation-store.ts': {
        '@archimancy/deployment-alchemy/operation-failure': ['applicationReaggregateFailure'],
      },
      // Names the supported recovery command in the own-instance port refusal.
      'packages/server/src/local-native-listener-preference.ts': {
        '@archimancy/deployment-alchemy/local-postgres': ['applicationLocalFailedStartDiscardCommand'],
      },
      'packages/server/src/local-native-query-build.ts': {
        '@archimancy/deployment-alchemy/local-application-build': ['reconcileLocalApplicationBuild'],
      },
      'packages/server/src/local-native-declared-web-build.ts': {
        '@archimancy/deployment-alchemy/local-application-build': [['compileLocalDeclaredApplicationWeb', 'runLocalApplicationWebBuildScript']],
      },
      'packages/server/src/local-native-query-selection-request.ts': {
        '@archimancy/compiler/local-query-qualification': ['localDevWarmRequestProof', 'withLocalDevWarmRequest'],
      },
      'packages/server/src/local-native-compiler-issuer.ts': {
        '@archimancy/compiler/local-query-qualification': ['commitApiLocalQueryQualificationCandidate','createApiLocalQueryCompilerLifetime', 'prepareApiLocalQueryQualificationCandidate', 'reproveApiLocalQueryQualificationCandidate', 'closeApiLocalQueryQualificationCandidate', 'withApiLocalRuntimePreparedDiscovery'],
        '@archimancy/compiler/local-workflow-qualification': ['compileApiLocalWorkflowQualificationCandidate', 'reproveApiLocalWorkflowQualificationCandidate'],
        '@archimancy/deployment-alchemy/local-postgres': [
          'bindApplicationLocalPrivateCredentials',
          'captureLocalProtectedCredentialSource',
          'localProtectedCredentialSourceMetadata',
          'createApplicationLocalFixedCapacityHostPreflight',
          [
            'captureLocalProtectedCredentialFile',
            'isLocalProtectedCredentialFile',
            'type LocalProtectedCredentialFile',
          ],
        ],
      },
    },
    forbidden: [/^@archimancy\/(?!client(?:\/|$)|core(?:\/|$)|runtime\/(?:node-integrity|signed-envelope)$|sdk(?:\/|$))/, /^typekro(?:\/|$)/],
    allowedByFile: {
      // The version-matched local-native operation host is an explicitly
      // catalogued first-party bridge. Keep every dependency enumerated by
      // source file so unrelated server code remains framework-neutral.
      'packages/server/src/local-native-operation-api.ts': [
        '@archimancy/compiler',
        '@archimancy/deployment-alchemy',
        '@archimancy/deployment-alchemy/local-postgres',
        '@archimancy/deployment-alchemy/operation-failure',
        '@archimancy/deployment-compiler',
      ],
      'packages/server/src/local-native-fresh-observer.ts': [
        '@archimancy/deployment-alchemy/operation-failure',
        '@archimancy/deployment-alchemy/local-postgres',
        // Portable allocation/readback shapes only; no lowering or provider APIs.
        '@archimancy/deployment-contract',
      ],
      'packages/server/src/local-native-execution-dispatch.ts': [
        '@archimancy/deployment-alchemy',
        '@archimancy/deployment-alchemy/local-postgres',
        '@archimancy/deployment-compiler/implementation-contributions',
        '@archimancy/deployment-contract',
      ],
      'packages/server/src/local-native-atomic-operation-store.ts': [
        '@archimancy/deployment-alchemy/local-postgres',
        '@archimancy/deployment-alchemy/operation-failure',
        '@archimancy/deployment-alchemy/atomic-lease-store',
        '@archimancy/deployment-alchemy/operational-identity',
      ],
      'packages/server/src/local-native-v071-source-applicability.ts': [
        '@archimancy/deployment-contract',
      ],
      'packages/server/src/local-native-operation-authority.ts': [
        '@archimancy/compiler/local-query-qualification',
        '@archimancy/deployment-alchemy/local-postgres',
        '@archimancy/deployment-compiler',
        '@archimancy/deployment-compiler/implementation-contributions',
        '@archimancy/deployment-contract',
      ],
      'packages/server/src/local-native-query-build.ts': [
        '@archimancy/compiler/local-query-qualification',
      ],
      // The Local native operation layer composes the compiler and the Local Alchemy stack.
      'packages/server/src/local-native-generation-retirement.ts': [
        '@archimancy/compiler/local-query-qualification',
        '@archimancy/deployment-alchemy/local-postgres',
      ],
      'packages/server/src/local-native-admission-observation-writer.ts': [
        '@archimancy/compiler',
      ],
      'packages/server/src/local-native-admission-observation-sink.ts': [
        '@archimancy/compiler',
      ],
      'packages/server/src/local-native-declared-web-build.ts': [
        '@archimancy/compiler',
        '@archimancy/deployment-contract',
      ],
      'packages/server/src/local-native-claim-keeper.ts': [
        '@archimancy/deployment-alchemy/atomic-lease-store',
      ],
      'packages/server/src/local-native-claim-keeper-worker.ts': [
        '@archimancy/deployment-alchemy/atomic-lease-store',
      ],
      'packages/server/src/local-native-hatchet-ports.ts': [
        '@archimancy/deployment-contract',
      ],
      'packages/server/src/local-native-compiler-issuer.ts': [
        '@archimancy/compiler',
        '@archimancy/deployment-alchemy/local-postgres-contributor',
        '@archimancy/deployment-alchemy/local-postgres',
        '@archimancy/deployment-compiler',
        '@archimancy/deployment-compiler/implementation-contributions',
        '@archimancy/deployment-compiler/selected-local-alchemy-plan',
        '@archimancy/deployment-contract',
      ],
    },
    rationale: 'Framework-neutral server authority may use client, core, focused integrity/envelope, SDK, and Kubernetes APIs—not authoring, build, UI, or framework adapters.',
  },
  {
    roots: ['packages/tanstack-start/src'],
    forbidden: [/^@kubernetes\/client-node$/, /^@archimancy\/(?!client(?:\/|$)|identity\/client$|react(?:\/|$)|server(?:\/|$)|vite(?:\/|$)|tanstack-start(?:\/|$))/, /^typekro(?:\/|$)/],
    rationale: 'TanStack Start is a thin framework adapter over client, focused identity-client, router-neutral React, server, and Vite; generic UI and application capabilities remain owned by their focused packages.',
  },
];

async function selfTestHttpBodyBoundaries(): Promise<number> {
  const entry = '@archimancy/runtime/http-body';
  const server = 'packages/server/src/kubernetes-gateway.ts';
  const agent = 'packages/runtime-ai/src/agent-gateway.ts';
  const serverRule = rules.find(rule => rule.roots.includes('packages/server/src'));
  const agentRule = rules.find(rule => rule.roots.includes('packages/runtime-ai/src'));
  if (!serverRule || !agentRule) throw new Error('Missing HTTP body caller boundary rule.');
  const cases: readonly { rule: BoundaryRule; file: string; source: string; denied: boolean }[] = [
    { rule: serverRule, file: server, source: `import { readBoundedHttpRequestText } from '${entry}';`, denied: false },
    { rule: serverRule, file: server, source: `import { assertHttpRequestBodyBudget as budget } from '${entry}';`, denied: false },
    { rule: serverRule, file: server, source: `import { assertHttpRequestBodyBudget } from '${entry}'; import { readBoundedHttpRequestText } from '${entry}';`, denied: false },
    { rule: agentRule, file: agent, source: `import { readBoundedHttpRequestText as read } from '${entry}';`, denied: false },
    { rule: agentRule, file: agent, source: `import { assertHttpRequestBodyBudget } from '${entry}';`, denied: true },
    { rule: serverRule, file: 'packages/server/src/other.ts', source: `import { readBoundedHttpRequestText } from '${entry}';`, denied: true },
    { rule: agentRule, file: 'packages/runtime-ai/src/other.ts', source: `import { readBoundedHttpRequestText } from '${entry}';`, denied: true },
    { rule: serverRule, file: server, source: "import { readBoundedHttpRequestText } from '@archimancy/runtime';", denied: true },
    { rule: agentRule, file: agent, source: "import { readBoundedHttpRequestText } from '@archimancy/runtime';", denied: true },
    { rule: serverRule, file: server, source: `import { readBoundedHttpRequestText, assertHttpRequestBodyBudget } from '${entry}';`, denied: true },
    { rule: serverRule, file: server, source: `import { readBoundedHttpRequestText, unexpected } from '${entry}';`, denied: true },
    { rule: serverRule, file: server, source: `import type { readBoundedHttpRequestText } from '${entry}';`, denied: true },
    { rule: serverRule, file: server, source: `import * as body from '${entry}';`, denied: true },
    { rule: serverRule, file: server, source: `import body from '${entry}';`, denied: true },
    { rule: serverRule, file: server, source: `import '${entry}';`, denied: true },
    { rule: serverRule, file: server, source: `await import('${entry}');`, denied: true },
    { rule: serverRule, file: server, source: `require('${entry}');`, denied: true },
    { rule: serverRule, file: server, source: `export { readBoundedHttpRequestText } from '${entry}';`, denied: true },
  ];
  for (const sample of cases) {
    if ((forbiddenImports(sample.rule, sample.file, sample.source).length > 0) !== sample.denied) {
      throw new Error('HTTP body boundary positive/negative control failed.');
    }
  }
  for (const [rule, file] of [[serverRule, server], [agentRule, agent]] satisfies readonly (readonly [BoundaryRule, string])[]) {
    if (forbiddenImports(rule, file, await readFile(file, 'utf8')).length) throw new Error('Current HTTP body caller violates its import boundary.');
    const removed: BoundaryRule = { ...rule, namedImportsByFile: { ...rule.namedImportsByFile, [file]: {} } };
    if (!forbiddenImports(removed, file, `import { readBoundedHttpRequestText } from '${entry}';`).length) {
      throw new Error('HTTP body named-exception removal did not close the import.');
    }
  }
  return cases.length + 4;
}

if (process.argv.includes('--self-test-http-body')) {
  const checks = await selfTestHttpBodyBoundaries();
  console.log(`HTTP body boundary policy: ${checks} checks passed; full workspace boundary scan not run.`);
  process.exit(0);
}

if (process.argv.includes('--self-test')) {
  await selfTestHttpBodyBoundaries();
  const alchemyRule = rules.find(rule => rule.roots.includes('packages/deployment-alchemy/src'));
  if (!alchemyRule) throw new Error('Missing Alchemy boundary rule.');
  const stream = 'packages/deployment-alchemy/src/jetstream-stream.ts';
  const contributor = 'packages/deployment-alchemy/src/jetstream-stream-contributor.ts';
  const retainedMigration = 'packages/deployment-alchemy/src/postgres-retained-migration-executor.ts';
  const cases = [
    { file: stream, specifier: '@archimancy/compiler', forbidden: false },
    { file: stream, specifier: '@archimancy/core', forbidden: false },
    { file: stream, specifier: '@archimancy/deployment-compiler', forbidden: false },
    { file: stream, specifier: '@archimancy/deployment-compiler/implementation-contributions', forbidden: false },
    { file: contributor, specifier: '@archimancy/deployment-compiler/implementation-contributions', forbidden: false },
    { file: retainedMigration, specifier: '@archimancy/compiler/postgres-retained-migration-source', forbidden: false },
    { file: 'packages/deployment-alchemy/src/local-completed-migration-continuation.ts', specifier: '@archimancy/compiler/postgres-retained-migration-source', forbidden: false },
    { file: 'packages/deployment-alchemy/src/local-completed-migration-continuation.ts', specifier: '@archimancy/compiler', forbidden: true },
    { file: 'packages/deployment-alchemy/src/other.ts', specifier: '@archimancy/compiler/local-runtime-launch-identity', forbidden: true },
    { file: 'packages/deployment-alchemy/src/other.ts', specifier: '@archimancy/compiler', forbidden: true },
    { file: contributor, specifier: '@archimancy/compiler', forbidden: true },
    { file: stream, specifier: '@archimancy/compiler/diagnostics', forbidden: true },
    { file: retainedMigration, specifier: '@archimancy/compiler', forbidden: true },
    { file: stream, specifier: '@archimancy/archimancy', forbidden: true },
    { file: stream, specifier: '@kubernetes/client-node', forbidden: true },
    { file: stream, specifier: '@archimancy/typekro-adapter', forbidden: true },
  ];
  for (const sample of cases) {
    const source = `import { value } from '${sample.specifier}';`;
    if ((forbiddenImports(alchemyRule, sample.file, source).length > 0) !== sample.forbidden) {
      throw new Error(`Boundary policy self-test failed: ${sample.file} -> ${sample.specifier}`);
    }
  }
  // typecast: preserve literal boundary-probe inputs; this does not alter policy.
  const focusedCases = [
    { root: 'packages/deployment-contract/src', file: 'packages/deployment-contract/src/value-digest.node.ts',
      specifier: 'node:crypto', forbidden: false },
    { root: 'packages/deployment-contract/src', file: 'packages/deployment-contract/src/value-digest.node.ts',
      specifier: 'node:fs', forbidden: true },
    { root: 'packages/deployment-contract/src', file: 'packages/deployment-contract/src/serialization.ts',
      specifier: 'node:crypto', forbidden: true },
    { root: 'packages/deployment-typekro/src', file: 'packages/deployment-typekro/src/types.ts',
      specifier: '@archimancy/deployment-provider-kubernetes', forbidden: false },
    { root: 'packages/deployment-typekro/src', file: 'packages/deployment-typekro/src/unrelated.ts',
      specifier: '@archimancy/deployment-provider-kubernetes', forbidden: true },
    { root: 'packages/deployment-provider-kubernetes/src', file: 'packages/deployment-provider-kubernetes/src/cluster-infrastructure-discovery.ts',
      specifier: '@archimancy/deployment-contract', forbidden: false },
    { root: 'packages/deployment-provider-kubernetes/src', file: 'packages/deployment-provider-kubernetes/src/selected-secret-connection.ts',
      specifier: '@archimancy/deployment-contract', forbidden: true },
    { root: 'packages/runtime-postgres/src', file: 'packages/runtime-postgres/src/decision-invocation-store.ts',
      specifier: '@archimancy/ml', forbidden: false },
    { root: 'packages/runtime-postgres/src', file: 'packages/runtime-postgres/src/other.ts',
      specifier: '@archimancy/ml', forbidden: true },
    { root: 'packages/server/src', file: 'packages/server/src/local-native-operation-api.ts',
      specifier: '@archimancy/deployment-compiler', forbidden: false },
    { root: 'packages/server/src', file: 'packages/server/src/http-gateway.ts',
      specifier: '@archimancy/deployment-compiler', forbidden: true },
    { root: 'packages/server/src', file: 'packages/server/src/local-native-fresh-observer.ts',
      specifier: '@archimancy/deployment-contract', forbidden: false },
    { root: 'packages/deployment-alchemy/src', file: 'packages/deployment-alchemy/src/local-postgres-contributor.ts',
      specifier: '@archimancy/core', forbidden: false },
    { root: 'packages/deployment-alchemy/src', file: 'packages/deployment-alchemy/src/other.ts',
      specifier: '@archimancy/core', forbidden: true },
  ] as const;
  for (const sample of focusedCases) {
    const rule = rules.find(candidate => candidate.roots.includes(sample.root));
    if (!rule) throw new Error(`Missing boundary rule for ${sample.root}.`);
    const source = `import { value } from '${sample.specifier}';`;
    if ((forbiddenImports(rule, sample.file, source).length > 0) !== sample.forbidden) {
      throw new Error(`Boundary policy self-test failed: ${sample.file} -> ${sample.specifier}`);
    }
  }
  const serverRule = rules.find(rule => rule.roots.includes('packages/server/src'));
  if (!serverRule) throw new Error('Missing server boundary rule');
  const sourceEntry = '@archimancy/deployment-alchemy/local-postgres';
  const sourceProbes: readonly (readonly [string, boolean])[] = [['captureLocalProtectedCredentialSource', false],
    ['localProtectedCredentialSourceMetadata', false],
    ['bindApplicationLocalPrivateCredentials', false],
    ['assertLocalProtectedCredentialSource', true],
    ['readLocalProtectedCredentialSource', true],
    ['executeApplicationLocalPostgresWithAlchemy', true]];
  for (const [name, denied] of sourceProbes) {
    const probe = `import { ${name} } from '${sourceEntry}';`;
    if ((forbiddenImports(serverRule, 'packages/server/src/local-native-compiler-issuer.ts', probe).length > 0) !== denied) {
      throw new Error('Protected source metadata boundary self-test failed');
    }
  }
  const localOperation = 'packages/server/src/local-native-operation-api.ts';
  const compilerIssuer = 'packages/server/src/local-native-compiler-issuer.ts';
  const manifestEntry = '@archimancy/deployment-contract';
  const credentialImports = 'captureLocalProtectedCredentialFile, isLocalProtectedCredentialFile, type LocalProtectedCredentialFile';
  const productDatabaseSetup = 'packages/deployment-alchemy/src/eks-product-database-setup.ts';
  const postgresEntry = '@archimancy/operations/postgres-privileged-setup';
  const postgresImports = 'applicationPostgresWorkloadGrantScript, applicationPostgresWorkloadRolePsqlScript, type PostgresWorkloadRoleAccess';
  const bridgeCases: readonly (readonly [BoundaryRule, string, string, boolean])[] = [
    [serverRule, localOperation, `import type { ApplicationLocalProcessManifest } from '${manifestEntry}';`, false],
    [serverRule, localOperation, `import { ApplicationLocalProcessManifest } from '${manifestEntry}';`, true],
    [serverRule, 'packages/server/src/other.ts', `import type { ApplicationLocalProcessManifest } from '${manifestEntry}';`, true],
    [serverRule, compilerIssuer, `import { ${credentialImports} } from '${sourceEntry}';`, false],
    [serverRule, compilerIssuer, `import { ${credentialImports}, localProtectedCredentialFileEntry } from '${sourceEntry}';`, true],
    [serverRule, compilerIssuer, `import { ${credentialImports}, executeApplicationLocalPostgresWithAlchemy } from '${sourceEntry}';`, true],
    [serverRule, 'packages/server/src/http-gateway.ts', `import { bindApplicationLocalPrivateCredentials } from '${sourceEntry}';`, true],
    [alchemyRule, productDatabaseSetup, `import { ${postgresImports} } from '${postgresEntry}';`, false],
    [alchemyRule, productDatabaseSetup, `import * as operations from '${postgresEntry}';`, true],
    [alchemyRule, 'packages/deployment-alchemy/src/other.ts', `import { ${postgresImports} } from '${postgresEntry}';`, true],
  ];
  for (const [rule, file, source, denied] of bridgeCases) {
    if ((forbiddenImports(rule, file, source).length > 0) !== denied) {
      throw new Error(`Bridge import boundary self-test failed: ${file}: ${source}`);
    }
  }
  const qualificationEntry = '@archimancy/compiler/local-workflow-qualification';
  const qualificationProbes: readonly (readonly [string, string, boolean])[] = [
    ['packages/server/src/local-native-compiler-issuer.ts', `import { compileApiLocalWorkflowQualificationCandidate } from '${qualificationEntry}';`, false],
    ['packages/server/src/local-native-compiler-issuer.ts', `import { reproveApiLocalWorkflowQualificationCandidate as reprove } from '${qualificationEntry}';`, false],
    ['packages/server/src/local-native-compiler-issuer.ts', `import * as all from '${qualificationEntry}';`, true],
    ['packages/server/src/local-native-compiler-issuer.ts', `import { compileApiLocalApplicationRuntime } from '${qualificationEntry}';`, true],
    ['packages/server/src/other.ts', `import { compileApiLocalWorkflowQualificationCandidate } from '${qualificationEntry}';`, true],
  ];
  for (const [file, source, denied] of qualificationProbes) {
    if ((forbiddenImports(serverRule,file,source).length > 0) !== denied) throw new Error('Workflow qualification boundary self-test failed');
  }
  const target = '@archimancy/deployment-compiler/selected-local-alchemy-plan';
  const verifier = 'isIssuedLocalRuntimeWorkloadContributions';
  const primary = 'packages/deployment-alchemy/src/application-process-resource.ts';
  const localExecution = 'packages/deployment-alchemy/src/local-postgres-fenced-execution.ts';
  const localCredentials = 'packages/deployment-alchemy/src/local-application-private-credentials.ts';
  const launchIdentity = '@archimancy/compiler/local-runtime-launch-identity';
  const verifierCases: readonly (readonly [string, string, boolean])[] = [
    [primary, `import { ${verifier} } from '${target}';`, false],
    [primary, `import { ${verifier} as check } from '${target}';`, false],
    [primary, `import {\n ${verifier},\n} from '${target}';`, false],
    [primary, `// import * as plan from '${target}';`, false],
    [primary, `const text = "import * as plan from '${target}'";`, false],
    [localCredentials, `import { applicationLocalRuntimePrivateCredentialProofs } from '${target}';`, false],
    [localCredentials, "import { canonicalJsonV1String } from '@archimancy/core';", false],
    [localCredentials, "import * as core from '@archimancy/core';", true],
    [localExecution, `import { applicationLocalRuntimePrivateCredentialProofs } from '${target}';`, true],
    [localExecution, `import { isRetainedLocalRuntimeProcess, localRuntimeRelocatedLaunchIds, rebindLocalRuntimeWorkloadArtifacts } from '${target}';`, false],
    [localExecution, `import { bindLocalRuntimeLaunchIdentities, localRuntimeLaunchRestartIdentity } from '${launchIdentity}';`, false],
    [primary, `import { bindLocalRuntimeLaunchIdentities } from '${launchIdentity}';`, true],
    [primary, `import { applicationLocalRuntimePrivateCredentialProofs } from '${target}';`, true],
    [localCredentials, `import type { applicationLocalRuntimePrivateCredentialProofs } from '${target}';`, true],
    [localCredentials, `import { applicationLocalRuntimePrivateCredentialProofs, compileLocalRuntimeWorkloadContributions } from '${target}';`, true],
    [primary, `import { compileLocalRuntimeWorkloadContributions } from '${target}';`, true],
    [primary, `import { compileSelectedLocalAlchemyApplicationPlan } from '${target}';`, true],
    [primary, `import { ${verifier}, compileSelectedLocalAlchemyApplicationPlan } from '${target}';`, true],
    [primary, `import * as plan from '${target}';`, true],
    [primary, `import plan from '${target}';`, true],
    [primary, `import plan, { ${verifier} } from '${target}';`, true],
    [primary, `import '${target}';`, true],
    [primary, `await import('${target}');`, true],
    [primary, `require('${target}');`, true],
    [primary, `import plan = require('${target}');`, true],
    [primary, `type Plan = typeof import('${target}');`, true],
    [primary, `import type { ${verifier} } from '${target}';`, true],
    [primary, `import { type ${verifier} } from '${target}';`, true],
    [primary, `export { ${verifier} } from '${target}';`, true],
    [primary, `export * from '${target}';`, true],
    ['packages/deployment-alchemy/src/unrelated.ts', `import { ${verifier} } from '${target}';`, true],
    [primary, 'await import(moduleName);', true],
    [primary, "import { KubeConfig } from '@kubernetes/client-node';", true],
    [primary, "import * as AWS from '@distilled.cloud/aws';", true],
    [primary, "import { kubernetesComposition } from 'typekro';", true],
    [primary, "import { compileTypeKroComposition } from '@archimancy/compiler';", true],
    [primary, "import { app } from '@archimancy/archimancy';", true],
    [primary, "import { compileApplicationPlan } from '@archimancy/deployment-compiler/application-plan';", true],
    [primary, "import { compileApplicationPlan } from '@archimancy/deployment-compiler';", true],
    ['packages/deployment-alchemy/src/local-postgres-fenced-execution.ts', "import type { ApplicationDeploymentContribution } from '@archimancy/deployment-compiler';", false],
    [primary, `import { ${verifier} from '${target}';`, true],
    [primary, `await import(/* comment */ '${target}');`, true],
    [primary, `import { ${verifier} } from 42;`, true],
    [primary, 'import { ' + verifier + ' } from `' + target + '`;', true],
    [primary, 'export { check } from 42;', true],
    [primary, 'export { check } from `' + target + '`;', true],
    // Ordinary local forwarding remains outside this syntactic boundary.
    [primary, `import { ${verifier} as check } from '${target}'; export { check };`, false],
    [primary, `import { ${verifier} } from '${target}'; import * as plan from '${target}';`, true],
  ];
  for (const [file, source, denied] of verifierCases) {
    if ((forbiddenImports(alchemyRule, file, source).length > 0) !== denied) {
      throw new Error(`Named verifier boundary self-test failed: ${file}: ${source}`);
    }
  }
  for (const file of Object.keys(alchemyRule.namedImportsByFile ?? {})) {
    if (forbiddenImports(alchemyRule, file, await readFile(file, 'utf8')).length) {
      throw new Error(`Current verifier source does not satisfy its boundary: ${file}`);
    }
  }
  // Every named exception must remain narrower than its containing module.
  let isolationChecks = 0;
  for (const rule of rules) {
    for (const [file, modules] of Object.entries(rule.namedImportsByFile ?? {})) {
      for (const specifier of Object.keys(modules)) {
        for (const source of [
          `import { unrelatedCapability } from '${specifier}';`,
          `import * as all from '${specifier}';`,
          `export * from '${specifier}';`,
          `void import('${specifier}');`,
        ]) {
          if (!forbiddenImports(rule, file, source).includes(specifier)) {
            throw new Error(`Named boundary admitted a broader import: ${file} -> ${source}`);
          }
          isolationChecks += 1;
        }
      }
    }
  }
  const checkCount = isolationChecks + cases.length + focusedCases.length + sourceProbes.length
    + bridgeCases.length + qualificationProbes.length + verifierCases.length;
  console.log(`Module boundary policy: ${checkCount} positive/negative checks passed.`);
  process.exit(0);
}

const failures: string[] = [];
for (const rule of rules) {
  for (const root of rule.roots) {
    for (const file of await sourceFiles(root)) {
      const source = await readFile(file, 'utf8');
      const relativeFile = relative(process.cwd(), file);
      for (const specifier of forbiddenImports(rule, relativeFile, source)) {
        failures.push(`${relativeFile} imports ${specifier}. ${rule.rationale}`);
      }
    }
  }
}
const applicationUmbrella = await readFile('packages/archimancy/src/index.ts', 'utf8');
// typecast: This checked literal list is the complete internal extension surface intentionally excluded from the application umbrella.
for (const internalExtensionSymbol of [
  'bindApplicationProviderDependencies',
  'bindApplicationProviderOperation',
] as const) {
  // Whole identifiers only: bindApplicationProviderOperationHost is a different, public symbol.
  if (new RegExp(`\\b${internalExtensionSymbol}\\b`, 'u').test(applicationUmbrella)) {
    failures.push(`packages/archimancy/src/index.ts exports ${internalExtensionSymbol}. Maintained modules must use @archimancy/archimancy/provider-extension-runtime; application authors must not see extension plumbing at the umbrella root.`);
  }
}
const mlModule = await readFile('packages/ml/src/index.ts', 'utf8');
if (!mlModule.includes("from '@archimancy/archimancy/provider-extension-runtime'")) {
  failures.push('packages/ml/src/index.ts must import provider metadata seams from @archimancy/archimancy/provider-extension-runtime.');
}
if (failures.length > 0) throw new Error(`Module boundary violations:\n${failures.map((failure) => `- ${failure}`).join('\n')}`);
console.log('Module boundaries: portable core, provider-extension, WASM operator, deployment, and browser package rules passed.');

async function sourceFiles(path: string): Promise<string[]> {
  try {
    const metadata = await stat(path);
    if (metadata.isFile()) return path.endsWith('.ts') ? [path] : [];
    const entries = await readdir(path);
    return (await Promise.all(entries.map((entry) => sourceFiles(join(path, entry))))).flat();
  } catch (error) {
    // typecast: Node filesystem rejections expose the optional errno code used to distinguish a future package that is not created yet.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function forbiddenImports(rule: BoundaryRule, file: string, source: string): readonly string[] {
  const allowed = rule.allowedByFile?.[file] ?? [];
  const named = rule.namedImportsByFile?.[file] ?? {};
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const parseErrors: unknown = Reflect.get(ast, 'parseDiagnostics');
  if (Array.isArray(parseErrors) && parseErrors.length) return ['<invalid TypeScript syntax>'];
  const findings: string[] = [];
  const dependency = (node: ts.Node, specifier: string, form: 'static' | 'other') => {
    if (rule.forbiddenByFile?.[file]?.some(pattern => pattern.test(specifier))) {
      findings.push(specifier);
      return;
    }
    const permitted = named[specifier];
    if (permitted) {
      if (form !== 'static' || !ts.isImportDeclaration(node)) { findings.push(specifier); return; }
      const clause = node.importClause;
      if (!clause || clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) {
        findings.push(specifier); return;
      }
      const names = clause.namedBindings.elements.map(element => {
        const name = (element.propertyName ?? element.name).text;
        return clause.isTypeOnly || element.isTypeOnly ? `type ${name}` : name;
      });
      if (!permitted.some(entry => typeof entry === 'string'
        ? names.length === 1 && names[0] === entry
        : entry.length === names.length && entry.every(name => names.includes(name)))) findings.push(specifier);
      return;
    }
    if (rule.forbidden.some(pattern => pattern.test(specifier)) && !allowed.includes(specifier)) findings.push(specifier);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      if (!ts.isStringLiteral(node.moduleSpecifier)) findings.push('<unsupported static module operand>');
      else dependency(node, node.moduleSpecifier.text, 'static');
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      if (!ts.isStringLiteral(node.moduleSpecifier)) findings.push('<unsupported static module operand>');
      else dependency(node, node.moduleSpecifier.text, 'other');
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const operand = node.moduleReference.expression;
      if (!operand || !ts.isStringLiteral(operand)) findings.push('<unsupported module operand>');
      else dependency(node, operand.text, 'other');
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      dependency(node, node.argument.literal.text, 'other');
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      const operand = node.arguments[0];
      if (operand && ts.isStringLiteralLike(operand)) dependency(node, operand.text, 'other');
      else if (Object.keys(named).length) findings.push('<unresolved dynamic dependency>');
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return [...new Set(findings)];
}
