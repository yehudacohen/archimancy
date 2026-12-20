import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { emitGeneratedApplicationProcessors } from '../src/application-processors/index.js';
import { discoverApplicationGraph } from '../src/pipeline/index.js';

test('discovers and rejects an authored cross-authority native callback', async () => {
  const entrypoint = new URL(
    './fixtures/native-before-commit-authored-cross-authority.ts',
    import.meta.url,
  ).pathname;
  const discovered = await discoverApplicationGraph(
    entrypoint,
    'nativeBeforeCommitAuthoredCrossAuthorityApplication',
  );
  expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
  if (!discovered.ok) return;

  const handler = discovered.value.nodes.find(
    (node) => node.kind === 'commandHandler' && node.beforeCommit,
  );
  expect(handler).toMatchObject({
    kind: 'commandHandler',
    queryBindings: [{
      identifier: 'ForeignAuthority',
      query: { nodeId: 'query.CrossAuthorityRecord.foreignAuthority' },
    }],
  });
  const model = discovered.value.nodes.find(
    (node) => node.kind === 'model' && node.name === 'CrossAuthorityRecord',
  );
  const queryNodeId = handler?.kind === 'commandHandler'
    ? handler.queryBindings?.[0]?.query.nodeId
    : undefined;
  const query = discovered.value.nodes.find(
    (node) => node.kind === 'query' && node.id === queryNodeId,
  );
  expect(model?.kind === 'model' ? model.runtime : undefined).toMatchObject({
    authorityName: 'command-database',
    database: 'shared-physical-database',
    providerNodeId: 'provider.transactional-database',
  });
  expect(query?.kind === 'query' ? query.database : undefined).toMatchObject({
    name: 'command_database',
    providerNodeId: 'provider.transactional-database',
  });
  expect(query?.kind === 'query' ? query.database?.connectionEnvName : undefined).toBe(
    model?.kind === 'model' ? model.runtime?.connectionEnvName : undefined,
  );

  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-c831-authored-authority-'));
  try {
    await expect(emitGeneratedApplicationProcessors({
      graph: discovered.value,
      outDir,
      entrypoint,
      executionTarget: 'local',
    })).rejects.toThrow(/cannot call.*command uses.*view uses.*across database authorities/s);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}, 120_000);
