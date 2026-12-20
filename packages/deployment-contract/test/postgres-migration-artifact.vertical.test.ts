import { expect, it } from 'vitest';
import { type ApplicationPostgresMigrationArtifact, digestApplicationPostgresMigrationArtifact, validateApplicationPostgresMigrationArtifact } from '../src/postgres-migration-artifact.js';
import { sha256Hex } from '../src/serialization.js';

function fixture(): ApplicationPostgresMigrationArtifact {
  const digest = `sha256:${'a'.repeat(64)}`;
  return {
    schemaVersion: 'archimancy.postgresMigration/v1alpha1', application: 'entries',
    databaseAuthority: { providerNodeId: 'provider.records', authorityName: 'records',
      implementationId: 'implementation.records', configurationDigest: digest, runtimeAdapter: 'postgres.local' },
    databaseConsumerNodeIds: ['model.entry'], contentDigest: digest, frameworkDigest: digest, sqlDigest: digest,
    sources: [{ key: 'drizzle/0001_entries.sql', digest }],
    history: { lockScope: 'entries:records', receiptName: 'entries-migration' },
    execution: { format: 'psql', onErrorStop: true, transactionPolicy: 'drizzle-statement-breakpoints/v1' },
  };
}

it('version-binds ordered phase authority and rejects phase forgery, drift and legacy reinterpretation', () => {
  const ordinary = fixture();
  const before = ordinary.sources.map((source): ApplicationPostgresMigrationArtifact['sources'][number] => ({ ...source, phase: 'before-framework' }));
  const after: ApplicationPostgresMigrationArtifact['sources'] = [{ key: 'drizzle/0002_convert.sql', digest: `sha256:${'b'.repeat(64)}`, phase: 'after-framework' }];
  const afterSources = after.map(({ key, digest }) => ({ key, digest }));
  const afterDigest = `sha256:${sha256Hex(JSON.stringify({ phase: 'after-framework', application: afterSources }))}`;
  const contentDigest = `sha256:${sha256Hex(JSON.stringify({ application: ordinary.sources, framework: ordinary.frameworkDigest,
    afterFramework: { digest: afterDigest, sources: afterSources } }))}`;
  const phased: ApplicationPostgresMigrationArtifact = { ...ordinary, schemaVersion: 'archimancy.postgresMigration/v1alpha2',
    sources: [...before, ...after], contentDigest, execution: { ...ordinary.execution, frameworkPlacement: 'between-source-phases/v1' } };
  expect(validateApplicationPostgresMigrationArtifact(phased)).toEqual([]);
  expect(digestApplicationPostgresMigrationArtifact(phased)).not.toBe(digestApplicationPostgresMigrationArtifact(ordinary));
  for (const sources of [[...after, ...before], before, after, ordinary.sources,
    [{ ...before[0], phase: 'unknown' }, ...after]]) {
    expect(validateApplicationPostgresMigrationArtifact({ ...phased, sources })).toContain('POSTGRES_MIGRATION_PHASES_INVALID');
  }
  expect(validateApplicationPostgresMigrationArtifact({ ...phased, schemaVersion: ordinary.schemaVersion })).toContain('POSTGRES_MIGRATION_PHASES_INVALID');
  expect(validateApplicationPostgresMigrationArtifact({ ...phased, execution: ordinary.execution })).toContain('POSTGRES_MIGRATION_PHASES_INVALID');
  expect(validateApplicationPostgresMigrationArtifact({ ...phased, sources: [
    { ...before[0], key: 'z.sql' }, { ...before[0], key: 'a.sql' }, ...after,
  ] })).toContain('POSTGRES_MIGRATION_PHASES_INVALID');
  expect(validateApplicationPostgresMigrationArtifact({ ...phased, contentDigest: ordinary.contentDigest })).toContain('POSTGRES_MIGRATION_PHASE_DIGEST_INVALID');
  expect(validateApplicationPostgresMigrationArtifact({ ...phased, sources: [...before, { ...after[0], digest: ordinary.contentDigest }] })).toContain('POSTGRES_MIGRATION_PHASE_DIGEST_INVALID');
});

it('requires an exact psql contract and separate content, framework and byte identities', () => {
  expect(validateApplicationPostgresMigrationArtifact(fixture())).toEqual([]);
  for (const key of ['contentDigest', 'frameworkDigest', 'sqlDigest']) {
    expect(validateApplicationPostgresMigrationArtifact({ ...fixture(), [key]: 'unknown' })).toContain('POSTGRES_MIGRATION_DIGEST_INVALID');
  }
  expect(validateApplicationPostgresMigrationArtifact({ ...fixture(), execution: { ...fixture().execution, format: 'sql' } })).toContain('POSTGRES_MIGRATION_EXECUTION_INVALID');
  expect(validateApplicationPostgresMigrationArtifact({ ...fixture(), execution: { ...fixture().execution, onErrorStop: false } })).toContain('POSTGRES_MIGRATION_EXECUTION_INVALID');
});

it('rejects missing authority, duplicate consumers and ambiguous source history keys', () => {
  expect(validateApplicationPostgresMigrationArtifact({ ...fixture(), databaseAuthority: {} })).toContain('POSTGRES_MIGRATION_AUTHORITY_INVALID');
  for (const members of [[], ['model.entry', 'model.entry'], ['']]) {
    expect(validateApplicationPostgresMigrationArtifact({ ...fixture(), databaseConsumerNodeIds: members })).toContain('POSTGRES_MIGRATION_CONSUMERS_INVALID');
  }
  for (const key of ['../0001.sql', '/0001.sql', 'a//b.sql', 'a/./b.sql', 'a\\b.sql']) {
    expect(validateApplicationPostgresMigrationArtifact({ ...fixture(), sources: [{ ...fixture().sources[0], key }] })).toContain('POSTGRES_MIGRATION_SOURCES_INVALID');
  }
  expect(validateApplicationPostgresMigrationArtifact({ ...fixture(), sources: [...fixture().sources, ...fixture().sources] })).toContain('POSTGRES_MIGRATION_SOURCES_INVALID');
});


it('binds source order, execution policy and selected provider configuration in the full contract digest', () => {
  const input = fixture();
  const first = digestApplicationPostgresMigrationArtifact(input);
  expect(digestApplicationPostgresMigrationArtifact({ ...input, databaseAuthority: { ...input.databaseAuthority, configurationDigest: `sha256:${'b'.repeat(64)}` } })).not.toBe(first);
  expect(digestApplicationPostgresMigrationArtifact({ ...input, history: { ...input.history, receiptName: 'different-distribution' } })).not.toBe(first);
  const source = input.sources[0];
  if (!source) throw new Error('Missing source.');
  const forward = { ...input, sources: [source, { key: 'drizzle/0002_entries.sql', digest: input.contentDigest }] };
  expect(digestApplicationPostgresMigrationArtifact({ ...forward, sources: [...forward.sources].reverse() })).not.toBe(digestApplicationPostgresMigrationArtifact(forward));
  expect(validateApplicationPostgresMigrationArtifact({ ...input, history: { ...input.history, lockScope: 'foreign' } })).toContain('POSTGRES_MIGRATION_LOCK_SCOPE_INVALID');
});
