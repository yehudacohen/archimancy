import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, Database, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { applicationImplementationWorkloadConnections } from '@archimancy/deployment-compiler';
import { applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../../compiler/src/application-http/index.js';
import { readLocalRuntimeArtifacts } from '../src/local-development-command.js';

it('preserves exact database membership through the real digest-verifying artifact decoder', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-database-membership-'));
  try {
    const source = join(root, 'http.mjs');
    const contents = 'export const ready = true;\n';
    await writeFile(source, contents);
    const digest = `sha256:${createHash('sha256').update(contents).digest('hex')}`;
    const manifest = join(root, 'typekro-composition.json');
    const write = (databaseConsumerNodeIds: unknown, executionNodeIds?: readonly string[]) => writeFile(manifest, JSON.stringify({
      apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
      spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, http: [{ name: 'api', serverId: 'server.api', source, digest, databaseConsumerNodeIds, ...(executionNodeIds !== undefined ? { executionNodeIds } : {}) }] },
    }));
    for (const members of [[], ['model.Z', 'model.A']]) {
      await write(members);
      const [artifact] = await readLocalRuntimeArtifacts(manifest, root);
      expect(artifact?.databaseConsumerNodeIds).toEqual([...members].sort());
      expect(artifact?.digest).toBe(digest);
      expect(artifact?.executionNodeIds).toBeUndefined();
    }
    await write([], []);
    expect((await readLocalRuntimeArtifacts(manifest, root))[0]?.executionNodeIds).toEqual([]);
    for (const invalid of [null, 'model.A', [''], [17], ['model.A', 'model.A']]) {
      await write(invalid);
      await expect(readLocalRuntimeArtifacts(manifest, root)).rejects.toThrow(/databaseConsumerNodeIds/);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('retains real emitted HTTP database membership through decoding and workload grouping', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-emitted-membership-'));
  try {
    const application = app('decoded-http', { namespace: 'decoded-http' });
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter', application: 'decoded-http', subject: 'reader', audience: ['decoded-http'],
      catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
    }));
    const requirement = TransactionalDatabase.named('records');
    const implementation = Database.postgres.local();
    const provider = application.provide(requirement, implementation);
    application.profile('local', profile => { profile.provide(requirement, implementation); });
    const records = pgTable('records', { id: text('id').primaryKey() });
    const database = application.database.bind('records', { provider, schema: { records } });
    application.model(records, { name: 'Record', database });
    application.http('reader').post('ready', '/ready', { internal: true,
      input: type({}), output: type({ ready: 'boolean' }),
    }, async () => ({ ready: true })).public();
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected authored graph.');
    const emitted = await emitGeneratedApplicationHttpServers({
      graph, outDir: root, entrypoint: import.meta.filename, executionTarget: 'local',
    });
    const worker = emitted[0];
    if (!worker) throw new Error('Expected emitted HTTP worker.');
    expect(worker.databaseConsumerNodeIds).toEqual(['model.record']);
    // Use actual emitted bytes/digest and metadata. This isolates the decoder
    // boundary; full pipeline manifest serialization has its own regression.
    const manifest = join(root, 'typekro-composition.json');
    await writeFile(manifest, JSON.stringify({
      apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
      spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, http: [{ name: worker.name, serverId: worker.serverId,
        source: worker.sourcePath, digest: worker.digest,
        executionNodeIds: [worker.serverId], databaseConsumerNodeIds: worker.databaseConsumerNodeIds,
        runtimeEndpoints: worker.runtimeEndpoints, frameworkCredentials: worker.frameworkCredentials,
      }] },
    }));
    const artifacts = await readLocalRuntimeArtifacts(manifest, root);
    const artifactIds = artifacts.map(applicationRuntimeArtifactId);
    const grouped = applicationImplementationWorkloadConnections({
      graph, plan: application.implementationPlan('local'), artifacts,
      placements: [{ workloadIdentity: 'http.reader', artifactIds,
        executionNodeIds: [worker.serverId], environmentScopes: [{ identity: 'worker', artifactIds }],
      }],
    });
    expect(grouped.flatMap(assignment => assignment.consumers.map(origin => origin.connection.consumerNodeId))).toEqual(['model.record']);
    expect(grouped[0]?.consumers[0]?.artifactDigest).toBe(worker.digest);
    await writeFile(worker.sourcePath, '// replaced artifact bytes');
    await expect(readLocalRuntimeArtifacts(manifest, root)).rejects.toThrow(/digest mismatch/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
