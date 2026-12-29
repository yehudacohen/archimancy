export type { ApplicationDestinationScopeExecution, ResolvedApplicationDestinationScope } from './application-destination-scope-runtime.js';
export { createApplicationDestinationScopeAdmissionRuntime } from './application-destination-scope-runtime.js';
export { runApplicationModelBeforeCommit } from './application-model-policy.js';
export type { ApplicationCommandDeliveryOptions, ApplicationCommandDeliveryOutcome } from './application-command-delivery.js';
export { applicationCommandRetryDelay, executeApplicationCommandDelivery, validateApplicationCommandProcessorBindings } from './application-command-delivery.js';
export type { ApplicationEventConsumerBinding, ApplicationEventLogConsumerLag, ApplicationEventLogPublisher, ApplicationMessageChannel, EventLogPublishAcknowledgement, RunningApplicationEventConsumer } from './event-log-runtime.js';
export type {
  ApplicationCommandTerminalFailure,
  PostgresModelCommandExecution,
  PostgresModelCommandMessage,
  PostgresModelCommandResult,
  PostgresModelCommandResultWithoutSnapshot,
  PostgresModelCommandResultWithSnapshot,
  PostgresModelCommandTerminalFailureExecution,
} from './model-command-postgres-runtime.js';
export { assertCommandEffectAllowed, canonicalApplicationCommandKey, closePostgresModelCommandRuntime, DurableCommandRejectedError, executePostgresModelCommand, isDurableCommandRejectedError, recordPostgresModelCommandTerminalFailure } from './model-command-postgres-runtime.js';
export type { ApplicationDatabaseRefusal, ApplicationDatabaseRefusalReason } from './postgres-error-classification.js';
export { ApplicationDatabaseRefusedError, applicationDatabaseRefusal } from './postgres-error-classification.js';
export type { ApplicationPostgresMigrationCoverage, ApplicationPostgresMigrationPhase } from './postgres-migration-execution.js';
export { executeApplicationPostgresMigrationPhase } from './postgres-migration-execution.js';
export type { AdaptiveIdlePoller, IdlePollBackoffOptions, PostgresNotifyWakeupHandle, PostgresNotifyWakeupOptions } from './idle-poll-backoff.js';
export {
  ARCHIMANCY_PG_NOTIFY_MODEL_CHANGES_CHANNEL,
  ARCHIMANCY_PG_NOTIFY_OUTBOX_CHANNEL,
  ARCHIMANCY_PG_NOTIFY_PUBLIC_STREAM_CHANNEL,
  computeIdlePollDelayMs,
  createAdaptiveIdlePoller,
  subscribePostgresNotifyWakeup,
} from './idle-poll-backoff.js';
export type { CommandBookkeepingMaintenanceOptions, CommandBookkeepingMaintenanceResult, EventOutboxRelayOptions, EventOutboxRelayResult, BoundedModelChangesCompactionOptions, ModelChangesCompactionOptions, ModelChangesCompactionResult, PostgresEventOutboxCausation, PostgresModelHistoryEntry, PostgresModelHistoryOptions, PostgresEventOutboxCausationRequest, PostgresOutboxLag } from './postgres-outbox-runtime.js';
export { applicationEventOutboxEnvelopeSql, applicationEventOutboxPayloadSql, applicationEventOutboxSourceSql, resolveApplicationCommandBookkeepingRetentionFromEnv } from '@archimancy/operations';
export { positionApplicationModelChanges } from './model-change-log.js';
export { compactPostgresModelChanges, compactPostgresModelChangesToFrontier, maintainPostgresCommandBookkeeping, observePostgresEventOutboxCausation, observePostgresOutboxLag, pruneRetiredPostgresStreamProcessorCheckpoints, readPostgresModelHistory, relayPostgresCommandOutbox, relayPostgresEventOutbox } from './postgres-outbox-runtime.js';
export type { DeclaredPostgresSearchIndex, PruneRetiredPostgresSearchIndexesOptions, PruneRetiredPostgresSearchIndexesResult } from './search-runtime-postgres.js';
export { pruneRetiredPostgresSearchIndexes } from './search-runtime-postgres.js';
export type { ArchivePostgresBookkeepingOptions, ArchivePostgresBookkeepingResult, ArchivedBookkeepingPartitionResult, BookkeepingArchivePartReceipt, BookkeepingArchivePartitionManifest, PostgresBookkeepingArchiveSink, ResolvedBookkeepingArchiveTarget } from './postgres-bookkeeping-archive.js';
export { archivePostgresCommandBookkeepingPartitions, bookkeepingArchiveFormatJsonlGzip, createLocalDirectoryBookkeepingArchiveSink, createS3BookkeepingArchiveSink, resolveBookkeepingArchiveFromEnvironment } from './postgres-bookkeeping-archive.js';

import type { ApplicationAuthorizationReceipt } from '@archimancy/core';
import type { ApplicationModelCommandDeliveryOptions } from './application-models.js';
import type { ApplicationCommandTerminalFailure } from './model-command-postgres-runtime.js';

export interface ApplicationCommandProcessorBinding {
  readonly bindingId: string;
  readonly contract: { readonly name: string; readonly version: string };
  execute(input: object, delivery: ApplicationModelCommandDeliveryOptions): Promise<unknown>;
  revalidateAuthorization?(
    receipt: ApplicationAuthorizationReceipt,
    boundary: 'execution',
    delivery: ApplicationModelCommandDeliveryOptions,
  ): Promise<{ readonly allowed: true } | { readonly allowed: false; readonly code: string; readonly message: string }>;
  releaseAuthorization?(receipt: ApplicationAuthorizationReceipt, envelopeId: string): Promise<void>;
  recordTerminalFailure?(input: object, delivery: ApplicationModelCommandDeliveryOptions, failure: ApplicationCommandTerminalFailure): Promise<void>;
}

export interface RunningApplicationCommandProcessor {
  readonly closed: Promise<void>;
  drain(): Promise<void>;
}
