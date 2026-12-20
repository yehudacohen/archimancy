import { createHash } from 'node:crypto';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Neutral, private test copy; not a real released-state capture or receipt. */
export async function createReleasedV071SourceSnapshot(parent: string, application: string,
  sourceGraphPath = '.archimancy/deploy/typekro/application-deployment-graph.json') {
  const root = join(parent, 'released-v071-snapshot');
  const identity = { connection: { provider: 'kubernetes', cluster: 'local', digest: `sha256:${'a'.repeat(64)}` },
    application, controlPlaneNamespace: 'archimancy-system', instance: 'example', profile: 'local' };
  const fields = [identity.connection.provider, identity.connection.cluster, identity.connection.digest,
    identity.application, identity.controlPlaneNamespace, identity.instance];
  const canonical = fields.map(field => `${new TextEncoder().encode(field).length}:${field}`).join('|');
  const digest = `sha256:${createHash('sha256').update(JSON.stringify({ canonical })).digest('hex')}`;
  const safeApplication = application.toLowerCase().replace(/[^a-z0-9-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 28);
  const key = `archimancy-${safeApplication || 'application'}-${digest.slice(7, 31)}`;
  const graph = { apiVersion: 'archimancy.deploymentGraph/v1alpha1', kind: 'ApplicationDeploymentGraph',
    metadata: { identity, strategy: 'kro' }, nodes: [], edges: [] };
  const directories = [root, join(root, 'identities'), join(root, 'alchemy-state'),
    join(root, 'alchemy-state', key), join(root, 'alchemy-state', key, 'installation')];
  for (const directory of directories) await mkdir(directory, { mode: 0o700 });
  const graphPath = join(root, 'application-deployment-graph.json');
  const manifestPath = join(root, 'snapshot.json');
  const identityPath = join(root, 'identities', `${key}.json`);
  const resourcePath = join(root, 'alchemy-state', key, 'installation', 'cmVzb3VyY2U.json');
  const files = [manifestPath, graphPath, identityPath, resourcePath];
  await writeFile(manifestPath, JSON.stringify({ apiVersion: 'archimancy.releasedSourceSnapshot/v1alpha1',
    releaseCommit: '3d482707d70e868c9e20267650c9ebfda573bc98', application, sourceGraphPath }));
  await writeFile(graphPath, JSON.stringify(graph));
  await writeFile(identityPath, JSON.stringify({ version: 2, key, digest, canonical, identity, strategy: 'kro' }));
  await writeFile(resourcePath, 'opaque-resource-body-not-read');
  for (const file of files) await chmod(file, 0o400);
  for (const directory of [...directories].reverse()) await chmod(directory, 0o500);
  return { root, key, graph, graphPath, files, directories,
    async reopen() { for (const directory of directories) await chmod(directory, 0o700).catch(() => undefined); },
    async rewriteGraph(value: unknown) {
      await chmod(graphPath, 0o600);
      try { await writeFile(graphPath, JSON.stringify(value)); } finally { await chmod(graphPath, 0o400); }
    } };
}
