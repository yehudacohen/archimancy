import type { ApplicationRuntimeArtifact } from './runtime-artifact.js';
import type { ApplicationDeploymentNode, ApplicationArtifactDeploymentNode } from './types.js';

/** Host-owned metadata transport to a generated Local credential reader. */
export const localPrivateCredentialBindingsEnvironment = 'ARCHIMANCY_LOCAL_PRIVATE_CREDENTIAL_BINDINGS';

/**
 * One table a workload's own PostgreSQL login role may use. `write` adds INSERT, UPDATE and DELETE to SELECT;
 * `append` adds only INSERT (an anonymous intake command's journal rows: never updated or deleted).
 * `columns` (only with `read`) narrows SELECT to those columns; the role then holds no table-level privilege.
 */
export interface ApplicationLocalWorkloadTableAccess {
  readonly schema: string;
  readonly table: string;
  readonly access: 'read' | 'append' | 'write';
  readonly columns?: readonly string[];
}

/**
 * Framework tables every migrated database has (`frameworkMigrationSql`),
 * shared by every workload connected to the database. The runtime secret
 * schedule and stream processor tables are listed apart, for their consumers
 * only. A compiler test keeps the lists equal to the tables the framework
 * schema creates.
 */
/** The framework table backing the journalled external HTTP effect (`@archimancy/archimancy/http-effect-runtime`). */
export const applicationPostgresHttpEffectTable = 'archimancy_http_effect_attempts';

/** The framework table backing provider-neutral durable workflow schedules (`@archimancy/archimancy/workflow-runtime`). */
export const applicationPostgresWorkflowScheduleTable = 'archimancy_workflow_schedules';

export const applicationPostgresFrameworkTables: readonly string[] = Object.freeze(['archimancy_authority_revisions',
  'archimancy_authority_records', 'archimancy_authority_audit', 'archimancy_operation_catalogs', 'archimancy_operation_catalog_references',
  'archimancy_operational_observations', 'archimancy_command_admissions', 'archimancy_command_inbox', 'archimancy_command_results',
  'archimancy_model_history', 'archimancy_event_outbox', 'archimancy_public_stream_events',
  'archimancy_public_stream_retention_floors', 'archimancy_bookkeeping_archive_receipts', 'archimancy_command_outbox', 'archimancy_model_change_commit_frontier', 'archimancy_model_changes',
  applicationPostgresHttpEffectTable, applicationPostgresWorkflowScheduleTable]);

/**
 * The SECURITY DEFINER function that positions committed model changes (`archimancy_position_model_changes`, in
 * `@archimancy/archimancy`). Every workload that reads model changes, or relays outboxes, runs it.
 */
export const applicationPostgresModelChangePositionFunction = 'archimancy_position_model_changes';

/**
 * The framework's SECURITY DEFINER functions every workload that commits model changes runs: the bookkeeping
 * partition maintenance (`archimancy_maintain_command_bookkeeping` in `@archimancy/operations`) and the change positioner.
 */
export const applicationPostgresFrameworkFunctions: readonly string[] = Object.freeze(['archimancy_maintain_command_bookkeeping',
  applicationPostgresModelChangePositionFunction]);

/**
 * The framework tables a query-only gateway uses (no commands, subscriptions or actor queries): the operation
 * authority and catalog tables, which its catalog preparation, admission and anonymous capacity records write, and
 * the readiness observations. It never reads model history, transitions, the command inbox, results or admissions,
 * or the outboxes, so its role holds none of them.
 */
export const applicationPostgresQueryGatewayFrameworkTables: readonly string[] = Object.freeze(['archimancy_authority_revisions',
  'archimancy_authority_records', 'archimancy_authority_audit', 'archimancy_operation_catalogs', 'archimancy_operation_catalog_references',
  'archimancy_operational_observations']);

/**
 * The model change index columns a query gateway reads: its snapshot cursor and its subscriptions' invalidations.
 * Row identities and changed field names stay unreadable to it.
 */
export const applicationPostgresModelChangeInvalidationColumns: readonly string[] = Object.freeze(['commit_position', 'context_digest',
  'model', 'operation', 'recorded_at',
  // STOPGAP: a gateway still on the previous release reads `sequence` until its rolling update replaces it. Remove
  // after one full rollout of change positions on every product (owner: Archimancy). It names only insertion order,
  // no row content.
  'sequence']);

/**
 * The call-approval review table (`@archimancy/approvals`), written by a
 * gateway that runs an approval-gated operation. The application's own
 * migration creates it, from the approvals schema.
 */
export const applicationPostgresApprovalTables: readonly string[] = Object.freeze(['archimancy_approval_reviews']);

/** Additional app-migrated tables for gateways with a standing-eligible approval policy. */
export const applicationPostgresStandingApprovalTables: readonly string[] = Object.freeze([
  'archimancy_standing_approval_policies', 'archimancy_standing_approval_uses',
]);

/**
 * The review table's columns as `@archimancy/approvals` declares them (its schema test keeps the two equal). Local
 * admission refuses an approval-gated application whose migrations do not leave them
 * (`APPLICATION_MODEL_COLUMNS_NOT_MIGRATED`), so a change to the table reaches each consumer as a named refusal.
 */
export const applicationPostgresApprovalReviewColumns: readonly { readonly column: string; readonly nullable: boolean }[] = Object.freeze([
  ['id', false], ['grant_request_id', true], ['principal_scope', false], ['requested_by_identity_id', false], ['operation_id', false],
  ['target', false], ['requested_scope', false], ['evidence', false], ['intended_outcome_id', true], ['status', false],
  ['reviewer_identity_id', true], ['decision_reason', true], ['authority_revision', false], ['created_at', false], ['decided_at', true],
  ['expires_at', false], ['input_digest', true], ['consumed_at', true], ['consumed_by_invocation_id', true],
].map(([column, nullable]) => Object.freeze({ column: String(column), nullable: nullable === true })));

/** The schedule stores' framework tables, used by a schedule's control and execution workloads. */
export const applicationPostgresScheduleTables: readonly string[] = Object.freeze(['archimancy_schedule_instances', 'archimancy_schedule_occurrences']);

/** The stream processor store's framework tables, used by stream processor workloads. */
export const applicationPostgresStreamProcessorTables: readonly string[] = Object.freeze(['archimancy_stream_processor_checkpoints',
  'archimancy_stream_processor_dead_letters', 'archimancy_stream_processor_batch_groups']);

/** The feed store's framework tables (`application.feed`): cursor, generations, handled identities and entity versions, used by feed workloads. */
export const applicationPostgresFeedTables: readonly string[] = Object.freeze(['archimancy_feed_controls', 'archimancy_feed_cursors', 'archimancy_feed_generations',
  'archimancy_feed_handled', 'archimancy_feed_versions']);

/** The Saga store's framework table: each Saga's record, in the database the Saga names, used by workflow workers. */
export const applicationPostgresSagaTables: readonly string[] = Object.freeze(['archimancy_saga_runs']);

/** The durable finite Job store's framework table, used by finite Job controller and worker workloads. */
export const applicationPostgresJobTables: readonly string[] = Object.freeze(['archimancy_job_runs']);

/** The PostgreSQL query-batch scan tables, used by `Query.onBatch` finite Job workloads. */
export const applicationPostgresQueryBatchTables: readonly string[] = Object.freeze([
  'archimancy_query_batch_scans',
  'archimancy_query_batch_items',
  'archimancy_query_batch_receipts',
]);

/**
 * The PostgreSQL search backend's tables, which the framework migration creates in each search schema
 * of the database (`postgresSearchSchemaStatements` in `@archimancy/runtime/postgres-schema`), used by search workloads.
 */
export const applicationPostgresSearchTables: readonly string[] = Object.freeze(['archimancy_search_indexes', 'archimancy_search_generations',
  'archimancy_search_documents', 'archimancy_search_applied_changes']);

/** The runtime secret vault's framework tables, used by a secret's writers and readers. */
export const applicationPostgresRuntimeSecretTables: readonly string[] = Object.freeze(['archimancy_runtime_secret_keys',
  'archimancy_runtime_secret_generations', 'archimancy_runtime_secret_counters', 'archimancy_runtime_secret_audit', 'archimancy_runtime_secret_use']);

export interface ApplicationLocalRuntimeMigration {
  readonly nodeId: string;
  readonly implementationId: string;
  readonly artifact: Pick<ApplicationArtifactDeploymentNode, 'id' | 'spec'>;
  readonly dependencyNodeIds: readonly string[];
}

/**
 * Portable local workload data, not an execution grant or compiler receipt.
 * Issuer/executor boundaries independently verify compiler issuance; possessing
 * this structural type grants no authority to launch a process or hydrate secrets.
 */
export interface ApplicationLocalRuntimeWorkloadContract {
  /** Compiler-selected assembly profile; not an environment/provider override. */
  readonly profile?: string;
  readonly consumers?: readonly {
    readonly nodeId: string;
    readonly workloadIdentity: string;
    readonly implementationId: string;
    readonly streamNodeId: string;
    readonly servers: readonly string[];
    readonly stream: string;
    readonly name: string;
    readonly filterSubjects: readonly string[];
    readonly ackWaitMs: number;
    readonly maxDeliver: number;
    readonly maxAckPending: number;
    readonly ownershipId: string;
  }[];
  readonly eventLogs?: readonly {
    readonly workloadIdentity: string;
    readonly implementationId: string;
    readonly readinessNodeId: string;
    readonly servers: readonly string[];
    readonly stream: string;
    readonly subjectPrefix: string;
  }[];
  /** Selected object-storage readiness; credentials stay in a private runtime capability. */
  readonly objectStores?: readonly {
    readonly workloadIdentity: string; readonly implementationId: string; readonly readinessNodeId: string; readonly artifactDirectory: string;
  }[];
  /** Workloads joining an application-owned Rivet engine; its admin token stays in a private runtime capability. */
  readonly rivetEngines?: readonly {
    readonly workloadIdentity: string; readonly implementationId: string; readonly readinessNodeId: string; readonly artifactDirectory: string;
  }[];
  /** Private credentials are resolved only for exact SDK-consuming workloads. */
  readonly workflows?: readonly {
    readonly workloadIdentity: string; readonly implementationId: string; readonly readinessNodeId: string;
    readonly artifactDirectory: string;
  }[];
  /** Exact compiler-owned local admission authority and gateway/caller closure. */
  readonly localResourceAuthority?: { readonly workloadIdentity: string; readonly statePath: string };
  readonly workflowGateways?: readonly {
    readonly workloadIdentity: string; readonly endpoint: string; readonly namespace: string;
    readonly localEndpoint: string;
    readonly callers: readonly { readonly workloadIdentity: string; readonly identity: string; readonly requiredAt?: 'startup' | 'invocation' }[];
  }[];
  readonly migrations: readonly ApplicationLocalRuntimeMigration[];
  readonly graphDigest: string;
  readonly requirementsDigest: string;
  readonly contribution: { readonly nodes: readonly ApplicationDeploymentNode[] };
  readonly connections: readonly {
    readonly workloadIdentity: string;
    /** 'process', or the scope of the process group member this connection belongs to (its own variable and role). */
    readonly environmentScopeIdentity?: string;
    readonly implementationId: string;
    readonly connectionEnvName: string;
    /**
     * The tables this workload's own login role may use in this database,
     * inferred from its declared database consumers.
     */
    readonly tables: readonly ApplicationLocalWorkloadTableAccess[];
    /** Framework functions in `public` this role may execute, such as the runtime secret request functions. */
    readonly functions: readonly string[];
    /**
     * Stores of this connection that still create their schema at startup.
     * While any is listed, the workload keeps the shared runtime role for
     * this database, and readiness names each store.
     */
    readonly deferredStores: readonly string[];
  }[];
  readonly processes: readonly {
    readonly nodeId: string;
    readonly artifact: ApplicationRuntimeArtifact;
    readonly dependencyNodeIds: readonly string[];
    /**
     * Issuer-resolved non-secret environment declared by an external
     * runtime-only provider this workload references, or the literal callable
     * runtime environment of an in-process provider it references, or public settings of an owned S3 binding; never
     * Secret values, so never redacted from logs. Native provider-private
     * settings use privateFile delivery and are retained for file integrity.
     */
    readonly configuration?: readonly {
      readonly implementationId: string;
      readonly environmentName: string;
      readonly value: string;
      /** Native private settings hydrate from an owned file, never the child environment. */
      readonly delivery?: 'privateFile';
      readonly valueType?: 'string' | 'url' | 'integer' | 'boolean';
    }[];
    /** Metadata-only membership; actual source capabilities remain compiler/Root-owned. */
    readonly privateCredentials?: readonly {
      readonly implementationId: string; readonly runtimeDigest: string;
      readonly proofDigest: string; readonly aliases: readonly string[];
    }[];
    readonly props: {
      readonly executable: string;
      readonly args: readonly string[];
      readonly cwd: string;
      readonly configurationDigest: string;
      readonly environmentNames: readonly string[];
      readonly sensitiveEnvironmentNames: readonly string[];
      readonly healthUrl: string;
      readonly startupTimeoutMs: number;
      readonly shutdownTimeoutMs?: number;
      /** Values are privately hydrated from this process's exact environment. */
      readonly readinessChecks?: readonly { readonly url: string; readonly bearerEnvironmentName: string;
        readonly tokenFormat: 'literal' | 'workflow-callers' }[];
      /** Generated HTTP gateway can accept requests behind a stable loopback listener. */
      readonly listenerHandoff?: 'loopback-http';
      readonly sourceArtifact: { readonly path: string; readonly digest: string };
    };
  }[];
}
