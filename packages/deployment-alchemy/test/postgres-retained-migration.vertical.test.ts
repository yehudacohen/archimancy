// typecast-file-boundary: fixed compiler-issued fixture graph exercises the
// selected in-process authority boundary before any provider callback.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyApplicationPostgresRetainedMigrationSource } from '@archimancy/compiler/postgres-retained-migration-source';
import type { ApplicationGraph } from '@archimancy/core';
import {
  compileApplicationImplementationExecutionRequirements,
  issueSelectedApplicationImplementationExecution,
} from '@archimancy/deployment-compiler/implementation-contributions';
import {
  type ApplicationArtifactDeploymentNode,
  type ApplicationPostgresMigrationArtifact,
  type ApplicationPostgresRetainedMigrationObservation,
  digestApplicationDeploymentValue,
} from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { createApplicationAssemblyProfileCatalog } from '../../archimancy/src/application-assembly-profiles.js';
import { Database, TransactionalDatabase } from '../../archimancy/src/index.js';
import { applicationMigrationSourceSet, psqlMigrationScript, psqlRetainedAfterFrameworkScript, psqlRetainedDrizzleAdoptionScript, sha256 } from '../../compiler/src/application-migrations/script.js';
import { acquireApplicationAlchemyLease } from '../src/lease.js';
import { applicationLocalPostgresContributor } from '../src/local-postgres-contributor.js';
import {
  type ApplicationPostgresRetainedMigrationRuntimeForTest,
  issueApplicationPostgresRetainedMigrationRuntimeForTest,
  reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest,
} from '../src/postgres-retained-migration-executor.js';

async function fixture(root: string) {
  const migrations = join(root, 'drizzle');
  await mkdir(join(migrations, 'meta'), { recursive: true });
  const sql = 'CREATE TABLE records (id text PRIMARY KEY);\n';
  await writeFile(join(migrations, '0000_records.sql'), sql);
  await writeFile(join(migrations, 'meta', '_journal.json'), JSON.stringify({
    version: '7', dialect: 'postgresql', entries: [
      { idx: 0, version: '7', when: 1_700_000_000_000, tag: '0000_records', breakpoints: true },
    ],
  }));
  const catalog = createApplicationAssemblyProfileCatalog('retained-execution');
  const image = `postgres:17@sha256:${'b'.repeat(64)}`;
  const implementation = Database.postgres.local({ context: 'primary', image });
  const plan = catalog.profile('local', profile => {
    profile.provide(TransactionalDatabase.named('primary'), implementation);
  }).plan();
  const selectedImplementation = plan.implementations[0];
  const binding = plan.bindings[0];
  if (!selectedImplementation || !binding) throw new Error('Missing selected fixture implementation.');
  const providerNodeId = 'provider.retained';
  const modelNodeId = 'model.records';
  const graph = {
    metadata: { name: plan.application },
    nodes: [
      {
        id: providerNodeId, kind: 'provider', interface: 'TransactionalDatabase', implementation: 'local-postgres',
        config: { assemblyBinding: { apiVersion: 'archimancy.assemblyBinding/v1alpha1',
          profile: plan.profile.id, profileDigest: plan.profile.digest, bindingId: binding.id,
          implementationId: selectedImplementation.id,
          configurationDigest: selectedImplementation.identity.configurationDigest },
        transactionalDatabase: selectedImplementation.configuration },
      },
      { id: modelNodeId, kind: 'model', name: 'Record', native: { kind: 'drizzle-table' },
        database: { nodeId: providerNodeId }, runtime: { database: 'primary', authorityName: 'primary' } },
    ],
  } as unknown as ApplicationGraph;
  const resource = { implementationId: selectedImplementation.id, context: 'primary',
    containerName: 'retained-postgres', volumeName: 'retained-postgres-data', image, port: 5432,
    credentialFile: join(root, 'admin'), runtimeBootstrap: { credentialFile: join(root, 'runtime'), scriptFile: join(root, 'bootstrap') } };
  const issued = compileApplicationImplementationExecutionRequirements(plan, [applicationLocalPostgresContributor([{
    implementationId: selectedImplementation.id,
    configurationDigest: selectedImplementation.identity.configurationDigest,
    resources: resource, configuration: [], administratorCredential: { source: 'generated' },
    runtimeCredential: { source: 'generated' },
  }])]);
  const selectionAuthority = issueSelectedApplicationImplementationExecution({ graph, profile: plan.profile.id,
    selectedPlan: plan, requirements: issued.artifact, requirementsDigest: issued.digest,
    selected: [{ graphNodeId: providerNodeId, bindingId: binding.id,
      implementationId: selectedImplementation.id,
      configurationDigest: selectedImplementation.identity.configurationDigest }],
  });
  const sourceSet = await applicationMigrationSourceSet(migrations, migrations);
  if (!sourceSet.sourceHistory) throw new Error('Missing fixture source history.');
  const framework = 'SELECT 1;';
  const frameworkDigest = sha256(`framework\0${framework}`);
  const lockScope = `${plan.application}:primary`;
  const adoption = psqlRetainedDrizzleAdoptionScript('retained', lockScope, sourceSet.sourceHistory);
  const frameworkSql = psqlMigrationScript('retained', lockScope, sourceSet.sources,
    framework, frameworkDigest, [], sourceSet.sourceHistory);
  const afterSources = [{ key: 'catalog.sql', sql: "INSERT INTO records (id) VALUES ('catalog');",
    digest: sha256("application-after-framework\0catalog.sql\0INSERT INTO records (id) VALUES ('catalog');") }];
  const afterFrameworkSql = psqlRetainedAfterFrameworkScript('retained', lockScope, frameworkDigest, afterSources);
  const adoptionSqlPath = join(root, 'adopt.sql');
  const frameworkSqlPath = join(root, 'framework.sql');
  const afterFrameworkSqlPath = join(root, 'after.sql');
  await writeFile(adoptionSqlPath, adoption);
  await writeFile(frameworkSqlPath, frameworkSql);
  await writeFile(afterFrameworkSqlPath, afterFrameworkSql);
  const historyInput = { protocol: sourceSet.sourceHistory.protocol, owner: sourceSet.sourceHistory.owner,
    journalDigest: sourceSet.sourceHistory.journalDigest, descriptorDigest: sourceSet.sourceHistory.descriptorDigest,
    entries: sourceSet.sourceHistory.entries };
  const artifact: ApplicationPostgresMigrationArtifact = {
    schemaVersion: 'archimancy.postgresMigration/v1alpha5', application: plan.application,
    databaseAuthority: { providerNodeId, authorityName: 'primary', implementationId: selectedImplementation.id,
      configurationDigest: selectedImplementation.identity.configurationDigest,
      runtimeAdapter: selectedImplementation.runtimeAdapter },
    databaseConsumerNodeIds: [modelNodeId],
    contentDigest: sha256(JSON.stringify({ application: sourceSet.sources.map(({ key, digest }) => ({ key, digest })),
      framework: frameworkDigest, sourceHistory: historyInput,
      afterFramework: { digest: sha256(JSON.stringify({ phase: 'after-framework', application: afterSources.map(({ key, digest }) => ({ key, digest })) })),
        sources: afterSources.map(({ key, digest }) => ({ key, digest })) } })),
    frameworkDigest, sqlDigest: sha256(frameworkSql),
    sources: [...sourceSet.sources.map(({ key, digest }) => ({ key, digest, phase: 'before-framework' as const })),
      ...afterSources.map(({ key, digest }) => ({ key, digest, phase: 'after-framework' as const }))],
    sourceHistory: sourceSet.sourceHistory,
    retainedExecution: { adoptionSqlDigest: sha256(adoption), afterFrameworkSqlDigest: sha256(afterFrameworkSql),
      reobserveBetweenPhases: true },
    history: { lockScope, receiptName: 'retained' },
    execution: { format: 'drizzle-v7-then-psql/v1', onErrorStop: true,
      transactionPolicy: 'drizzle-journal-v7-then-archimancy-framework/v1',
      frameworkPlacement: 'after-adopted-source-history/v1' },
  };
  const source = await verifyApplicationPostgresRetainedMigrationSource({ artifact,
    artifactDigest: digestApplicationDeploymentValue(artifact), migrationsPath: migrations,
    adoptionSqlPath, frameworkSqlPath, afterFrameworkSqlPath });
  const deploymentArtifact: ApplicationArtifactDeploymentNode = {
    id: 'artifact.retained', kind: 'artifact', contractVersion: 1,
    source: {}, provider: { interface: 'ArtifactBuild', implementation: 'retained-postgres', version: 'v1alpha5' },
    scope: { connectionDigest: sha256('connection') }, capabilities: { strategies: ['direct'], alchemy: true },
    configurationDigest: sha256('configuration'), inputs: {}, outputs: [
      { name: 'immutableReference', type: 'artifactReference', sensitivity: 'public', persistence: 'state' },
      { name: 'digest', type: 'artifactDigest', sensitivity: 'public', persistence: 'state' },
    ], lifecycle: { ownership: 'application', deletion: 'retain', adoption: 'createOnly' },
    spec: {
      artifactType: 'migration', postgresMigration: artifact,
      postgresMigrationDigest: digestApplicationDeploymentValue(artifact),
      databaseConsumerNodeIds: [modelNodeId],
      credentialProjections: [{ target: 'kubernetes', namespace: 'application-system', name: 'primary-app', keys: ['uri'] }],
      sourceDescriptor: {
        format: 'drizzlePostgresV7', migrationsPath: migrations,
        adoptionSqlPath, frameworkSqlPath, afterFrameworkSqlPath,
        logicalReference: `drizzle-postgres-v7:${digestApplicationDeploymentValue(artifact)}`,
      },
    },
  };
  return { graph, plan, issued, selectionAuthority, source, deploymentArtifact };
}

it('executes the complete retained Drizzle, adoption, framework, and separately owned supplement sequence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-selected-sequence-'));
  const f = await fixture(root);
  const lease = await acquireApplicationAlchemyLease(root, {
    key: 'retained-selected-sequence', digest: `sha256:${'d'.repeat(64)}`,
  }, { owner: 'test', ttlMs: 30_000 });
  try {
    const history = f.source.artifact.sourceHistory;
    const after = f.source.artifact.sources.find(source => source.phase === 'after-framework');
    if (!history || !after) throw new Error('Missing retained sequence fixture.');
    const selectedPsqlActions: string[] = [];
    let observation: ApplicationPostgresRetainedMigrationObservation = {
      drizzleLedger: [],
      archimancyHistory: [],
    };
    const runtime = issueApplicationPostgresRetainedMigrationRuntimeForTest({
      readSelectedConnection: async () => ({ uid: 'secret-uid', resourceVersion: '1',
        value: 'postgres://app:password@database:5432/app' }),
      assertConnectionBindingCurrent: async () => {},
      openDatabase: async () => ({
        observe: async () => structuredClone(observation),
        applyDrizzlePending: async () => {
          observation = { ...observation, drizzleLedger: history.entries.map(entry => ({
            hash: entry.hash,
            createdAt: entry.createdAt,
          })) };
        },
        close: async () => {},
      }),
      executePsql: async (sql, _connection, action) => {
        selectedPsqlActions.push(action);
        if (sql === f.source.adoptionSql) {
          observation = { ...observation, adoption: {
            descriptorDigest: history.descriptorDigest,
            entries: history.entries.map(({ key, digest, hash, createdAt }) => ({ key, digest, hash, createdAt })),
          } };
        } else if (sql === f.source.frameworkSql) {
          observation = { ...observation, archimancyHistory: [{
            migrationKind: 'framework',
            migrationKey: f.source.artifact.frameworkDigest,
            digest: f.source.artifact.frameworkDigest,
          }] };
        } else if (sql === f.source.afterFrameworkSql) {
          observation = { ...observation, archimancyHistory: [...observation.archimancyHistory, {
            migrationKind: 'application', migrationKey: after.key, digest: after.digest,
          }] };
        } else {
          throw new Error('Unexpected retained SQL bytes.');
        }
      },
    });
    const execute = () => reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({
      artifact: f.deploymentArtifact,
      lease,
      runtime,
    });
    await expect(execute()).resolves.toMatchObject({ executed: 'apply-drizzle-pending', ready: false });
    await expect(execute()).resolves.toMatchObject({ executed: 'record-exact-adoption', ready: false });
    await expect(execute()).resolves.toMatchObject({ executed: 'apply-archimancy-framework', ready: false });
    await expect(execute()).resolves.toMatchObject({ executed: 'apply-after-framework', ready: true });
    await expect(execute()).resolves.toMatchObject({ executed: 'none', ready: true });
    expect(selectedPsqlActions).toEqual([
      'record-exact-adoption', 'apply-archimancy-framework', 'apply-after-framework',
    ]);
  } finally {
    await lease.release();
    await rm(root, { recursive: true, force: true });
  }
});

it('uses the actual selected executor, rejects connection substitution, and never calls an effect', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-selected-connection-'));
  const f = await fixture(root);
  const lease = await acquireApplicationAlchemyLease(root, {
    key: 'retained-selected-connection', digest: `sha256:${'a'.repeat(64)}`,
  }, { owner: 'test', ttlMs: 30_000 });
  try {
    let reads = 0;
    let effectCalls = 0;
    const runtime = issueApplicationPostgresRetainedMigrationRuntimeForTest({
      readSelectedConnection: async () => ({ uid: 'secret-uid', resourceVersion: String(++reads),
        value: 'postgres://app:password@database:5432/app' }),
      assertConnectionBindingCurrent: async () => {},
      openDatabase: async () => ({
        observe: async () => ({ drizzleLedger: [], archimancyHistory: [] }),
        applyDrizzlePending: async () => { effectCalls++; },
        close: async () => {},
      }),
      executePsql: async () => { effectCalls++; },
    });
    await expect(reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({
      artifact: f.deploymentArtifact, lease, runtime,
    })).rejects.toThrow('POSTGRES_RETAINED_MIGRATION_CONNECTION_CHANGED');
    expect(effectCalls).toBe(0);
  } finally {
    await lease.release();
    await rm(root, { recursive: true, force: true });
  }
});

it('canonicalizes one explicit connection authority for both database clients and rejects ambient identity fallback', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-canonical-connection-'));
  const f = await fixture(root);
  const lease = await acquireApplicationAlchemyLease(root, {
    key: 'retained-canonical-connection', digest: `sha256:${'e'.repeat(64)}`,
  }, { owner: 'test', ttlMs: 30_000 });
  try {
    const history = f.source.artifact.sourceHistory;
    if (!history) throw new Error('Missing retained source history.');
    const connections: string[] = [];
    let observation: ApplicationPostgresRetainedMigrationObservation = {
      drizzleLedger: history.entries.map(entry => ({
        hash: entry.hash,
        createdAt: entry.createdAt,
      })),
      archimancyHistory: [],
    };
    const runtime = issueApplicationPostgresRetainedMigrationRuntimeForTest({
      readSelectedConnection: async () => ({ uid: 'secret-uid', resourceVersion: '1',
        value: 'postgres://app:password@database/app' }),
      assertConnectionBindingCurrent: async () => {},
      openDatabase: async (connection) => {
        connections.push(connection);
        return {
          observe: async () => structuredClone(observation),
          applyDrizzlePending: async () => {},
          close: async () => {},
        };
      },
      executePsql: async (_sql, connection) => {
        connections.push(connection);
        observation = { ...observation, adoption: {
          descriptorDigest: history.descriptorDigest,
          entries: history.entries.map(({ key, digest, hash, createdAt }) => ({ key, digest, hash, createdAt })),
        } };
      },
    });
    await expect(reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({
      artifact: f.deploymentArtifact, lease, runtime,
    })).resolves.toMatchObject({ executed: 'record-exact-adoption' });
    expect(connections).toEqual([
      'postgresql://app:password@database:5432/app?application_name=archimancy-retained-migration&gssencmode=disable&sslmode=disable',
      'postgresql://app:password@database:5432/app?application_name=archimancy-retained-migration&gssencmode=disable&sslmode=disable',
    ]);

    let opened = 0;
    const ambientFallback = issueApplicationPostgresRetainedMigrationRuntimeForTest({
      readSelectedConnection: async () => ({ uid: 'secret-uid', resourceVersion: '1',
        value: 'postgres://database/app' }),
      assertConnectionBindingCurrent: async () => {},
      openDatabase: async () => {
        opened++;
        throw new Error('must not open');
      },
      executePsql: async () => { throw new Error('must not execute'); },
    });
    await expect(reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({
      artifact: f.deploymentArtifact, lease, runtime: ambientFallback,
    })).rejects.toThrow('POSTGRES_RETAINED_MIGRATION_CONNECTION_INVALID');
    expect(opened).toBe(0);
  } finally {
    await lease.release();
    await rm(root, { recursive: true, force: true });
  }
});

it('captures issued effects, rejects source substitution, and never retries an unknown outcome', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-selected-effect-'));
  const f = await fixture(root);
  const lease = await acquireApplicationAlchemyLease(root, {
    key: 'retained-selected-effect', digest: `sha256:${'b'.repeat(64)}`,
  }, { owner: 'test', ttlMs: 30_000 });
  try {
    const secret = { uid: 'secret-uid', resourceVersion: '1',
      value: 'postgres://app:password@database:5432/app' };
    let selectedEffectCalls = 0;
    let replacementEffectCalls = 0;
    let mutateSource = true;
    const dependencies: { -readonly [Key in keyof ApplicationPostgresRetainedMigrationRuntimeForTest]:
      ApplicationPostgresRetainedMigrationRuntimeForTest[Key] } = {
      readSelectedConnection: async () => secret,
      assertConnectionBindingCurrent: async () => {
        if (mutateSource) {
          mutateSource = false;
          await writeFile(f.source.frameworkSqlPath, 'SELECT substituted;');
        }
      },
      openDatabase: async () => ({
        observe: async () => ({ drizzleLedger: [], archimancyHistory: [] }),
        applyDrizzlePending: async (snapshotPath) => {
          selectedEffectCalls++;
          expect(await readFile(join(snapshotPath, 'meta', '_journal.json'), 'utf8')).toBe(f.source.drizzleJournal);
          const first = f.source.drizzleSources[0];
          if (!first) throw new Error('Missing retained Drizzle source.');
          expect(await readFile(join(snapshotPath, first.key), 'utf8')).toBe(first.sql);
          throw new Error('unknown provider outcome');
        },
        close: async () => {},
      }),
      executePsql: async () => { selectedEffectCalls++; },
    };
    const runtime = issueApplicationPostgresRetainedMigrationRuntimeForTest(dependencies);
    dependencies.openDatabase = async () => ({
      observe: async () => ({ drizzleLedger: [], archimancyHistory: [] }),
      applyDrizzlePending: async () => { replacementEffectCalls++; },
      close: async () => {},
    });
    await expect(reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({
      artifact: f.deploymentArtifact, lease, runtime,
    })).rejects.toThrow('POSTGRES_RETAINED_MIGRATION_SOURCE_DRIFT');
    expect(selectedEffectCalls).toBe(0);
    expect(replacementEffectCalls).toBe(0);

    await writeFile(f.source.frameworkSqlPath, f.source.frameworkSql);
    await expect(reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({
      artifact: f.deploymentArtifact, lease, runtime,
    })).rejects.toThrow('unknown provider outcome');
    expect(selectedEffectCalls).toBe(1);
    expect(replacementEffectCalls).toBe(0);
  } finally {
    await lease.release();
    await rm(root, { recursive: true, force: true });
  }
});

it('rejects caller-shaped runtime and no-op lease capabilities at the selected executor boundary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-nominal-capabilities-'));
  try {
    const f = await fixture(root);
    const dependencies = {
      readSelectedConnection: async () => ({ uid: 'secret-uid', resourceVersion: '1',
        value: 'postgres://app:password@database:5432/app' }),
      assertConnectionBindingCurrent: async () => {},
      openDatabase: async () => ({
        observe: async () => ({ drizzleLedger: [], archimancyHistory: [] }),
        applyDrizzlePending: async () => {},
        close: async () => {},
      }),
      executePsql: async () => {},
    };
    const fakeLease = {
      identity: { key: 'fake', digest: `sha256:${'c'.repeat(64)}` }, owner: 'caller', token: 'caller',
      acquiredAt: new Date().toISOString(), assertCurrent: async () => {}, heartbeat: async () => {}, release: async () => {},
    };
    await expect(reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({
      artifact: f.deploymentArtifact, lease: fakeLease, runtime: dependencies,
    })).rejects.toThrow('POSTGRES_RETAINED_MIGRATION_RUNTIME_INVALID');
    await expect(reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({
      artifact: f.deploymentArtifact, lease: fakeLease,
      runtime: issueApplicationPostgresRetainedMigrationRuntimeForTest(dependencies),
    })).rejects.toThrow('POSTGRES_RETAINED_MIGRATION_ISSUED_LEASE_REQUIRED');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
