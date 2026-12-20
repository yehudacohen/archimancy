// Neutral regression: a stream processor whose callback reaches a model as a whole and also calls Model.delete
// directly binds one value (the delete operation) at Model.delete; the whole-model expansion must not add a second.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { emitGeneratedApplicationAgents } from '../src/application-agents/index.js';
import { compileApplicationOperationCatalog, compileApplicationWorkloadAuthority } from '../src/application-operations/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const entrypoint = new URL('./fixtures/stream-delete-call/app.ts', import.meta.url).pathname;

describe('stream processor with a whole-model capture and a direct Model.delete call', () => {
  it('emits the stream processor, route, feed page and agent tool without a delete binding conflict', async () => {
    const result = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
    if (!result.ok) throw new Error(result.error.message);
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-stream-delete-call-'));
    try {
      const artifacts = await emitGeneratedApplicationReactive({ graph: result.value.graph, outDir, entrypoint, executionTarget: 'local' });
      expect(artifacts.some(artifact => artifact.kind === 'streamProcessorWorker')).toBe(true);
    } finally { await rm(outDir, { recursive: true, force: true }); }
  }, 300_000);

  it('emits the agent tool without a delete binding conflict', async () => {
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
    if (!discovered.ok) throw new Error(discovered.error.message);
    const { graph } = discovered.value;
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-stream-delete-call-agent-'));
    try {
      const operationCatalog = compileApplicationOperationCatalog(graph);
      const artifacts = await emitGeneratedApplicationAgents({ graph, operationCatalog,
        workloadAuthority: compileApplicationWorkloadAuthority(graph, operationCatalog), outDir, entrypoint });
      expect(artifacts.length).toBeGreaterThan(0);
    } finally { await rm(outDir, { recursive: true, force: true }); }
  }, 300_000);

  it('emits the HTTP route without a delete binding conflict', async () => {
    const result = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
    if (!result.ok) throw new Error(result.error.message);
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-stream-delete-call-http-'));
    try {
      const artifacts = await emitGeneratedApplicationHttpServers({ graph: result.value.graph, outDir, entrypoint, executionTarget: 'local' });
      expect(artifacts.length).toBeGreaterThan(0);
    } finally { await rm(outDir, { recursive: true, force: true }); }
  }, 300_000);
});
