import { mkdtemp, mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationMigrations } from '../src/application-migrations/index.js';
import { nativeMigrationGraph } from './fixtures/native-migration-graph.js';

it('refuses to manufacture Kubernetes migration resources for an unresolved native provider connection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-native-projection-'));
  await mkdir(join(root, 'drizzle'));
  await writeFile(join(root, 'drizzle', '0001_cards.sql'), 'CREATE TABLE cards (id text PRIMARY KEY);');
  const original = nativeMigrationGraph('./drizzle');
  const graph = {
    ...original,
    nodes: original.nodes.map(node => {
      if (node.kind !== 'model' || !node.runtime) return node;
      const { clusterName: _cluster, secretName: _secret, secretKey: _key, secretNamespace: _namespace, ...runtime } = node.runtime;
      // typecast: the fixture selects the provider-reference connection union without Kubernetes fields.
      return { ...node, runtime: { ...runtime, connectionKind: 'provider' as const, providerNodeId: node.database.nodeId } };
    }),
  };
  const outDir = join(root, 'out');
  await expect(emitGeneratedApplicationMigrations({ graph, entrypoint: join(root, 'app.ts'), outDir })).rejects.toThrow(/selected implementation plan/);
  await expect(stat(outDir)).resolves.toBeDefined();
});
