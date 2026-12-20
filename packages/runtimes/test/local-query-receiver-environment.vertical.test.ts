import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../../compiler/src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../../compiler/src/pipeline/index.js';

it('requires of a Local query receiver only the secrets its generated source reads', async () => {
  const entrypoint = new URL('./fixtures/local-query-receiver.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-local-query-receiver-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph: discovered.value.graph, outDir, entrypoint, executionTarget: 'local' });
    const receiver = artifacts.find(artifact => artifact.nodeId === 'gateway.api-http-query-receiver');
    if (!receiver) throw new Error('Expected the HTTP query receiver');
    const source = await readFile(join(dirname(receiver.sourcePath), 'gateway.generated.ts'), 'utf8');
    const required = receiver.requiredNativeEnvironment?.environmentNames ?? [];
    expect(required.length).toBeGreaterThan(0);
    // Local issues a workload the framework secrets its source reads; a requirement it never reads stays unissued.
    expect(required.filter(name => !source.includes(JSON.stringify(name)))).toEqual([]);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}, 120_000);
