// typecast-file-boundary: The neutral migration record is structurally validated before typed projection.
import { dirname, resolve } from 'node:path';
import { type ApplicationGraph, type ApplicationImplementationPlan, type ApplicationModelNode, sameApplicationTransactionalDatabase } from '@archimancy/core';
import { type ApplicationArtifactRequirement, applicationImplementationRuntimeConnections } from '@archimancy/deployment-compiler';
import { type ApplicationPostgresMigrationArtifact, type DeploymentJsonObject, digestApplicationDeploymentValue, isApplicationRetainedPostgresMigration, validateApplicationPostgresMigrationArtifact } from '@archimancy/deployment-contract';
import { applicationMigrationNativeTables, applicationMigrationSourceDeclaration, sha256 } from './script.js';

/** @internal Compiler bundle projection; does not read bytes or admit execution. */
export function applicationPostgresMigrationArtifactRequirement(options: {
  readonly id: string;
  readonly name: string;
  readonly entry: DeploymentJsonObject;
  readonly manifestPath?: string;
  readonly graph: ApplicationGraph;
  readonly plan: ApplicationImplementationPlan | undefined;
}): ApplicationArtifactRequirement {
  const { entry, graph, plan, manifestPath } = options;
  const pathFromManifest = (path: string) => manifestPath === undefined ? path : resolve(dirname(manifestPath), path);
  const object = (value: unknown): value is DeploymentJsonObject => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  if (validateApplicationPostgresMigrationArtifact(entry.postgresMigration).length > 0) throw new Error('Invalid provider-native migration artifact.');
  const migration = entry.postgresMigration as ApplicationPostgresMigrationArtifact;
  const native = migration.schemaVersion === 'archimancy.postgresMigration/v1alpha4' ? migration.nativeSnapshot
    : migration.schemaVersion === 'archimancy.postgresMigration/v1alpha3' ? migration.nativeParticipant : undefined;
  const retained = isApplicationRetainedPostgresMigration(migration);
  const orderedSupplemental = migration.schemaVersion === 'archimancy.postgresMigration/v1alpha6';
  const fullDigest = digestApplicationDeploymentValue(migration);
  if (entry.postgresMigrationDigest !== fullDigest || entry.sqlDigest !== migration.sqlDigest
    || entry.databaseProviderId !== migration.databaseAuthority.providerNodeId
    || entry.digest !== migration.contentDigest || (!native && entry.container !== undefined)
    || typeof entry.source !== 'string' || !entry.source.trim()) throw new Error('Provider-native migration artifact binding mismatch.');
  const retainedAdoption = entry.retainedAdoption;
  const retainedAfterFramework = entry.retainedAfterFramework;
  const retainedSupplemental = entry.retainedSupplemental;
  if (retained) {
    if (typeof entry.drizzleMigrationsPath !== 'string' || !entry.drizzleMigrationsPath.trim()
      || !object(retainedAdoption)
      || typeof retainedAdoption.source !== 'string' || !retainedAdoption.source.trim()
      || retainedAdoption.sqlDigest !== migration.retainedExecution?.adoptionSqlDigest) {
      throw new Error('Retained Drizzle migration artifact binding mismatch.');
    }
    const expectedAfterDigest = migration.retainedExecution?.afterFrameworkSqlDigest;
    if (expectedAfterDigest !== undefined) {
      if (!object(retainedAfterFramework)
        || typeof retainedAfterFramework.source !== 'string' || !retainedAfterFramework.source.trim()
        || retainedAfterFramework.sqlDigest !== expectedAfterDigest) {
        throw new Error('Retained Drizzle afterFramework artifact binding mismatch.');
      }
    } else if (retainedAfterFramework !== undefined) {
      throw new Error('Retained Drizzle afterFramework artifact binding mismatch.');
    }
    if (orderedSupplemental) {
      const journalKeys = new Set(migration.sourceHistory?.entries.map(source => source.key) ?? []);
      const expected = migration.sources.filter(source => source.phase === 'before-framework' && !journalKeys.has(source.key));
      if (!Array.isArray(retainedSupplemental) || retainedSupplemental.length !== expected.length
        || retainedSupplemental.some((source, index) => !object(source) || source.key !== expected[index]?.key
          || typeof source.source !== 'string' || !source.source.trim()
          || source.sqlDigest !== migration.retainedExecution?.supplementalSqlDigests?.[expected[index]?.key ?? ''])) {
        throw new Error('Retained ordered supplemental artifact binding mismatch.');
      }
    } else if (retainedSupplemental !== undefined) throw new Error('Journal-only artifact cannot carry ordered supplemental execution inputs.');
  } else if (entry.drizzleMigrationsPath !== undefined || retainedAdoption !== undefined
    || retainedAfterFramework !== undefined || retainedSupplemental !== undefined) {
    throw new Error('Ordinary migration artifact cannot carry retained Drizzle execution inputs.');
  }
  if (!plan || migration.application !== graph.metadata.name) throw new Error('Provider-native migration requires its selected application plan.');
  const models = graph.nodes.filter((node): node is ApplicationModelNode => node.kind === 'model'
    && node.native?.kind === 'drizzle-table' && node.runtime?.nativeRelational !== undefined
    && sameApplicationTransactionalDatabase(graph, node.database.nodeId, migration.databaseAuthority.providerNodeId)
    && (node.runtime.authorityName ?? node.runtime.database) === migration.databaseAuthority.authorityName);
  if (JSON.stringify(models.map(model => model.id).sort()) !== JSON.stringify([...migration.databaseConsumerNodeIds].sort())) {
    throw new Error('Provider-native migration does not cover its complete model authority.');
  }
  if (migration.nativeSnapshot && JSON.stringify(migration.nativeSnapshot.nativeTables) !== JSON.stringify(applicationMigrationNativeTables(graph,
    migration.databaseAuthority.providerNodeId, migration.databaseAuthority.authorityName))) throw new Error('Native migration protected tables do not match its complete current model authority.');
  const retainedConnections = retained ? models.flatMap((model) => {
    const runtime = model.runtime;
    const namespace = runtime?.connectionKind === 'provider'
      ? undefined
      : runtime?.secretNamespace ?? graph.metadata.namespace;
    return runtime?.connectionKind !== 'provider' && typeof runtime?.secretName === 'string'
      && runtime.secretName.trim() && typeof runtime.secretKey === 'string' && runtime.secretKey.trim()
      && typeof namespace === 'string' && namespace.trim()
      ? [{ target: 'kubernetes' as const, namespace, name: runtime.secretName, keys: [runtime.secretKey] }]
      : [];
  }) : [];
  if (retainedConnections.length > 0
    && (retainedConnections.length !== models.length
      || new Set(retainedConnections.map(connection => JSON.stringify(connection))).size !== 1)) {
    throw new Error('Retained Drizzle migration has conflicting selected private connection projections.');
  }
  const connections = applicationImplementationRuntimeConnections(graph, plan);
  let declaration: string | undefined;
  for (const id of migration.databaseConsumerNodeIds) {
    const model = graph.nodes.find(node => node.id === id);
    const connection = connections.find(candidate => candidate.consumerNodeId === id);
    if (model?.kind !== 'model' || !model.runtime || !model.native?.artifact.migrations
      || !sameApplicationTransactionalDatabase(graph, model.database.nodeId, migration.databaseAuthority.providerNodeId)
      || Boolean(model.native.artifact.migrations.afterFramework)
        !== (migration.schemaVersion === 'archimancy.postgresMigration/v1alpha2'
          || (retained
            && migration.retainedExecution?.afterFrameworkSqlDigest !== undefined))
      || (model.native.artifact.migrations.digest !== undefined && model.native.artifact.migrations.digest !== migration.contentDigest)
      || (model.runtime.authorityName ?? model.runtime.database) !== migration.databaseAuthority.authorityName
      || !connection || connection.implementationId !== migration.databaseAuthority.implementationId
      || connection.configurationDigest !== migration.databaseAuthority.configurationDigest
      || connection.runtimeAdapter !== migration.databaseAuthority.runtimeAdapter) {
      throw new Error('Provider-native migration does not match selected model authority.');
    }
    const sources = model.native.artifact.migrations;
    if (native) {
      const recovery = sources.recovery;
      if (!recovery || recovery.key !== native.key || recovery.mapping.digest !== native.mappingDigest
        || ('participants' in native
          ? JSON.stringify([...new Set(native.participants.map(participant => participant.operationId))].sort()) !== JSON.stringify(recovery.operations.map(operation => operation.operationId).sort())
          : recovery.operations.length !== 1 || recovery.operations[0]?.operationId !== native.operationId)
        || JSON.stringify(recovery.admission.token) !== JSON.stringify(native.admission.token)
        || JSON.stringify(recovery.admission.verification) !== JSON.stringify(native.admission.verification)
        || JSON.stringify(recovery.admission.context) !== JSON.stringify(native.admission.context)) {
        throw new Error('Native migration does not match its declared recovery participant and private admission.');
      }
    } else if (sources.recovery) throw new Error('Ordinary psql artifact cannot consume a native recovery declaration.');
    const currentDeclaration = applicationMigrationSourceDeclaration(sources);
    if (declaration !== undefined && currentDeclaration !== declaration) throw new Error('Provider-native migration has conflicting committed source declarations.');
    declaration = currentDeclaration;
    if (sources.afterFramework?.digest !== undefined) {
      const afterDigest = sha256(JSON.stringify({ phase: 'after-framework',
        application: migration.sources.filter(source => source.phase === 'after-framework').map(({ key, digest }) => ({ key, digest })) }));
      if (sources.afterFramework.digest !== afterDigest) throw new Error('Provider-native migration afterFramework digest does not match its model authority.');
    }
  }
  if (native) {
    const container = entry.container;
    if (!object(container)
      || Object.entries(native.container).some(([key, value]) => key !== 'nodeImage' && JSON.stringify(container[key]) !== JSON.stringify(value))) {
      throw new Error('Native migration OCI closure does not match its versioned participant.');
    }
    // Existing generic OCI lowering, not the provider-native psql executor.
    // Keep the versioned record in the authenticated source descriptor.
    return { id: options.id, artifactType: 'migration', name: options.name, sourceDigest: native.container.sourceDigest,
      sourceDescriptor: { format: 'ociImage', contextPath: pathFromManifest(native.container.contextPath), dockerfilePath: pathFromManifest(native.container.dockerfilePath),
        baseImage: native.container.baseImage, command: native.container.command, postgresMigration: { ...migration },
        postgresMigrationDigest: fullDigest, preparedSqlPath: pathFromManifest(entry.source), sqlDigest: migration.sqlDigest,
        moduleDigest: native.moduleDigest },
      databaseConsumerNodeIds: migration.databaseConsumerNodeIds, executionNodeIds: [],
      credentialProjections: [native.admission.token, native.admission.verification, native.admission.context]
        .map(reference => ({ target: 'kubernetes', namespace: reference.namespace, name: reference.name, keys: [reference.key] })),
      logicalReference: native.container.image };
  }
  if (retained) {
    const adoption = retainedAdoption as { readonly source: string; readonly sqlDigest: string };
    const after = retainedAfterFramework as { readonly source: string; readonly sqlDigest: string } | undefined;
    return {
      id: options.id, artifactType: 'migration', name: options.name, sourceDigest: fullDigest,
      sourceDescriptor: {
        format: 'drizzlePostgresV7', migrationsPath: pathFromManifest(entry.drizzleMigrationsPath as string),
        ...(orderedSupplemental && Array.isArray(retainedSupplemental) ? { supplementalSqlPaths: retainedSupplemental.map(source => {
          if (!object(source)) throw new Error('Supplemental source descriptor is invalid.');
          const key = source.key; const path = source.source;
          if (typeof key !== 'string' || typeof path !== 'string') throw new Error('Supplemental source descriptor is invalid.');
          return { key, path: pathFromManifest(path) };
        }) } : {}),
        descriptorDigest: migration.sourceHistory?.descriptorDigest ?? '',
        adoptionSqlPath: pathFromManifest(adoption.source), adoptionSqlDigest: adoption.sqlDigest,
        frameworkSqlPath: pathFromManifest(entry.source), frameworkSqlDigest: migration.sqlDigest,
        ...(after ? { afterFrameworkSqlPath: pathFromManifest(after.source), afterFrameworkSqlDigest: after.sqlDigest } : {}),
        postgresMigration: { ...migration }, postgresMigrationDigest: fullDigest,
      },
      postgresMigration: migration, postgresMigrationDigest: fullDigest,
      databaseConsumerNodeIds: migration.databaseConsumerNodeIds, executionNodeIds: [],
      ...(retainedConnections[0] ? { credentialProjections: [retainedConnections[0]] } : {}),
      logicalReference: `drizzle-postgres-v7:${fullDigest}`,
    };
  }
  return {
    id: options.id, artifactType: 'migration', name: options.name, sourceDigest: fullDigest,
    sourceDescriptor: { format: 'psql', sourcePath: pathFromManifest(entry.source), sqlDigest: migration.sqlDigest },
    postgresMigration: migration, postgresMigrationDigest: fullDigest,
    databaseConsumerNodeIds: migration.databaseConsumerNodeIds, executionNodeIds: [],
    logicalReference: `psql:${fullDigest}`,
  };
}
