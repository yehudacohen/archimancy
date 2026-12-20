import { expect, it } from 'vitest';
import { canonicalJsonV1String } from '@archimancy/core/canonical-json';
import {
  type ApplicationPostgresDrizzleHistory,
  type ApplicationPostgresMigrationArtifact,
  ApplicationPostgresRetainedMigrationError,
  type ApplicationPostgresRetainedMigrationObservation,
  digestApplicationPostgresDrizzleHistoryDescriptor,
  digestApplicationPostgresMigrationArtifact,
  digestApplicationDeploymentValue,
  applicationDeploymentCanonicalJsonV1Policy,
  planApplicationPostgresRetainedMigration,
  validateApplicationPostgresMigrationArtifact,
} from '../src/index.js';
import { sha256Hex } from '../src/serialization.js';

const digest = (value: string) => `sha256:${sha256Hex(value)}`;

function fixture(): ApplicationPostgresMigrationArtifact {
  const entries: ApplicationPostgresDrizzleHistory['entries'] = [
    { key: '0000_accounts.sql', digest: digest('source-0'), hash: sha256Hex('sql-0'), createdAt: 1_700_000_000_000, breakpoints: true },
    { key: '0001_documents.sql', digest: digest('source-1'), hash: sha256Hex('sql-1'), createdAt: 1_700_000_000_001, breakpoints: true },
  ];
  const descriptor: Pick<ApplicationPostgresDrizzleHistory, 'protocol' | 'owner' | 'journalDigest' | 'entries'> = {
    protocol: 'drizzle-orm/postgres-journal-v7',
    owner: 'drizzle-orm/postgres@0.45.2',
    journalDigest: digest('journal'),
    entries,
  };
  const sourceHistory: ApplicationPostgresDrizzleHistory = {
    ...descriptor,
    descriptorDigest: digestApplicationPostgresDrizzleHistoryDescriptor(descriptor),
    adoption: {
      mode: 'explicit-exact-complete-prefix/v1',
      headerTable: 'archimancy_migration_adoptions',
      sourceTable: 'archimancy_migration_adoption_sources',
    },
  };
  const frameworkDigest = digest('framework');
  const application = entries.map(({ key, digest }) => ({ key, digest }));
  const sourceHistoryDigestInput = {
    protocol: sourceHistory.protocol,
    owner: sourceHistory.owner,
    journalDigest: sourceHistory.journalDigest,
    descriptorDigest: sourceHistory.descriptorDigest,
    entries: sourceHistory.entries,
  };
  return {
    schemaVersion: 'archimancy.postgresMigration/v1alpha5',
    application: 'retained',
    databaseAuthority: {
      providerNodeId: 'provider.database', authorityName: 'primary', implementationId: 'implementation.database',
      configurationDigest: digest('configuration'), runtimeAdapter: 'postgres.external',
    },
    databaseConsumerNodeIds: ['model.account'],
    contentDigest: digest(JSON.stringify({ application, framework: frameworkDigest, sourceHistory: sourceHistoryDigestInput })),
    frameworkDigest,
    sqlDigest: digest('framework-sql'),
    sources: application,
    sourceHistory,
    retainedExecution: { adoptionSqlDigest: digest('adoption-sql'), reobserveBetweenPhases: true },
    history: { lockScope: 'retained:primary', receiptName: 'retained-migration' },
    execution: {
      format: 'drizzle-v7-then-psql/v1', onErrorStop: true,
      transactionPolicy: 'drizzle-journal-v7-then-archimancy-framework/v1',
      frameworkPlacement: 'after-adopted-source-history/v1',
    },
  };
}

function fixtureWithAfterFramework(): ApplicationPostgresMigrationArtifact {
  const artifact = fixture();
  // typecast: retain the supplemental-phase discriminant for this typed fixture.
  const source = { key: 'catalog.sql', digest: digest('catalog'), phase: 'after-framework' as const };
  const application = artifact.sources.map(({ key, digest }) => ({ key, digest }));
  const sourceHistory = artifact.sourceHistory;
  if (!sourceHistory) throw new Error('Missing fixture history.');
  const retainedExecution = artifact.retainedExecution;
  if (!retainedExecution) throw new Error('Missing fixture retained execution.');
  const history = { protocol: sourceHistory.protocol, owner: sourceHistory.owner,
    journalDigest: sourceHistory.journalDigest, descriptorDigest: sourceHistory.descriptorDigest,
    entries: sourceHistory.entries };
  const afterFramework = [{ key: source.key, digest: source.digest }];
  const afterDigest = digest(JSON.stringify({ phase: 'after-framework', application: afterFramework }));
  return {
    ...artifact,
    // typecast: distinguish primary journal sources from the supplemental source.
    sources: [...artifact.sources.map(entry => ({ ...entry, phase: 'before-framework' as const })), source],
    contentDigest: digest(JSON.stringify({ application, framework: artifact.frameworkDigest,
      sourceHistory: history, afterFramework: { digest: afterDigest, sources: afterFramework } })),
    retainedExecution: { ...retainedExecution, afterFrameworkSqlDigest: digest('after-sql') },
  };
}

it.each([
  { name: 'v5 journal', create: fixture },
  { name: 'v5 journal and after-framework phase', create: fixtureWithAfterFramework },
  { name: 'v6 interleaved supplement and after-framework phase', create: mixedFixture },
])('preserves $name content identity through canonical deployment JSON without accepting changed history', ({ create }) => {
  const original = create();
  expect(validateApplicationPostgresMigrationArtifact(original)).toEqual([]);
  // This is the canonical policy used by portable deployment graph emission.
  // JSON parsing intentionally reconstructs the same typed fixture with sorted
  // object keys, while journal/source arrays must retain their execution order.
  const portable: ApplicationPostgresMigrationArtifact = JSON.parse(canonicalJsonV1String(
    original, applicationDeploymentCanonicalJsonV1Policy,
  ));
  expect(Object.keys(portable.sourceHistory?.entries[0] ?? {}))
    .toEqual(['breakpoints', 'createdAt', 'digest', 'hash', 'key']);
  expect(portable.contentDigest).toBe(original.contentDigest);
  expect(validateApplicationPostgresMigrationArtifact(portable)).toEqual([]);
  expect(digestApplicationPostgresMigrationArtifact(portable)).toBe(digestApplicationPostgresMigrationArtifact(original));
  expect(digestApplicationDeploymentValue(portable)).toBe(digestApplicationDeploymentValue(original));

  const history = portable.sourceHistory;
  const first = history?.entries[0];
  if (!history || !first) throw new Error('Missing fixture journal.');
  const changedEntries: ApplicationPostgresDrizzleHistory['entries'][number][] = [
    { ...first, key: 'changed.sql' },
    { ...first, digest: digest('changed-source') },
    { ...first, hash: sha256Hex('changed-sql') },
    { ...first, createdAt: first.createdAt - 1 },
    { ...first, breakpoints: !first.breakpoints },
  ];
  for (const changed of changedEntries) {
    const entries = [changed, ...history.entries.slice(1)];
    const changedHistory = { ...history, entries,
      descriptorDigest: digestApplicationPostgresDrizzleHistoryDescriptor({ ...history, entries }) };
    const forged = { ...portable, sourceHistory: changedHistory,
      sources: portable.sources.map(source => source.key === first.key
        ? { ...source, key: changed.key, digest: changed.digest } : source) };
    expect(validateApplicationPostgresMigrationArtifact(forged))
      .toContain('POSTGRES_MIGRATION_DRIZZLE_CONTENT_DIGEST_INVALID');
    expect(() => digestApplicationPostgresMigrationArtifact(forged)).toThrow('POSTGRES_MIGRATION_ARTIFACT_INVALID');
  }
  expect(validateApplicationPostgresMigrationArtifact({ ...portable,
    sources: [...portable.sources].reverse(),
  })).toContain('POSTGRES_MIGRATION_DRIZZLE_HISTORY_INVALID');
  expect(validateApplicationPostgresMigrationArtifact({ ...portable,
    frameworkDigest: digest('changed-framework'),
  })).toContain('POSTGRES_MIGRATION_DRIZZLE_CONTENT_DIGEST_INVALID');
});

it('plans each durable retained-history phase and requires re-observation between them', () => {
  const artifact = fixture();
  expect(validateApplicationPostgresMigrationArtifact(artifact)).toEqual([]);
  const first = artifact.sourceHistory?.entries[0];
  if (!first || !artifact.sourceHistory) throw new Error('Missing fixture history.');
  expect(planApplicationPostgresRetainedMigration(artifact, {
    drizzleLedger: [{ hash: first.hash, createdAt: first.createdAt }],
    archimancyHistory: [],
  })).toMatchObject({
    status: 'action-required', action: 'apply-drizzle-pending', appliedPrefixLength: 1,
    pendingKeys: ['0001_documents.sql'],
  });
  const completeLedger = artifact.sourceHistory.entries.map(entry => ({ hash: entry.hash, createdAt: entry.createdAt }));
  const adoptionEntries = artifact.sourceHistory.entries.map(entry => ({
    key: entry.key, digest: entry.digest, hash: entry.hash, createdAt: entry.createdAt,
  }));
  expect(planApplicationPostgresRetainedMigration(artifact, {
    drizzleLedger: completeLedger,
    archimancyHistory: [],
  })).toMatchObject({
    status: 'action-required', action: 'record-exact-adoption',
    sqlDigest: artifact.retainedExecution?.adoptionSqlDigest,
  });
  const adoption = { descriptorDigest: artifact.sourceHistory.descriptorDigest, entries: adoptionEntries };
  expect(planApplicationPostgresRetainedMigration(artifact, {
    drizzleLedger: completeLedger,
    adoption,
    archimancyHistory: [],
  })).toMatchObject({
    status: 'action-required', action: 'apply-archimancy-framework', sqlDigest: artifact.sqlDigest,
  });
  expect(planApplicationPostgresRetainedMigration(artifact, {
    drizzleLedger: completeLedger,
    adoption,
    archimancyHistory: [{ migrationKind: 'framework', migrationKey: artifact.frameworkDigest, digest: artifact.frameworkDigest }],
  })).toMatchObject({ status: 'ready' });
});

it('fails closed on forged prefixes, mixed native history, missing adoption, and changed translation', () => {
  const artifact = fixture();
  if (!artifact.sourceHistory) throw new Error('Missing fixture history.');
  const completeLedger = artifact.sourceHistory.entries.map(entry => ({ hash: entry.hash, createdAt: entry.createdAt }));
  const adoption = {
    descriptorDigest: artifact.sourceHistory.descriptorDigest,
    entries: artifact.sourceHistory.entries.map(entry => ({
      key: entry.key, digest: entry.digest, hash: entry.hash, createdAt: entry.createdAt,
    })),
  };
  const firstLedger = completeLedger[0];
  const firstSource = artifact.sources[0];
  if (!firstLedger || !firstSource) throw new Error('Missing fixture source.');
  const attempts = [
    () => planApplicationPostgresRetainedMigration(artifact, {
      drizzleLedger: [{ ...firstLedger, hash: sha256Hex('forged') }], archimancyHistory: [],
    }),
    () => planApplicationPostgresRetainedMigration(artifact, {
      drizzleLedger: completeLedger, archimancyHistory: [{ migrationKind: 'application', migrationKey: '0000_accounts.sql', digest: firstSource.digest }],
    }),
    () => planApplicationPostgresRetainedMigration(artifact, {
      drizzleLedger: completeLedger,
      archimancyHistory: [{ migrationKind: 'framework', migrationKey: artifact.frameworkDigest, digest: artifact.frameworkDigest }],
    }),
    () => planApplicationPostgresRetainedMigration(artifact, {
      drizzleLedger: completeLedger,
      adoption: { ...adoption, entries: adoption.entries.map((entry, index) => index === 0 ? { ...entry, digest: digest('changed') } : entry) },
      archimancyHistory: [],
    }),
  ];
  for (const attempt of attempts) expect(attempt).toThrow(ApplicationPostgresRetainedMigrationError);
});

it('requires a separately observed afterFramework phase after framework readiness', () => {
  const artifact = fixtureWithAfterFramework();
  expect(validateApplicationPostgresMigrationArtifact(artifact)).toEqual([]);
  const history = artifact.sourceHistory;
  if (!history) throw new Error('Missing fixture history.');
  const drizzleLedger = history.entries.map(entry => ({ hash: entry.hash, createdAt: entry.createdAt }));
  const adoption = { descriptorDigest: history.descriptorDigest, entries: history.entries.map(entry => ({
    key: entry.key, digest: entry.digest, hash: entry.hash, createdAt: entry.createdAt,
  })) };
  const framework = { migrationKind: 'framework', migrationKey: artifact.frameworkDigest,
    digest: artifact.frameworkDigest };
  expect(planApplicationPostgresRetainedMigration(artifact, {
    drizzleLedger, adoption, archimancyHistory: [framework],
  })).toMatchObject({ status: 'action-required', action: 'apply-after-framework',
    pendingKeys: ['catalog.sql'], sqlDigest: artifact.retainedExecution?.afterFrameworkSqlDigest });
  expect(planApplicationPostgresRetainedMigration(artifact, {
    drizzleLedger, adoption, archimancyHistory: [framework,
      { migrationKind: 'application', migrationKey: 'catalog.sql', digest: digest('catalog') }],
  })).toMatchObject({ status: 'ready' });
  expect(() => planApplicationPostgresRetainedMigration(artifact, {
    drizzleLedger, adoption, archimancyHistory: [
      { migrationKind: 'application', migrationKey: 'catalog.sql', digest: digest('catalog') }],
  })).toThrow(ApplicationPostgresRetainedMigrationError);
});

it('rejects provenance drift in the versioned artifact itself', () => {
  const artifact = fixture();
  expect(validateApplicationPostgresMigrationArtifact({
    ...artifact,
    sourceHistory: { ...artifact.sourceHistory, entries: [...(artifact.sourceHistory?.entries ?? [])].reverse() },
  })).toContain('POSTGRES_MIGRATION_DRIZZLE_HISTORY_INVALID');
  expect(validateApplicationPostgresMigrationArtifact({
    ...artifact,
    retainedExecution: { adoptionSqlDigest: 'missing', reobserveBetweenPhases: true },
  })).toContain('POSTGRES_MIGRATION_DRIZZLE_HISTORY_INVALID');
});

function mixedFixture(): ApplicationPostgresMigrationArtifact {
  const base = fixtureWithAfterFramework();
  const original = base.sourceHistory;
  if (!original || !base.retainedExecution) throw new Error('Missing genuine fixture history.');
  const entries = original.entries.map((entry, index) => index === 1 ? { ...entry, key: '0002_documents.sql' } : entry);
  const sourceHistory: ApplicationPostgresDrizzleHistory = { ...original, entries,
    descriptorDigest: digestApplicationPostgresDrizzleHistoryDescriptor({ ...original, entries }) };
  const before = [entries[0], { key: '0001_dependency.sql', digest: digest('dependency') }, entries[1],
    { key: 'zzzz_policy.sql', digest: digest('policy') }].map(source => {
    if (!source) throw new Error('Missing source.');
    return { key: source.key, digest: source.digest };
  });
  const after = base.sources.filter(source => source.phase === 'after-framework').map(({ key, digest }) => ({ key, digest }));
  const afterDigest = digest(JSON.stringify({ phase: 'after-framework', application: after }));
  return { ...base, schemaVersion: 'archimancy.postgresMigration/v1alpha6', sourceHistory,
    sources: [...before.map<ApplicationPostgresMigrationArtifact['sources'][number]>(source => ({ ...source, phase: 'before-framework' })),
      ...after.map<ApplicationPostgresMigrationArtifact['sources'][number]>(source => ({ ...source, phase: 'after-framework' }))],
    contentDigest: digest(JSON.stringify({ application: before, framework: base.frameworkDigest,
      sourceHistory: { protocol: sourceHistory.protocol, owner: sourceHistory.owner, journalDigest: sourceHistory.journalDigest,
        descriptorDigest: sourceHistory.descriptorDigest, entries }, sourceExecution: 'drizzle-v7-with-ordered-supplemental/v1',
      afterFramework: { digest: afterDigest, sources: after } })),
    retainedExecution: { ...base.retainedExecution,
      supplementalSqlDigests: { '0001_dependency.sql': digest('dependency-sql'), 'zzzz_policy.sql': digest('policy-sql') },
      sourcePreparations: { '0001_dependency.sql': [], 'zzzz_policy.sql': [digest('policy-preparation')], 'catalog.sql': [] } },
    execution: { ...base.execution, format: 'drizzle-v7-with-ordered-supplemental/v1',
      transactionPolicy: 'drizzle-journal-v7-with-supplemental-then-archimancy-framework/v1' },
  };
}

it('plans original interleaving without rewriting journal ownership or supplemental phase identities', () => {
  const artifact = mixedFixture();
  expect(validateApplicationPostgresMigrationArtifact(artifact)).toEqual([]);
  const history = artifact.sourceHistory;
  if (!history) throw new Error('Missing journal.');
  const ledger = history.entries.map(source => ({ hash: source.hash, createdAt: source.createdAt }));
  const dependency = { migrationKind: 'application', migrationKey: '0001_dependency.sql', digest: digest('dependency') };
  const policy = { migrationKind: 'application', migrationKey: 'zzzz_policy.sql', digest: digest('policy') };
  const preparation = { migrationKind: 'application-preparation', migrationKey: JSON.stringify(['zzzz_policy.sql', 0]),
    digest: digest('policy-preparation'), sourceKey: 'zzzz_policy.sql', sourceDigest: digest('policy') };
  const plan = (drizzleLedger: ApplicationPostgresRetainedMigrationObservation['drizzleLedger'],
    archimancyHistory: ApplicationPostgresRetainedMigrationObservation['archimancyHistory']) =>
    planApplicationPostgresRetainedMigration(artifact, { drizzleLedger, archimancyHistory });
  expect(plan([], [])).toMatchObject({ action: 'apply-drizzle-pending', untilPrefixLength: 1,
    pendingKeys: ['0000_accounts.sql'] });
  expect(plan(ledger.slice(0, 1), [])).toMatchObject({ action: 'apply-source-supplemental', key: '0001_dependency.sql' });
  expect(plan(ledger.slice(0, 1), [dependency])).toMatchObject({ action: 'apply-drizzle-pending', untilPrefixLength: 2,
    pendingKeys: ['0002_documents.sql'] });
  expect(plan(ledger, [dependency])).toMatchObject({ action: 'apply-source-supplemental', key: 'zzzz_policy.sql' });
  expect(plan(ledger, [dependency, preparation])).toMatchObject({ action: 'apply-source-supplemental', key: 'zzzz_policy.sql' });
  expect(plan(ledger, [dependency, policy, preparation])).toMatchObject({ action: 'record-exact-adoption' });
  const adoption = { descriptorDigest: history.descriptorDigest, entries: history.entries };
  const native = [dependency, policy, preparation];
  expect(planApplicationPostgresRetainedMigration(artifact, { drizzleLedger: ledger, archimancyHistory: native, adoption }))
    .toMatchObject({ action: 'apply-archimancy-framework' });
  const framework = { migrationKind: 'framework', migrationKey: artifact.frameworkDigest, digest: artifact.frameworkDigest };
  expect(planApplicationPostgresRetainedMigration(artifact, { drizzleLedger: ledger, archimancyHistory: [...native, framework], adoption }))
    .toMatchObject({ action: 'apply-after-framework' });
  expect(planApplicationPostgresRetainedMigration(artifact, { drizzleLedger: ledger, adoption,
    archimancyHistory: [...native, framework, { migrationKind: 'application', migrationKey: 'catalog.sql', digest: digest('catalog') }] }))
    .toMatchObject({ status: 'ready' });
  for (const archimancyHistory of [[], [dependency, policy], [dependency, { ...preparation, digest: digest('forged') }],
    [dependency, preparation, preparation]]) {
    expect(() => plan(ledger, archimancyHistory)).toThrow(ApplicationPostgresRetainedMigrationError);
  }
  // After an adoption, a pending tail source is appended by a later release;
  // one ordered before a completed source still crosses its dependency.
  expect(planApplicationPostgresRetainedMigration(artifact, { drizzleLedger: ledger, archimancyHistory: [dependency], adoption }))
    .toMatchObject({ action: 'apply-source-supplemental', key: 'zzzz_policy.sql' });
  expect(() => planApplicationPostgresRetainedMigration(artifact, { drizzleLedger: ledger, archimancyHistory: [policy, preparation], adoption }))
    .toThrow('crosses an unapplied source dependency');
});

/** The mixed fixture after a later release adds sources, in the compiler's declared root order. */
function appendedFixture(additions: readonly { readonly key: string; readonly journal?: true }[],
  frameworkDigest?: string): ApplicationPostgresMigrationArtifact {
  const mixed = mixedFixture();
  const base = frameworkDigest ? { ...mixed, frameworkDigest } : mixed;
  const original = base.sourceHistory;
  if (!original || !base.retainedExecution) throw new Error('Missing mixed fixture history.');
  const last = original.entries.at(-1)?.createdAt ?? 0;
  const appended = additions.filter(addition => addition.journal).map((addition, index) => ({
    key: addition.key, digest: digest(addition.key), hash: sha256Hex(`sql-${addition.key}`), createdAt: last + index + 1, breakpoints: true,
  }));
  const entries = [...original.entries, ...appended];
  const descriptor = { ...original, entries,
    ...(appended.length > 0 ? { journalDigest: digest(`journal-${entries.length}`) } : {}) };
  const sourceHistory: ApplicationPostgresDrizzleHistory = { ...descriptor,
    descriptorDigest: digestApplicationPostgresDrizzleHistoryDescriptor(descriptor) };
  const before = [...base.sources.filter(source => source.phase === 'before-framework').map(({ key, digest }) => ({ key, digest })),
    ...additions.map(addition => ({ key: addition.key, digest: digest(addition.key) }))]
    .sort((left, right) => left.key.localeCompare(right.key));
  const after = base.sources.filter(source => source.phase === 'after-framework').map(({ key, digest }) => ({ key, digest }));
  const supplemental = additions.filter(addition => !addition.journal);
  return { ...base, sourceHistory,
    sources: [...before.map<ApplicationPostgresMigrationArtifact['sources'][number]>(source => ({ ...source, phase: 'before-framework' })),
      ...after.map<ApplicationPostgresMigrationArtifact['sources'][number]>(source => ({ ...source, phase: 'after-framework' }))],
    contentDigest: digest(JSON.stringify({ application: before, framework: base.frameworkDigest,
      sourceHistory: { protocol: sourceHistory.protocol, owner: sourceHistory.owner, journalDigest: sourceHistory.journalDigest,
        descriptorDigest: sourceHistory.descriptorDigest, entries }, sourceExecution: 'drizzle-v7-with-ordered-supplemental/v1',
      afterFramework: { digest: digest(JSON.stringify({ phase: 'after-framework', application: after })), sources: after } })),
    retainedExecution: { ...base.retainedExecution,
      supplementalSqlDigests: { ...base.retainedExecution.supplementalSqlDigests,
        ...Object.fromEntries(supplemental.map(source => [source.key, digest(`${source.key}-sql`)])) },
      sourcePreparations: { ...base.retainedExecution.sourcePreparations,
        ...Object.fromEntries(supplemental.map(source => [source.key, []])) } },
  };
}

function releasedMixedDatabase() {
  const released = mixedFixture();
  if (!released.sourceHistory) throw new Error('Missing released journal.');
  const framework = { migrationKind: 'framework', migrationKey: released.frameworkDigest, digest: released.frameworkDigest };
  const dependency = { migrationKind: 'application', migrationKey: '0001_dependency.sql', digest: digest('dependency') };
  const policy = { migrationKind: 'application', migrationKey: 'zzzz_policy.sql', digest: digest('policy') };
  const preparation = { migrationKind: 'application-preparation', migrationKey: JSON.stringify(['zzzz_policy.sql', 0]),
    digest: digest('policy-preparation'), sourceKey: 'zzzz_policy.sql', sourceDigest: digest('policy') };
  const catalog = { migrationKind: 'application', migrationKey: 'catalog.sql', digest: digest('catalog') };
  return { released, dependency, policy, preparation,
    applied: [dependency, policy, preparation, framework, catalog],
    adoption: { descriptorDigest: released.sourceHistory.descriptorDigest, entries: released.sourceHistory.entries } };
}

it('applies only a journal entry appended after applied supplementals, then advances the adopted prefix', () => {
  const { released, applied, adoption } = releasedMixedDatabase();
  // The new journal entry sorts before the applied zzzz supplemental, as a generated journal tag always does.
  const artifact = appendedFixture([{ key: '0003_appended.sql', journal: true }]);
  expect(validateApplicationPostgresMigrationArtifact(artifact)).toEqual([]);
  expect(artifact.sources.map(source => source.key)).toEqual(['0000_accounts.sql', '0001_dependency.sql',
    '0002_documents.sql', '0003_appended.sql', 'zzzz_policy.sql', 'catalog.sql']);
  const history = artifact.sourceHistory;
  if (!history) throw new Error('Missing appended journal.');
  const ledger = history.entries.map(entry => ({ hash: entry.hash, createdAt: entry.createdAt }));
  const plan = (drizzleLedger: typeof ledger, current = adoption) =>
    planApplicationPostgresRetainedMigration(artifact, { drizzleLedger, adoption: current, archimancyHistory: applied });
  expect(planApplicationPostgresRetainedMigration(released, { drizzleLedger: ledger.slice(0, 2), adoption, archimancyHistory: applied }))
    .toMatchObject({ status: 'ready' });
  expect(plan(ledger.slice(0, 2))).toEqual({ status: 'action-required', action: 'apply-drizzle-pending',
    descriptorDigest: history.descriptorDigest, appliedPrefixLength: 2, untilPrefixLength: 3, pendingKeys: ['0003_appended.sql'] });
  expect(plan(ledger)).toEqual({ status: 'action-required', action: 'record-exact-adoption',
    descriptorDigest: history.descriptorDigest, sqlDigest: artifact.retainedExecution?.adoptionSqlDigest,
    entries: history.entries.map(({ key, digest, hash, createdAt }) => ({ key, digest, hash, createdAt })) });
  expect(plan(ledger, { descriptorDigest: history.descriptorDigest, entries: history.entries }))
    .toMatchObject({ status: 'ready', descriptorDigest: history.descriptorDigest });
});

it('applies appended journal and tail supplemental sources in declared order', () => {
  const { applied, adoption } = releasedMixedDatabase();
  const artifact = appendedFixture([{ key: '0003_appended.sql', journal: true }, { key: 'zzzzz_appended_policy.sql' }]);
  expect(validateApplicationPostgresMigrationArtifact(artifact)).toEqual([]);
  const history = artifact.sourceHistory;
  if (!history) throw new Error('Missing appended journal.');
  const ledger = history.entries.map(entry => ({ hash: entry.hash, createdAt: entry.createdAt }));
  const appendedPolicy = { migrationKind: 'application', migrationKey: 'zzzzz_appended_policy.sql', digest: digest('zzzzz_appended_policy.sql') };
  const plan = (drizzleLedger: typeof ledger, archimancyHistory: typeof applied) =>
    planApplicationPostgresRetainedMigration(artifact, { drizzleLedger, adoption, archimancyHistory });
  expect(plan(ledger.slice(0, 2), applied)).toMatchObject({ action: 'apply-drizzle-pending', pendingKeys: ['0003_appended.sql'] });
  expect(plan(ledger, applied)).toMatchObject({ action: 'apply-source-supplemental', key: 'zzzzz_appended_policy.sql' });
  expect(plan(ledger, [...applied, appendedPolicy])).toMatchObject({ action: 'record-exact-adoption' });
  // A completed tail supplemental is indistinguishable from one an earlier
  // release applied, so it does not block the journal entry appended later.
  expect(plan(ledger.slice(0, 2), [...applied, appendedPolicy])).toMatchObject({ action: 'apply-drizzle-pending' });
});

it('refuses appended history that inserts before released sources or forges the adopted prefix', () => {
  const { dependency, policy, preparation, applied, adoption } = releasedMixedDatabase();
  const plan = (artifact: ApplicationPostgresMigrationArtifact, ledgerLength: number,
    archimancyHistory: ApplicationPostgresRetainedMigrationObservation['archimancyHistory'],
    current: ApplicationPostgresRetainedMigrationObservation['adoption'] | null = adoption) => {
    const drizzleLedger = (artifact.sourceHistory?.entries ?? []).slice(0, ledgerLength)
      .map(entry => ({ hash: entry.hash, createdAt: entry.createdAt }));
    return () => planApplicationPostgresRetainedMigration(artifact, { drizzleLedger, archimancyHistory,
      ...(current ? { adoption: current } : {}) });
  };
  // A new supplemental declared before a released journal entry or a released supplemental.
  for (const key of ['0001_inserted.sql', '0002_inserted_policy.sql']) {
    expect(plan(appendedFixture([{ key }]), 2, applied)).toThrow('crosses an unapplied source dependency');
  }
  // Nor as a prerequisite of an appended journal entry: released history
  // already ran without it, so that SQL belongs in the journal entry itself.
  const prerequisite = appendedFixture([{ key: '0003_a_prerequisite.sql' }, { key: '0003_b_appended.sql', journal: true }]);
  expect(validateApplicationPostgresMigrationArtifact(prerequisite)).toEqual([]);
  expect(plan(prerequisite, 2, applied)).toThrow('crosses an unapplied source dependency');
  const appended = appendedFixture([{ key: '0003_appended.sql', journal: true }]);
  // Without an adoption record, no release boundary exists: the same crossing is refused.
  expect(plan(appended, 2, [dependency, policy, preparation], null)).toThrow('crosses an unapplied source dependency');
  // The released generation itself still converges in declared order.
  expect(plan(appended, 2, [policy, preparation, ...applied.slice(3)])).toThrow('crosses an unapplied source dependency');
  const entries = adoption.entries;
  for (const forged of [
    { ...adoption, entries: entries.map((entry, index) => index === 1 ? { ...entry, hash: sha256Hex('forged') } : entry) },
    { ...adoption, entries: [...entries, { key: '0003_appended.sql', digest: digest('0003_appended.sql'),
      hash: sha256Hex('sql-0003_appended.sql'), createdAt: (entries.at(-1)?.createdAt ?? 0) + 1 }] },
    { ...adoption, descriptorDigest: appended.sourceHistory?.descriptorDigest ?? '' },
    { ...adoption, entries: [] },
  ]) {
    expect(plan(appended, 2, applied, forged)).toThrow(ApplicationPostgresRetainedMigrationError);
  }
});

it('applies a journal-only append after a v5 adoption', () => {
  const artifact = fixture();
  const history = artifact.sourceHistory;
  if (!history) throw new Error('Missing fixture history.');
  const ledger = history.entries.map(entry => ({ hash: entry.hash, createdAt: entry.createdAt }));
  const framework = { migrationKind: 'framework', migrationKey: artifact.frameworkDigest, digest: artifact.frameworkDigest };
  const released = { descriptorDigest: digest('released-descriptor'), entries: history.entries.slice(0, 1) };
  const plan = (drizzleLedger: typeof ledger, adoption: ApplicationPostgresRetainedMigrationObservation['adoption'] = released) =>
    planApplicationPostgresRetainedMigration(artifact, { drizzleLedger, adoption, archimancyHistory: [framework] });
  expect(plan(ledger.slice(0, 1))).toMatchObject({ action: 'apply-drizzle-pending', appliedPrefixLength: 1,
    pendingKeys: ['0001_documents.sql'] });
  expect(plan(ledger)).toMatchObject({ action: 'record-exact-adoption' });
  expect(plan(ledger, { descriptorDigest: history.descriptorDigest, entries: history.entries })).toMatchObject({ status: 'ready' });
});

it('rejects an afterFramework preparation before adoption and framework completion', () => {
  const base = mixedFixture();
  if (!base.retainedExecution || !base.sourceHistory) throw new Error('Missing mixed source fixture.');
  const artifact: ApplicationPostgresMigrationArtifact = { ...base, retainedExecution: { ...base.retainedExecution,
    sourcePreparations: { ...base.retainedExecution.sourcePreparations, 'catalog.sql': [digest('after-preparation')] } } };
  expect(validateApplicationPostgresMigrationArtifact(artifact)).toEqual([]);
  const drizzleLedger = base.sourceHistory.entries.map(source => ({ hash: source.hash, createdAt: source.createdAt }));
  const before = [
    { migrationKind: 'application', migrationKey: '0001_dependency.sql', digest: digest('dependency') },
    { migrationKind: 'application', migrationKey: 'zzzz_policy.sql', digest: digest('policy') },
    { migrationKind: 'application-preparation', migrationKey: JSON.stringify(['zzzz_policy.sql', 0]),
      digest: digest('policy-preparation'), sourceKey: 'zzzz_policy.sql', sourceDigest: digest('policy') },
  ];
  const preparation = { migrationKind: 'application-preparation', migrationKey: JSON.stringify(['catalog.sql', 0]),
    digest: digest('after-preparation'), sourceKey: 'catalog.sql', sourceDigest: digest('catalog') };
  const archimancyHistory = [...before, preparation];
  expect(() => planApplicationPostgresRetainedMigration(artifact, { drizzleLedger, archimancyHistory }))
    .toThrow('afterFramework history cannot precede exact retained-source adoption');
  const adoption = { descriptorDigest: base.sourceHistory.descriptorDigest, entries: base.sourceHistory.entries };
  expect(() => planApplicationPostgresRetainedMigration(artifact, { drizzleLedger, archimancyHistory, adoption }))
    .toThrow('afterFramework history cannot precede framework history');
  const framework = { migrationKind: 'framework', migrationKey: artifact.frameworkDigest, digest: artifact.frameworkDigest };
  expect(planApplicationPostgresRetainedMigration(artifact, { drizzleLedger, adoption, archimancyHistory: [...archimancyHistory, framework] }))
    .toMatchObject({ action: 'apply-after-framework' });
  expect(planApplicationPostgresRetainedMigration(artifact, { drizzleLedger, adoption,
    archimancyHistory: [...archimancyHistory, framework, { migrationKind: 'application', migrationKey: 'catalog.sql', digest: digest('catalog') }] }))
    .toMatchObject({ status: 'ready' });
});

it('moves a released framework forward on an adopted database, recording the digest it moved from', () => {
  const { released, applied, adoption } = releasedMixedDatabase();
  const next = digest('framework-next');
  const moved = { migrationKind: 'framework', migrationKey: next, digest: next, sourceKey: null, sourceDigest: released.frameworkDigest };
  const upgraded = appendedFixture([], next);
  expect(validateApplicationPostgresMigrationArtifact(upgraded)).toEqual([]);
  const history = upgraded.sourceHistory;
  if (!history) throw new Error('Missing upgraded journal.');
  const ledger = history.entries.map(entry => ({ hash: entry.hash, createdAt: entry.createdAt }));
  expect(planApplicationPostgresRetainedMigration(upgraded, { drizzleLedger: ledger, adoption, archimancyHistory: applied }))
    .toEqual({ status: 'action-required', action: 'apply-archimancy-framework', descriptorDigest: history.descriptorDigest,
      frameworkDigest: next, sqlDigest: upgraded.sqlDigest });
  expect(planApplicationPostgresRetainedMigration(upgraded, { drizzleLedger: ledger, adoption, archimancyHistory: [...applied, moved] }))
    .toMatchObject({ status: 'ready', frameworkDigest: next });

  // With an appended journal entry, the release converges in the fresh order:
  // sources, then the adoption, then the newer framework.
  const later = appendedFixture([{ key: '0003_appended.sql', journal: true }], next);
  const laterHistory = later.sourceHistory;
  if (!laterHistory) throw new Error('Missing later journal.');
  const laterLedger = laterHistory.entries.map(entry => ({ hash: entry.hash, createdAt: entry.createdAt }));
  const plan = (ledgerLength: number, current: typeof adoption, archimancyHistory: typeof applied) =>
    planApplicationPostgresRetainedMigration(later, { drizzleLedger: laterLedger.slice(0, ledgerLength), adoption: current, archimancyHistory });
  const advanced = { descriptorDigest: laterHistory.descriptorDigest, entries: laterHistory.entries };
  expect(plan(2, adoption, applied)).toMatchObject({ action: 'apply-drizzle-pending', pendingKeys: ['0003_appended.sql'] });
  expect(plan(3, adoption, applied)).toMatchObject({ action: 'record-exact-adoption' });
  expect(plan(3, advanced, applied)).toMatchObject({ action: 'apply-archimancy-framework', frameworkDigest: next });
  expect(plan(3, advanced, [...applied, moved])).toMatchObject({ status: 'ready' });
});

it('refuses framework history that is newer, forked, unrecorded or edited', () => {
  const { released, applied, adoption, dependency, policy, preparation } = releasedMixedDatabase();
  const original = released.frameworkDigest;
  const next = digest('framework-next');
  const upgraded = appendedFixture([], next);
  const ledger = (upgraded.sourceHistory?.entries ?? []).map(entry => ({ hash: entry.hash, createdAt: entry.createdAt }));
  const native = [dependency, policy, preparation, { migrationKind: 'application', migrationKey: 'catalog.sql', digest: digest('catalog') }];
  const framework = (value: string, from?: string, key = value) =>
    ({ migrationKind: 'framework', migrationKey: key, digest: value, sourceKey: null, sourceDigest: from ?? null });
  const plan = (artifact: ApplicationPostgresMigrationArtifact, frameworks: ReturnType<typeof framework>[],
    current: ApplicationPostgresRetainedMigrationObservation['adoption'] | null = adoption) =>
    () => planApplicationPostgresRetainedMigration(artifact, { drizzleLedger: ledger, archimancyHistory: [...native, ...frameworks],
      ...(current ? { adoption: current } : {}) });
  expect(applied.filter(row => row.migrationKind === 'framework')).toEqual([{ migrationKind: 'framework', migrationKey: original, digest: original }]);
  // An earlier release cannot run against framework history that moved past it.
  expect(plan(released, [framework(original), framework(next, original)])).toThrow('newer than this release');
  for (const frameworks of [
    [framework(original), framework(next, original), framework(digest('framework-other'), original)],
    [framework(original), framework(digest('framework-other'))],
    [framework(original), framework(digest('framework-other'), digest('framework-unrecorded'))],
    [framework(original, undefined, digest('framework-edited'))],
    [framework('framework-malformed', undefined, 'framework-malformed')],
  ]) {
    expect(plan(upgraded, frameworks)).toThrow(ApplicationPostgresRetainedMigrationError);
  }
  expect(plan(upgraded, [framework(original)], null)).toThrow('cannot precede exact retained-source adoption');
});
