import type { JsonObject } from '@archimancy/core';
import { digestApplicationDeploymentValue, sha256Hex } from './serialization.js';

export interface ApplicationPostgresDrizzleHistory extends JsonObject {
  readonly protocol: 'drizzle-orm/postgres-journal-v7';
  readonly owner: 'drizzle-orm/postgres@0.45.2';
  readonly journalDigest: string;
  readonly descriptorDigest: string;
  readonly entries: readonly {
    readonly key: string;
    readonly digest: string;
    readonly hash: string;
    readonly createdAt: number;
    readonly breakpoints: boolean;
  }[];
  readonly adoption: {
    readonly mode: 'explicit-exact-complete-prefix/v1';
    readonly headerTable: 'archimancy_migration_adoptions';
    readonly sourceTable: 'archimancy_migration_adoption_sources';
  };
}

export function digestApplicationPostgresDrizzleHistoryDescriptor(
  value: Pick<ApplicationPostgresDrizzleHistory, 'protocol' | 'owner' | 'journalDigest' | 'entries'>,
): string {
  return digestApplicationDeploymentValue({
    protocol: value.protocol,
    owner: value.owner,
    journalDigest: value.journalDigest,
    entries: value.entries,
  });
}

/** Exact PostgreSQL migration payload; connection admission and execution are provider-owned. */
export type ApplicationPostgresMigrationArtifact = JsonObject & {
  readonly schemaVersion: 'archimancy.postgresMigration/v1alpha1' | 'archimancy.postgresMigration/v1alpha2' | 'archimancy.postgresMigration/v1alpha3' | 'archimancy.postgresMigration/v1alpha4' | 'archimancy.postgresMigration/v1alpha5' | 'archimancy.postgresMigration/v1alpha6';
  readonly application: string;
  readonly databaseAuthority: {
    readonly providerNodeId: string;
    readonly authorityName: string;
    readonly implementationId: string;
    readonly configurationDigest: string;
    readonly runtimeAdapter: string;
  };
  readonly databaseConsumerNodeIds: readonly string[];
  readonly contentDigest: string;
  readonly frameworkDigest: string;
  readonly sqlDigest: string;
  /** Ordered source history entries in execution order; never sort at admission. */
  readonly sources: readonly { readonly key: string; readonly digest: string; readonly phase?: 'before-framework' | 'after-framework' }[];
  /** Exact external source ledger provenance. Present in retained v5/v6 artifacts. */
  readonly sourceHistory?: ApplicationPostgresDrizzleHistory;
  /** Separate durable adoption transaction; never folded into framework SQL. */
  readonly retainedExecution?: {
    readonly adoptionSqlDigest: string;
    readonly afterFrameworkSqlDigest?: string;
    /** v6 only: exact generated psql phase for each non-journaled before-framework source. */
    readonly supplementalSqlDigests?: Readonly<Record<string, string>>;
    /** v6 native source preparations, in the same index order used by emitted receipts. */
    readonly sourcePreparations?: Readonly<Record<string, readonly string[]>>;
    readonly reobserveBetweenPhases: true;
  };
  readonly history: { readonly lockScope: string; readonly receiptName: string };
  readonly execution: {
    readonly format: 'psql' | 'psql-and-native/v1' | 'psql-and-native-snapshot/v1' | 'drizzle-v7-then-psql/v1' | 'drizzle-v7-with-ordered-supplemental/v1';
    readonly onErrorStop: true;
    readonly transactionPolicy: 'drizzle-statement-breakpoints/v1' | 'drizzle-journal-v7-then-archimancy-framework/v1' | 'drizzle-journal-v7-with-supplemental-then-archimancy-framework/v1';
    readonly frameworkPlacement?: 'between-source-phases/v1' | 'before-native-recovery/v1' | 'after-adopted-source-history/v1';
    /** No completion of an ordinary schema phase permits source retirement. */
    readonly retirementPolicy?: 'withhold/v1' | 'source-row-after-correspondence/v1' | 'per-participant-after-correspondence/v1';
  };
  readonly nativeParticipant?: {
    readonly key: string;
    readonly operationId: string;
    readonly moduleDigest: string;
    readonly mappingDigest: string;
    readonly audience: string;
    readonly retirement?: { readonly policy: 'source-row-after-correspondence/v1' };
    readonly fact?: { readonly eventId: string; readonly idColumn: string; readonly recordedAtColumn: string;
      readonly bodyColumn: string; readonly bodyFormat: 'text/v1' | 'postgres-jsonb-text/v1'; readonly publicationDisposition: 'withheld/v1' };
    readonly source: { readonly key: string; readonly digest: string; readonly schema: string; readonly table: string; readonly identityColumn: string;
      readonly identity: string; readonly rowDigestFormat: 'postgres-jsonb-text/v1'; readonly rowDigest: string };
    readonly container: { readonly image: string; readonly sourceDigest: string; readonly contextPath: string;
      readonly dockerfilePath: string; readonly baseImage: string; readonly nodeImage: string;
      readonly entrypoint: string; readonly command: readonly string[] };
    readonly admission: {
      readonly token: { readonly nodeId: string; readonly name: string; readonly namespace: string; readonly key: string };
      readonly verification: { readonly nodeId: string; readonly name: string; readonly namespace: string; readonly key: string };
      readonly context: { readonly nodeId: string; readonly name: string; readonly namespace: string; readonly key: string };
    };
  };
  readonly nativeSnapshot?: {
    readonly key: string;
    readonly mappingDigest: string;
    readonly moduleDigest: string;
    readonly tables: readonly { readonly schema: string; readonly table: string; readonly identityColumn: string;
      readonly retirement?: { readonly policy: 'source-table-after-snapshot-correspondence/v1'; readonly ownerRole: string; readonly schemaDigest: string } }[];
    readonly nativeTables: readonly { readonly schema: string; readonly table: string }[];
    readonly participants: readonly Pick<NonNullable<ApplicationPostgresMigrationArtifact['nativeParticipant']>, 'key' | 'operationId' | 'audience' | 'source' | 'fact' | 'retirement'>[];
    readonly admission: NonNullable<ApplicationPostgresMigrationArtifact['nativeParticipant']>['admission'];
    readonly container: NonNullable<ApplicationPostgresMigrationArtifact['nativeParticipant']>['container'];
  };
};

/** Structural validation only; a matching digest is not migration authority. */
export function validateApplicationPostgresMigrationArtifact(value: unknown): readonly string[] {
  if (!record(value)) return ['POSTGRES_MIGRATION_ARTIFACT_INVALID'];
  const errors: string[] = [];
  const orderedPhases = value.schemaVersion === 'archimancy.postgresMigration/v1alpha2';
  const nativePhase = value.schemaVersion === 'archimancy.postgresMigration/v1alpha3';
  const snapshotPhase = value.schemaVersion === 'archimancy.postgresMigration/v1alpha4';
  const orderedSupplemental = value.schemaVersion === 'archimancy.postgresMigration/v1alpha6';
  const retainedDrizzle = value.schemaVersion === 'archimancy.postgresMigration/v1alpha5' || orderedSupplemental;
  if (!orderedPhases && !nativePhase && !snapshotPhase && !retainedDrizzle
    && value.schemaVersion !== 'archimancy.postgresMigration/v1alpha1') errors.push('POSTGRES_MIGRATION_SCHEMA_UNSUPPORTED');
  if (!nonempty(value.application)) errors.push('POSTGRES_MIGRATION_APPLICATION_INVALID');
  const authority = value.databaseAuthority;
  if (!record(authority) || !nonempty(authority.providerNodeId) || !nonempty(authority.authorityName)
    || !nonempty(authority.implementationId) || !digest(authority.configurationDigest)
    || !nonempty(authority.runtimeAdapter)) errors.push('POSTGRES_MIGRATION_AUTHORITY_INVALID');
  const consumers = value.databaseConsumerNodeIds;
  if (!Array.isArray(consumers) || consumers.length === 0 || consumers.some(id => !nonempty(id))
    || new Set(consumers).size !== consumers.length) errors.push('POSTGRES_MIGRATION_CONSUMERS_INVALID');
  if (!digest(value.contentDigest) || !digest(value.frameworkDigest) || !digest(value.sqlDigest)) errors.push('POSTGRES_MIGRATION_DIGEST_INVALID');
  const sources = value.sources;
  if (!Array.isArray(sources) || sources.length === 0
    || sources.some(source => !record(source) || !sourceKey(source.key) || !digest(source.digest))
    || new Set(sources.map(source => record(source) ? source.key : undefined)).size !== sources.length) {
    errors.push('POSTGRES_MIGRATION_SOURCES_INVALID');
  }
  const history = value.history;
  if (!record(history) || !nonempty(history.lockScope) || !nonempty(history.receiptName)) errors.push('POSTGRES_MIGRATION_HISTORY_INVALID');
  const execution = value.execution;
  const expectedFormat = snapshotPhase ? 'psql-and-native-snapshot/v1'
    : nativePhase ? 'psql-and-native/v1'
      : orderedSupplemental ? 'drizzle-v7-with-ordered-supplemental/v1'
        : retainedDrizzle ? 'drizzle-v7-then-psql/v1' : 'psql';
  const expectedTransactionPolicy = orderedSupplemental
    ? 'drizzle-journal-v7-with-supplemental-then-archimancy-framework/v1'
    : retainedDrizzle ? 'drizzle-journal-v7-then-archimancy-framework/v1'
    : 'drizzle-statement-breakpoints/v1';
  if (!record(execution) || execution.format !== expectedFormat || execution.onErrorStop !== true
    || execution.transactionPolicy !== expectedTransactionPolicy) errors.push('POSTGRES_MIGRATION_EXECUTION_INVALID');
  if (orderedPhases) {
    if (!record(execution) || execution.frameworkPlacement !== 'between-source-phases/v1') errors.push('POSTGRES_MIGRATION_PHASES_INVALID');
    if (!Array.isArray(sources) || !sources.some(source => record(source) && source.phase === 'before-framework')
      || !sources.some(source => record(source) && source.phase === 'after-framework')
      || sources.some(source => !record(source) || (source.phase !== 'before-framework' && source.phase !== 'after-framework'))
      || sources.some((source, index) => record(source) && source.phase === 'before-framework'
        && sources.slice(0, index).some(previous => record(previous) && previous.phase === 'after-framework'))
      || sources.some((source, index) => {
        const previous = sources[index - 1];
        return record(source) && record(previous) && source.phase === previous.phase
          && nonempty(source.key) && nonempty(previous.key) && sourceKeyOrder(previous.key, source.key) >= 0;
      })) {
      errors.push('POSTGRES_MIGRATION_PHASES_INVALID');
    } else {
      const before = sources.filter(source => source.phase === 'before-framework').map(({ key, digest }) => ({ key, digest }));
      const after = sources.filter(source => source.phase === 'after-framework').map(({ key, digest }) => ({ key, digest }));
      const afterDigest = `sha256:${sha256Hex(JSON.stringify({ phase: 'after-framework', application: after }))}`;
      const contentDigest = `sha256:${sha256Hex(JSON.stringify({ application: before, framework: value.frameworkDigest,
        afterFramework: { digest: afterDigest, sources: after } }))}`;
      if (value.contentDigest !== contentDigest) errors.push('POSTGRES_MIGRATION_PHASE_DIGEST_INVALID');
    }
  } else if (!nativePhase && !snapshotPhase && !retainedDrizzle && ((Array.isArray(sources) && sources.some(source => record(source) && source.phase !== undefined))
    || (record(execution) && execution.frameworkPlacement !== undefined))) {
    errors.push('POSTGRES_MIGRATION_PHASES_INVALID');
  }
  if (retainedDrizzle) {
    const sourceHistory = value.sourceHistory;
    const retainedExecution = value.retainedExecution;
    if (!isApplicationPostgresDrizzleHistory(sourceHistory)
      || !Array.isArray(sources) || sources.some(source => !record(source))
      || sourceHistory.descriptorDigest !== digestApplicationPostgresDrizzleHistoryDescriptor(sourceHistory)
      || !record(retainedExecution) || !onlyKeys(retainedExecution, orderedSupplemental
        ? ['adoptionSqlDigest', 'afterFrameworkSqlDigest', 'supplementalSqlDigests', 'sourcePreparations', 'reobserveBetweenPhases']
        : ['adoptionSqlDigest', 'afterFrameworkSqlDigest', 'reobserveBetweenPhases'])
      || !digest(retainedExecution.adoptionSqlDigest) || retainedExecution.reobserveBetweenPhases !== true
      || (retainedExecution.afterFrameworkSqlDigest !== undefined && !digest(retainedExecution.afterFrameworkSqlDigest))
      || !record(execution) || execution.frameworkPlacement !== 'after-adopted-source-history/v1') {
      errors.push('POSTGRES_MIGRATION_DRIZZLE_HISTORY_INVALID');
    } else {
      const application = sources.filter(source => source.phase !== 'after-framework')
        .map(source => ({ key: source.key, digest: source.digest }));
      const afterFramework = sources.filter(source => source.phase === 'after-framework')
        .map(source => ({ key: source.key, digest: source.digest }));
      const journalKeys = new Set(sourceHistory.entries.map(entry => entry.key));
      const journalApplication = orderedSupplemental ? application.filter(source => typeof source.key === 'string' && journalKeys.has(source.key)) : application;
      const supplemental = application.filter(source => typeof source.key !== 'string' || !journalKeys.has(source.key));
      const supplementalSqlDigests = retainedExecution.supplementalSqlDigests;
      const sourcePreparations = retainedExecution.sourcePreparations;
      const nativeSources = [...supplemental, ...afterFramework];
      if (sources.some(source => source.phase !== undefined && source.phase !== 'before-framework'
        && source.phase !== 'after-framework')
        || sourceHistory.entries.length !== journalApplication.length
        || sourceHistory.entries.some((entry, index) => entry.key !== journalApplication[index]?.key
          || entry.digest !== journalApplication[index]?.digest)
        || (afterFramework.length > 0) !== (retainedExecution.afterFrameworkSqlDigest !== undefined)) {
        errors.push('POSTGRES_MIGRATION_DRIZZLE_HISTORY_INVALID');
      }
      if (orderedSupplemental && (supplemental.length === 0
        || !record(supplementalSqlDigests)
        || Object.keys(supplementalSqlDigests).length !== supplemental.length
        || supplemental.some(source => typeof source.key !== 'string' || !digest(supplementalSqlDigests[source.key]))
        || !record(sourcePreparations) || Object.keys(sourcePreparations).length !== nativeSources.length
        || nativeSources.some(source => {
          if (typeof source.key !== 'string') return true;
          const preparations = sourcePreparations[source.key];
          return !Array.isArray(preparations) || preparations.some(value => !digest(value));
        })
        || application.some((source, index) => index > 0 && sourceKeyOrder(application[index - 1]?.key ?? '', source.key) >= 0)
        || sources.some((source, index) => source.phase !== 'before-framework' && source.phase !== 'after-framework'
          || (source.phase === 'before-framework' && sources.slice(0, index).some(previous => previous.phase === 'after-framework'))))) {
        errors.push('POSTGRES_MIGRATION_DRIZZLE_HISTORY_INVALID');
      }
      const history = {
        protocol: sourceHistory.protocol,
        owner: sourceHistory.owner,
        journalDigest: sourceHistory.journalDigest,
        descriptorDigest: sourceHistory.descriptorDigest,
        // v5/v6 content identity retains the released producer's explicit field
        // layout, not the insertion order of a parsed portable JSON object.
        // Preserve journal array order and every value; never sort the ledger.
        entries: sourceHistory.entries.map(({ key, digest, hash, createdAt, breakpoints }) => ({
          key, digest, hash, createdAt, breakpoints,
        })),
      };
      const afterDigest = afterFramework.length > 0
        ? `sha256:${sha256Hex(JSON.stringify({ phase: 'after-framework', application: afterFramework }))}`
        : undefined;
      const expectedContentDigest = `sha256:${sha256Hex(JSON.stringify({ application, framework: value.frameworkDigest, sourceHistory: history,
        ...(orderedSupplemental ? { sourceExecution: 'drizzle-v7-with-ordered-supplemental/v1' } : {}),
        ...(afterDigest ? { afterFramework: { digest: afterDigest, sources: afterFramework } } : {}) }))}`;
      if (value.contentDigest !== expectedContentDigest) errors.push('POSTGRES_MIGRATION_DRIZZLE_CONTENT_DIGEST_INVALID');
    }
  } else if (value.sourceHistory !== undefined || value.retainedExecution !== undefined) {
    errors.push('POSTGRES_MIGRATION_DRIZZLE_HISTORY_INVALID');
  }
  if (nativePhase) {
    const participant = value.nativeParticipant;
    const source = record(participant) ? participant.source : undefined;
    const container = record(participant) ? participant.container : undefined;
    const admission = record(participant) ? participant.admission : undefined;
    const reference = (value: unknown) => record(value) && onlyKeys(value, ['nodeId', 'name', 'namespace', 'key'])
      && nonempty(value.nodeId) && nonempty(value.name) && nonempty(value.namespace) && nonempty(value.key);
    const fact = record(participant) ? participant.fact : undefined;
    const retirement = record(participant) ? participant.retirement : undefined;
    const retirementValid = retirement === undefined || (record(retirement) && onlyKeys(retirement, ['policy'])
      && retirement.policy === 'source-row-after-correspondence/v1' && fact !== undefined);
    const factValid = fact === undefined || (record(fact)
      && onlyKeys(fact, ['eventId', 'idColumn', 'recordedAtColumn', 'bodyColumn', 'bodyFormat', 'publicationDisposition'])
      && nonempty(fact.eventId) && fact.publicationDisposition === 'withheld/v1'
      && (fact.bodyFormat === 'text/v1' || fact.bodyFormat === 'postgres-jsonb-text/v1')
      && [fact.idColumn, fact.recordedAtColumn, fact.bodyColumn].every(value => typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(value) && !value.startsWith('archimancy_')));
    if (!record(participant) || !nonempty(participant.key) || !nonempty(participant.operationId)
      || !participant.operationId.startsWith('archimancy://') || !nonempty(participant.audience)
      || !digest(participant.moduleDigest) || !digest(participant.mappingDigest)
      || !record(source) || !sourceKey(source.key) || !digest(source.digest) || !digest(source.rowDigest)
      || source.rowDigestFormat !== 'postgres-jsonb-text/v1' || !nonempty(source.identity)
      || ![source.schema, source.table, source.identityColumn].every(value => typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(value) && !value.startsWith('archimancy_'))
      || !Array.isArray(sources) || sources.some(value => !record(value) || value.phase !== undefined)
      || !sources.some(value => record(value) && record(source) && value.key === source.key && value.digest === source.digest)
      || !record(container) || !nonempty(container.image) || !digest(container.sourceDigest)
      || !nonempty(container.contextPath) || !nonempty(container.dockerfilePath) || !nonempty(container.entrypoint)
      || typeof container.baseImage !== 'string' || !/^postgres:17-alpine@sha256:[a-f0-9]{64}$/u.test(container.baseImage)
      || typeof container.nodeImage !== 'string' || !/^node:22-alpine@sha256:[a-f0-9]{64}$/u.test(container.nodeImage)
      || !Array.isArray(container.command) || container.command.length === 0 || container.command.some(value => !nonempty(value))
      || !record(admission) || !reference(admission.token) || !reference(admission.verification) || !reference(admission.context)
      || !record(admission.token) || !nonempty(admission.token.nodeId)
      || !record(admission.verification) || !nonempty(admission.verification.nodeId)
      || !record(admission.context) || !nonempty(admission.context.nodeId)
      || !record(execution) || execution.frameworkPlacement !== 'before-native-recovery/v1'
      || execution.retirementPolicy !== (record(retirement) ? retirement.policy : 'withhold/v1')) {
      errors.push('POSTGRES_MIGRATION_NATIVE_PARTICIPANT_INVALID');
    } else if (!factValid || !retirementValid
      || !onlyKeys(participant, ['key', 'operationId', 'moduleDigest', 'mappingDigest', 'audience', 'source', 'container', 'admission', 'fact', 'retirement'])
      || !onlyKeys(source, ['key', 'digest', 'schema', 'table', 'identityColumn', 'identity', 'rowDigestFormat', 'rowDigest'])
      || !onlyKeys(container, ['image', 'sourceDigest', 'contextPath', 'dockerfilePath', 'baseImage', 'nodeImage', 'entrypoint', 'command'])
      || !onlyKeys(admission, ['token', 'verification', 'context'])
      || !onlyKeys(execution, ['format', 'onErrorStop', 'transactionPolicy', 'frameworkPlacement', 'retirementPolicy'])) {
      errors.push('POSTGRES_MIGRATION_NATIVE_PARTICIPANT_INVALID');
    } else {
      const content = { application: sources.map(value => ({ key: value.key, digest: value.digest })), framework: value.frameworkDigest,
        databaseAuthority: value.databaseAuthority,
        recovery: { key: participant.key, mappingDigest: participant.mappingDigest, operationId: participant.operationId,
          audience: participant.audience, source: participant.source, admission: participant.admission,
          ...(fact === undefined ? {} : { fact }), ...(retirement === undefined ? {} : { retirement }) } };
      if (value.contentDigest !== `sha256:${sha256Hex(JSON.stringify(content))}`) errors.push('POSTGRES_MIGRATION_NATIVE_CONTENT_DIGEST_INVALID');
    }
  } else if (value.nativeParticipant !== undefined || (!snapshotPhase && record(execution) && execution.retirementPolicy !== undefined)) {
    errors.push('POSTGRES_MIGRATION_NATIVE_PARTICIPANT_INVALID');
  }
  if (snapshotPhase) {
    const snapshot = value.nativeSnapshot;
    if (!record(snapshot) || !onlyKeys(snapshot, ['key', 'mappingDigest', 'moduleDigest', 'tables', 'nativeTables', 'participants', 'admission', 'container'])
      || !nonempty(snapshot.key) || !digest(snapshot.mappingDigest) || !digest(snapshot.moduleDigest)
      || !Array.isArray(snapshot.tables) || snapshot.tables.length < 1 || snapshot.tables.length > 128
      || snapshot.tables.some(table => !record(table) || !onlyKeys(table, ['schema', 'table', 'identityColumn', 'retirement'])
        || ![table.schema, table.table, table.identityColumn].every(sqlIdentifier)
        || (table.retirement !== undefined && (!record(table.retirement) || !onlyKeys(table.retirement, ['policy', 'ownerRole', 'schemaDigest'])
          || table.retirement.policy !== 'source-table-after-snapshot-correspondence/v1' || !nonempty(table.retirement.ownerRole) || !digest(table.retirement.schemaDigest)
          || String(table.schema).startsWith('pg_') || table.schema === 'information_schema' || String(table.table).startsWith('pg_')
          || !Array.isArray(snapshot.nativeTables) || snapshot.nativeTables.some(native => record(native) && native.schema === table.schema && native.table === table.table))))
      || new Set(snapshot.tables.map(table => record(table) ? JSON.stringify([table.schema, table.table]) : '')).size !== snapshot.tables.length
      || !Array.isArray(snapshot.nativeTables) || snapshot.nativeTables.length > 1024
      || snapshot.nativeTables.some(table => !record(table) || !onlyKeys(table, ['schema', 'table']) || ![table.schema, table.table].every(sqlIdentifier))
      || new Set(snapshot.nativeTables.map(table => record(table) ? JSON.stringify([table.schema, table.table]) : '')).size !== snapshot.nativeTables.length
      || !Array.isArray(snapshot.participants) || snapshot.participants.length < 1 || snapshot.participants.length > 128
      || new Set(snapshot.participants.map(participant => record(participant) ? participant.key : undefined)).size !== snapshot.participants.length
      || new Set(snapshot.participants.map(participant => record(participant) && record(participant.source)
        ? JSON.stringify([participant.source.schema, participant.source.table, participant.source.identity]) : '')).size !== snapshot.participants.length
      || !Array.isArray(sources) || sources.some(source => !record(source) || source.phase !== undefined)
      || snapshot.participants.some(participant => {
        if (!record(participant) || !onlyKeys(participant, ['key', 'operationId', 'audience', 'source', 'fact', 'retirement'])
          || !nonempty(participant.key) || !nonempty(participant.operationId) || !participant.operationId.startsWith('archimancy://') || !nonempty(participant.audience)) return true;
        const source = participant.source;
        if (!record(source) || !onlyKeys(source, ['key', 'digest', 'schema', 'table', 'identityColumn', 'identity', 'rowDigestFormat', 'rowDigest'])
          || !sourceKey(source.key) || !digest(source.digest) || !digest(source.rowDigest) || !nonempty(source.identity)
          || source.rowDigestFormat !== 'postgres-jsonb-text/v1' || ![source.schema, source.table, source.identityColumn].every(sqlIdentifier)
          || !Array.isArray(snapshot.tables) || !snapshot.tables.some(table => record(table) && table.schema === source.schema && table.table === source.table && table.identityColumn === source.identityColumn)
          || !sources.some(history => record(history) && history.key === source.key && history.digest === source.digest)
          || snapshot.tables.some(table => record(table) && table.retirement !== undefined && table.schema === source.schema && table.table === source.table && participant.retirement === undefined)) return true;
        const fact = participant.fact;
        const retirement = participant.retirement;
        return (fact !== undefined && (!record(fact) || !onlyKeys(fact, ['eventId', 'idColumn', 'recordedAtColumn', 'bodyColumn', 'bodyFormat', 'publicationDisposition'])
          || !nonempty(fact.eventId) || fact.publicationDisposition !== 'withheld/v1'
          || !['text/v1', 'postgres-jsonb-text/v1'].includes(String(fact.bodyFormat))
          || ![fact.idColumn, fact.recordedAtColumn, fact.bodyColumn].every(sqlIdentifier)))
          || (retirement !== undefined && (!record(retirement) || !onlyKeys(retirement, ['policy']) || retirement.policy !== 'source-row-after-correspondence/v1'));
      })
      || !record(snapshot.admission) || !onlyKeys(snapshot.admission, ['token', 'verification', 'context'])
      || [snapshot.admission.token, snapshot.admission.verification, snapshot.admission.context].some(reference => !record(reference)
        || !onlyKeys(reference, ['nodeId', 'name', 'namespace', 'key']) || ![reference.nodeId, reference.name, reference.namespace, reference.key].every(nonempty))
      || !record(snapshot.container) || !onlyKeys(snapshot.container, ['image', 'sourceDigest', 'contextPath', 'dockerfilePath', 'baseImage', 'nodeImage', 'entrypoint', 'command'])
      || ![snapshot.container.image, snapshot.container.contextPath, snapshot.container.dockerfilePath, snapshot.container.entrypoint].every(nonempty)
      || !digest(snapshot.container.sourceDigest)
      || typeof snapshot.container.baseImage !== 'string' || !/^postgres:17-alpine@sha256:[a-f0-9]{64}$/u.test(snapshot.container.baseImage)
      || typeof snapshot.container.nodeImage !== 'string' || !/^node:22-alpine@sha256:[a-f0-9]{64}$/u.test(snapshot.container.nodeImage)
      || !Array.isArray(snapshot.container.command) || !snapshot.container.command.length || !snapshot.container.command.every(nonempty)
      || !record(execution) || !onlyKeys(execution, ['format', 'onErrorStop', 'transactionPolicy', 'frameworkPlacement', 'retirementPolicy'])
      || execution.frameworkPlacement !== 'before-native-recovery/v1' || execution.retirementPolicy !== 'per-participant-after-correspondence/v1') {
      errors.push('POSTGRES_MIGRATION_SNAPSHOT_INVALID');
    } else {
      const content = { application: sources.map(source => ({ key: source.key, digest: source.digest })), framework: value.frameworkDigest,
        databaseAuthority: value.databaseAuthority, recovery: { key: snapshot.key, mappingDigest: snapshot.mappingDigest,
          tables: snapshot.tables, nativeTables: snapshot.nativeTables, participants: snapshot.participants, admission: snapshot.admission } };
      if (value.contentDigest !== `sha256:${sha256Hex(JSON.stringify(content))}`) errors.push('POSTGRES_MIGRATION_SNAPSHOT_CONTENT_DIGEST_INVALID');
    }
  } else if (value.nativeSnapshot !== undefined) errors.push('POSTGRES_MIGRATION_SNAPSHOT_INVALID');
  if (record(history) && record(authority) && history.lockScope !== `${value.application}:${authority.authorityName}`) errors.push('POSTGRES_MIGRATION_LOCK_SCOPE_INVALID');
  return errors;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function sqlIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(value) && !value.startsWith('archimancy_');
}
function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every(key => keys.includes(key));
}
function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
function digest(value: unknown): boolean {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value);
}
function sourceKey(value: unknown): boolean {
  return nonempty(value) && !value.startsWith('/') && !value.includes('\\')
    && !value.includes('\0') && value.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..');
}

function isApplicationPostgresDrizzleHistory(value: unknown): value is ApplicationPostgresDrizzleHistory {
  if (!record(value) || !onlyKeys(value, ['protocol', 'owner', 'journalDigest', 'descriptorDigest', 'entries', 'adoption'])
    || value.protocol !== 'drizzle-orm/postgres-journal-v7'
    || value.owner !== 'drizzle-orm/postgres@0.45.2'
    || !digest(value.journalDigest) || !digest(value.descriptorDigest)
    || !Array.isArray(value.entries) || value.entries.length === 0
    || !record(value.adoption) || !onlyKeys(value.adoption, ['mode', 'headerTable', 'sourceTable'])
    || value.adoption.mode !== 'explicit-exact-complete-prefix/v1'
    || value.adoption.headerTable !== 'archimancy_migration_adoptions'
    || value.adoption.sourceTable !== 'archimancy_migration_adoption_sources') return false;
  let previous = -1;
  for (const entry of value.entries) {
    if (!record(entry) || !onlyKeys(entry, ['key', 'digest', 'hash', 'createdAt', 'breakpoints'])
      || !sourceKey(entry.key) || !digest(entry.digest)
      || typeof entry.hash !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.hash)
      || !Number.isSafeInteger(entry.createdAt) || Number(entry.createdAt) < 0
      || typeof entry.breakpoints !== 'boolean' || Number(entry.createdAt) <= previous) return false;
    previous = Number(entry.createdAt);
  }
  return true;
}

// Match the existing loader's sorted directory traversal, not a flattened sort
// that would reorder ordinary files when a directory and SQL file share a prefix.
function sourceKeyOrder(left: string, right: string): number {
  const leftParts = left.split('/'); const rightParts = right.split('/');
  for (let index = 0; index < Math.min(leftParts.length, rightParts.length); index++) {
    const order = (leftParts[index] ?? '').localeCompare(rightParts[index] ?? '');
    if (order !== 0) return order;
  }
  return leftParts.length - rightParts.length;
}

/** Canonical JSON v1/SHA-256 of the complete versioned contract, preserving array order. */
/**
 * Whether the deploy itself converges this migration against the database
 * (a retained Drizzle history), rather than a workload or a cluster Job.
 */
export function isApplicationRetainedPostgresMigration(value: { readonly schemaVersion?: unknown } | undefined): boolean {
  return value?.schemaVersion === 'archimancy.postgresMigration/v1alpha5'
    || value?.schemaVersion === 'archimancy.postgresMigration/v1alpha6';
}

export function digestApplicationPostgresMigrationArtifact(value: ApplicationPostgresMigrationArtifact): string {
  if (validateApplicationPostgresMigrationArtifact(value).length > 0) throw new Error('POSTGRES_MIGRATION_ARTIFACT_INVALID');
  return digestApplicationDeploymentValue(value);
}
