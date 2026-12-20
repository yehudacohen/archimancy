import type { ApplicationPostgresMigrationArtifact } from './postgres-migration-artifact.js';
import { validateApplicationPostgresMigrationArtifact } from './postgres-migration-artifact.js';

export interface ApplicationPostgresRetainedMigrationObservation {
  readonly drizzleLedger: readonly { readonly hash: string; readonly createdAt: number }[];
  readonly adoption?: {
    readonly descriptorDigest: string;
    readonly entries: readonly {
      readonly key: string;
      readonly digest: string;
      readonly hash: string;
      readonly createdAt: number;
    }[];
  };
  readonly archimancyHistory: readonly {
    readonly migrationKind: string;
    readonly migrationKey: string | null;
    readonly digest: string;
    readonly sourceKey?: string | null;
    readonly sourceDigest?: string | null;
  }[];
}

export type ApplicationPostgresRetainedMigrationPlan =
  | {
      readonly status: 'action-required';
      readonly action: 'apply-drizzle-pending';
      readonly descriptorDigest: string;
      readonly appliedPrefixLength: number;
      readonly pendingKeys: readonly string[];
      /** v6 only: stop the real Drizzle owner before the next supplemental dependency. */
      readonly untilPrefixLength?: number;
    }
  | {
      readonly status: 'action-required';
      readonly action: 'apply-source-supplemental';
      readonly descriptorDigest: string;
      readonly key: string;
      readonly sqlDigest: string;
    }
  | {
      readonly status: 'action-required';
      readonly action: 'record-exact-adoption';
      readonly descriptorDigest: string;
      readonly sqlDigest: string;
      readonly entries: readonly {
        readonly key: string;
        readonly digest: string;
        readonly hash: string;
        readonly createdAt: number;
      }[];
    }
  | {
      readonly status: 'action-required';
      readonly action: 'apply-archimancy-framework';
      readonly descriptorDigest: string;
      readonly frameworkDigest: string;
      readonly sqlDigest: string;
    }
  | {
      readonly status: 'action-required';
      readonly action: 'apply-after-framework';
      readonly descriptorDigest: string;
      readonly sqlDigest: string;
      readonly pendingKeys: readonly string[];
    }
  | {
      readonly status: 'ready';
      readonly descriptorDigest: string;
      readonly frameworkDigest: string;
    };

export class ApplicationPostgresRetainedMigrationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'ApplicationPostgresRetainedMigrationError';
  }
}

/**
 * Pure fail-closed reconciliation for a retained Drizzle ledger. It grants no
 * database authority and performs no effects. Providers execute at most the
 * returned phase, then must observe and plan again before the next phase.
 */
export function planApplicationPostgresRetainedMigration(
  artifact: ApplicationPostgresMigrationArtifact,
  observation: ApplicationPostgresRetainedMigrationObservation,
): ApplicationPostgresRetainedMigrationPlan {
  if ((artifact.schemaVersion !== 'archimancy.postgresMigration/v1alpha5'
      && artifact.schemaVersion !== 'archimancy.postgresMigration/v1alpha6')
    || validateApplicationPostgresMigrationArtifact(artifact).length > 0
    || !artifact.sourceHistory) {
    throw new ApplicationPostgresRetainedMigrationError(
      'POSTGRES_RETAINED_MIGRATION_ARTIFACT_INVALID',
      'Retained migration planning requires an exact versioned Drizzle history artifact.',
    );
  }
  const history = artifact.sourceHistory;
  const orderedSupplemental = artifact.schemaVersion === 'archimancy.postgresMigration/v1alpha6';
  if (!Array.isArray(observation.drizzleLedger)
    || observation.drizzleLedger.length > history.entries.length) {
    throw new ApplicationPostgresRetainedMigrationError(
      'POSTGRES_RETAINED_DRIZZLE_LEDGER_INVALID',
      'Observed Drizzle history is not a prefix of the admitted source history.',
    );
  }
  for (const [index, observed] of observation.drizzleLedger.entries()) {
    const expected = history.entries[index];
    if (!expected || observed.hash !== expected.hash || observed.createdAt !== expected.createdAt) {
      throw new ApplicationPostgresRetainedMigrationError(
        'POSTGRES_RETAINED_DRIZZLE_LEDGER_INVALID',
        'Observed Drizzle history is changed, reordered, partial, or forged.',
      );
    }
  }
  const frameworkRows = observation.archimancyHistory.filter(row => row.migrationKind === 'framework');
  const sourceRows = observation.archimancyHistory.filter(row => row.migrationKind === 'application');
  const preparationRows = observation.archimancyHistory.filter(row => row.migrationKind === 'application-preparation');
  const foreignRows = observation.archimancyHistory.filter(row => !['framework', 'application', 'application-preparation'].includes(row.migrationKind));
  const afterSources = artifact.sources.filter(source => source.phase === 'after-framework');
  const journalKeys = new Set(history.entries.map(source => source.key));
  const beforeSupplemental = orderedSupplemental
    ? artifact.sources.filter(source => source.phase === 'before-framework' && !journalKeys.has(source.key)) : [];
  const nativeSources = [...beforeSupplemental, ...afterSources];
  if (foreignRows.length > 0
    || sourceRows.some(row => !nativeSources.some(source => source.key === row.migrationKey
      && source.digest === row.digest))
    || new Set(sourceRows.map(row => row.migrationKey)).size !== sourceRows.length
    || preparationRows.some(row => !nativeSources.some(source => source.key === row.sourceKey
      && source.digest === row.sourceDigest))) {
    throw new ApplicationPostgresRetainedMigrationError(
      'POSTGRES_RETAINED_NATIVE_HISTORY_UNKNOWN',
      'Archimancy migration history contains unknown or incompatible entries.',
    );
  }
  const frameworkHead = appliedFrameworkHead(frameworkRows, artifact.frameworkDigest);
  const adoption = observation.adoption;
  if (adoption !== undefined) validateAdoptedHistoryPrefix(history, observation.drizzleLedger.length, adoption);
  if (orderedSupplemental) validateOrderedSourceHistory(artifact, observation, sourceRows, preparationRows);
  if (adoption === undefined) {
    if (frameworkRows.length > 0 || (!orderedSupplemental && (sourceRows.length > 0 || preparationRows.length > 0))
      || sourceRows.some(row => afterSources.some(source => source.key === row.migrationKey))
      || preparationRows.some(row => afterSources.some(source => source.key === row.sourceKey))) {
      throw new ApplicationPostgresRetainedMigrationError(
        'POSTGRES_RETAINED_ADOPTION_MISSING',
        'Framework or afterFramework history cannot precede exact retained-source adoption.',
      );
    }
  }
  // Before-framework sources converge first, in declared order. After an
  // adoption the same rule admits sources appended by a later release.
  const pendingBefore = nextBeforeFrameworkPhase(artifact, observation.drizzleLedger.length, sourceRows);
  if (pendingBefore) return pendingBefore;
  if (adoption === undefined || adoption.entries.length < history.entries.length) {
    // Record the complete history, or advance an exact adopted prefix to it.
    return Object.freeze({
      status: 'action-required',
      action: 'record-exact-adoption',
      descriptorDigest: history.descriptorDigest,
      sqlDigest: artifact.retainedExecution?.adoptionSqlDigest ?? '',
      entries: Object.freeze(history.entries.map(entry => Object.freeze({
        key: entry.key,
        digest: entry.digest,
        hash: entry.hash,
        createdAt: entry.createdAt,
      }))),
    });
  }
  if (frameworkRows.length === 0) {
    if ((!orderedSupplemental && (sourceRows.length > 0 || preparationRows.length > 0))
      || sourceRows.some(row => afterSources.some(source => source.key === row.migrationKey))
      || preparationRows.some(row => afterSources.some(source => source.key === row.sourceKey))) {
      throw new ApplicationPostgresRetainedMigrationError(
        'POSTGRES_RETAINED_NATIVE_HISTORY_UNKNOWN',
        'afterFramework history cannot precede framework history.',
      );
    }
    return Object.freeze({
      status: 'action-required',
      action: 'apply-archimancy-framework',
      descriptorDigest: history.descriptorDigest,
      frameworkDigest: artifact.frameworkDigest,
      sqlDigest: artifact.sqlDigest,
    });
  }
  if (frameworkHead !== artifact.frameworkDigest) {
    // A released framework moves forward: its SQL converges the earlier framework
    // schema, and its receipt records the digest it moved from.
    return Object.freeze({
      status: 'action-required',
      action: 'apply-archimancy-framework',
      descriptorDigest: history.descriptorDigest,
      frameworkDigest: artifact.frameworkDigest,
      sqlDigest: artifact.sqlDigest,
    });
  }
  if (sourceRows.filter(row => afterSources.some(source => source.key === row.migrationKey)).length < afterSources.length) {
    return Object.freeze({
      status: 'action-required',
      action: 'apply-after-framework',
      descriptorDigest: history.descriptorDigest,
      sqlDigest: artifact.retainedExecution?.afterFrameworkSqlDigest ?? '',
      pendingKeys: Object.freeze(afterSources.filter(source =>
        !sourceRows.some(row => row.migrationKey === source.key)).map(source => source.key)),
    });
  }
  return Object.freeze({
    status: 'ready',
    descriptorDigest: history.descriptorDigest,
    frameworkDigest: artifact.frameworkDigest,
  });
}

function validateOrderedSourceHistory(
  artifact: ApplicationPostgresMigrationArtifact,
  observation: ApplicationPostgresRetainedMigrationObservation,
  rows: ApplicationPostgresRetainedMigrationObservation['archimancyHistory'],
  preparations: ApplicationPostgresRetainedMigrationObservation['archimancyHistory'],
): void {
  const history = artifact.sourceHistory;
  if (!history) throw new ApplicationPostgresRetainedMigrationError('POSTGRES_RETAINED_MIGRATION_ARTIFACT_INVALID', 'Missing genuine journal history.');
  const journalKeys = new Set(history.entries.map(source => source.key));
  const complete = new Set([
    ...history.entries.slice(0, observation.drizzleLedger.length).map(source => source.key),
    ...rows.map(row => row.migrationKey),
  ]);
  // Completion must be a prefix of each phase's declared source order (afterFramework
  // history cannot precede an adoption, which marks the boundary between releases).
  // One crossing is forward: a journal entry beyond the recorded adoption is appended
  // by the genuine journal itself, so it may sort before native sources completed by
  // an earlier release. Each kind still only appends: a pending native source never
  // precedes a completed source of its phase, and the ledger is an exact journal prefix.
  const adopted = observation.adoption !== undefined;
  let firstPending: string | undefined;
  for (const phase of ['before-framework', 'after-framework'] as const) {
    let pending = false;
    let appendedJournalOnly = true;
    for (const source of artifact.sources.filter(candidate => candidate.phase === phase)) {
      if (!complete.has(source.key)) {
        pending = true;
        firstPending ??= source.key;
        if (!adopted || !journalKeys.has(source.key)) appendedJournalOnly = false;
      } else if (pending && (!appendedJournalOnly || journalKeys.has(source.key))) {
        throw new ApplicationPostgresRetainedMigrationError('POSTGRES_RETAINED_SOURCE_ORDER_INVALID',
          'Observed journal/supplemental completion crosses an unapplied source dependency.');
      }
    }
  }
  const indices = new Map<string, Set<number>>();
  for (const row of preparations) {
    let key: unknown;
    try { key = JSON.parse(row.migrationKey ?? ''); }
    catch { throw new ApplicationPostgresRetainedMigrationError('POSTGRES_RETAINED_NATIVE_HISTORY_UNKNOWN', 'Malformed source preparation identity.'); }
    const expected = row.sourceKey ? artifact.retainedExecution?.sourcePreparations?.[row.sourceKey] : undefined;
    if (!row.sourceKey || journalKeys.has(row.sourceKey) || !Array.isArray(key) || key.length !== 2
      || key[0] !== row.sourceKey || !Number.isSafeInteger(key[1]) || key[1] < 0
      || JSON.stringify(key) !== row.migrationKey || expected?.[key[1]] !== row.digest
      || (!complete.has(row.sourceKey) && row.sourceKey !== firstPending)) {
      throw new ApplicationPostgresRetainedMigrationError('POSTGRES_RETAINED_NATIVE_HISTORY_UNKNOWN',
        'Source preparation is unknown, changed, or precedes its dependencies.');
    }
    const seen = indices.get(row.sourceKey) ?? new Set<number>();
    if (seen.has(key[1])) throw new ApplicationPostgresRetainedMigrationError('POSTGRES_RETAINED_NATIVE_HISTORY_UNKNOWN', 'Duplicated source preparation.');
    seen.add(key[1]); indices.set(row.sourceKey, seen);
  }
  for (const seen of indices.values()) {
    if ([...seen].sort((left, right) => left - right).some((value, index) => value !== index)) {
      throw new ApplicationPostgresRetainedMigrationError('POSTGRES_RETAINED_NATIVE_HISTORY_UNKNOWN', 'Source preparation prefix is incomplete.');
    }
  }
  for (const row of rows) {
    if (!row.migrationKey) continue;
    const expected = artifact.retainedExecution?.sourcePreparations?.[row.migrationKey] ?? [];
    if ((indices.get(row.migrationKey)?.size ?? 0) !== expected.length) {
      throw new ApplicationPostgresRetainedMigrationError('POSTGRES_RETAINED_NATIVE_HISTORY_UNKNOWN',
        'Completed native source has missing preparation custody.');
    }
  }
}

function validateAdoptedHistoryPrefix(
  history: NonNullable<ApplicationPostgresMigrationArtifact['sourceHistory']>,
  ledgerLength: number,
  adoption: NonNullable<ApplicationPostgresRetainedMigrationObservation['adoption']>,
): void {
  const complete = adoption.entries.length === history.entries.length;
  if (adoption.entries.length === 0
    || adoption.entries.length > ledgerLength
    || (complete ? adoption.descriptorDigest !== history.descriptorDigest : adoption.descriptorDigest === history.descriptorDigest)
    || adoption.entries.some((entry, index) => {
      const expected = history.entries[index];
      return !expected || entry.key !== expected.key || entry.digest !== expected.digest
        || entry.hash !== expected.hash || entry.createdAt !== expected.createdAt;
    })) {
    throw new ApplicationPostgresRetainedMigrationError(
      'POSTGRES_RETAINED_ADOPTION_INVALID',
      'Retained-source adoption is not an exact prefix of the authoritative Drizzle ledger.',
    );
  }
}

/** The next before-framework phase in declared order, or none when all are complete. */
function nextBeforeFrameworkPhase(
  artifact: ApplicationPostgresMigrationArtifact,
  ledgerLength: number,
  rows: ApplicationPostgresRetainedMigrationObservation['archimancyHistory'],
): ApplicationPostgresRetainedMigrationPlan | undefined {
  const history = artifact.sourceHistory;
  if (!history) throw new ApplicationPostgresRetainedMigrationError('POSTGRES_RETAINED_MIGRATION_ARTIFACT_INVALID', 'Missing genuine journal history.');
  if (artifact.schemaVersion !== 'archimancy.postgresMigration/v1alpha6') {
    return ledgerLength < history.entries.length ? Object.freeze({
      status: 'action-required',
      action: 'apply-drizzle-pending',
      descriptorDigest: history.descriptorDigest,
      appliedPrefixLength: ledgerLength,
      pendingKeys: Object.freeze(history.entries.slice(ledgerLength).map(entry => entry.key)),
    }) : undefined;
  }
  const journalKeys = new Set(history.entries.map(source => source.key));
  const before = artifact.sources.filter(source => source.phase === 'before-framework');
  const completeJournal = new Set(history.entries.slice(0, ledgerLength).map(source => source.key));
  const completeNative = new Set(rows.map(row => row.migrationKey));
  const next = before.find(source => journalKeys.has(source.key) ? !completeJournal.has(source.key) : !completeNative.has(source.key));
  if (!next) return undefined;
  if (!journalKeys.has(next.key)) return Object.freeze({ status: 'action-required', action: 'apply-source-supplemental',
    descriptorDigest: history.descriptorDigest, key: next.key,
    sqlDigest: artifact.retainedExecution?.supplementalSqlDigests?.[next.key] ?? '' });
  const start = before.indexOf(next);
  const boundary = before.slice(start).findIndex(source => !journalKeys.has(source.key));
  const batch = before.slice(start, boundary < 0 ? before.length : start + boundary);
  return Object.freeze({ status: 'action-required', action: 'apply-drizzle-pending',
    descriptorDigest: history.descriptorDigest, appliedPrefixLength: ledgerLength,
    untilPrefixLength: ledgerLength + batch.length,
    pendingKeys: Object.freeze(batch.map(source => source.key)) });
}

/**
 * The applied framework digest. Framework receipts must form one recorded forward
 * lineage: one root, then each receipt names the digest it moved from. A fork, a
 * gap, an edited identity, or history newer than this release is refused.
 */
function appliedFrameworkHead(
  rows: ApplicationPostgresRetainedMigrationObservation['archimancyHistory'],
  current: string,
): string | undefined {
  if (rows.length === 0) return undefined;
  const unknown = (message: string) => new ApplicationPostgresRetainedMigrationError('POSTGRES_RETAINED_NATIVE_HISTORY_UNKNOWN', message);
  const digests = new Set(rows.map(row => row.digest));
  if (digests.size !== rows.length || rows.some(row => row.migrationKey !== row.digest
    || !/^sha256:[0-9a-f]{64}$/u.test(row.digest)
    || (row.sourceDigest != null && (row.sourceDigest === row.digest || !digests.has(row.sourceDigest))))) {
    throw unknown('Framework migration history is unknown, edited, or names an unrecorded predecessor.');
  }
  const roots = rows.filter(row => row.sourceDigest == null);
  const successors = new Map<string, string>();
  for (const row of rows) {
    if (row.sourceDigest == null) continue;
    if (successors.has(row.sourceDigest)) throw unknown('Framework migration history forks.');
    successors.set(row.sourceDigest, row.digest);
  }
  const root = roots[0];
  if (roots.length !== 1 || !root) throw unknown('Framework migration history has no single recorded origin.');
  // The root has no predecessor, so this walk ends; every receipt must lie on it.
  let head = root.digest;
  let visited = 1;
  for (let next = successors.get(head); next !== undefined; next = successors.get(head)) {
    head = next;
    visited++;
  }
  if (visited !== rows.length) throw unknown('Framework migration history is not one recorded lineage.');
  if (head !== current && digests.has(current)) {
    throw unknown('Framework migration history is newer than this release.');
  }
  return head;
}
