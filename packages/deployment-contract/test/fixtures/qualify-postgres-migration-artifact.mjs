import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { validateApplicationPostgresMigrationArtifact, digestApplicationPostgresMigrationArtifact } from '@archimancy/deployment-contract';

// Public contract qualification only. This synthetic record is not a compiler
// artifact, admitted migration or proof of database execution/history semantics.
const hash = value => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const source = { key: '0000_entries.sql', digest: hash('application\0' + '0000_entries.sql\0SELECT 1;\n') };
const artifact = {
  schemaVersion: 'archimancy.postgresMigration/v1alpha1', application: 'entries',
  databaseAuthority: { providerNodeId: 'provider.records', authorityName: 'records',
    implementationId: 'implementation.records', configurationDigest: hash('{}'), runtimeAdapter: 'postgres.local' },
  databaseConsumerNodeIds: ['model.entry'],
  contentDigest: hash(JSON.stringify({ application: [source], framework: hash('framework\0') })),
  frameworkDigest: hash('framework\0'), sqlDigest: hash('\\set ON_ERROR_STOP on\nSELECT 1;\n'),
  sources: [source], history: { lockScope: 'entries:records', receiptName: 'contract-fixture' },
  execution: { format: 'psql', onErrorStop: true, transactionPolicy: 'drizzle-statement-breakpoints/v1' },
};
assert.deepEqual(validateApplicationPostgresMigrationArtifact(artifact), []);
const digest = digestApplicationPostgresMigrationArtifact(artifact);
assert.equal(digest, digestApplicationPostgresMigrationArtifact(JSON.parse(JSON.stringify(artifact))));
assert.notEqual(digest, digestApplicationPostgresMigrationArtifact({ ...artifact,
  databaseAuthority: { ...artifact.databaseAuthority, configurationDigest: hash('{"replacement":true}') },
}));
assert.ok(validateApplicationPostgresMigrationArtifact({ ...artifact,
  execution: { ...artifact.execution, onErrorStop: false },
}).includes('POSTGRES_MIGRATION_EXECUTION_INVALID'));
assert.throws(() => digestApplicationPostgresMigrationArtifact({ ...artifact, sqlDigest: 'unverified' }), /ARTIFACT_INVALID/);
console.log(JSON.stringify({ status: 'passed', publicContract: true, configurationDigestBound: true, invalidExecutionDenied: true, resourcesStarted: 0 }));
