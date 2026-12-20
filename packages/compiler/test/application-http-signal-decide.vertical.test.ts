// typecast-file-boundary: the discovered graph's nodes are narrowed by their kind discriminants before assertions.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const entrypoint = new URL('./fixtures/signal-decide/app.ts', import.meta.url).pathname;

it('binds a route that decides a signal to the gateway keeping it, which admits only that route\'s signed decision', async () => {
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph } = discovered.value;
  const stream = graph.nodes.find(node => node.kind === 'stream' && node.signal?.id === 'neutral.approve-team.v1');
  const server = graph.nodes.find(node => node.kind === 'server');
  const route = server?.kind === 'server' ? server.routes.find(candidate => candidate.id === 'approve') : undefined;
  expect(route?.functionNative?.signalBindings).toEqual([{ identifier: 'ApproveTeam', signal: { nodeId: stream?.id } }]);
  const root = await mkdtemp(join(tmpdir(), 'archimancy-signal-decide-'));
  try {
    const [http] = await emitGeneratedApplicationHttpServers({ graph, outDir: join(root, 'http'), entrypoint, executionTarget: 'local' });
    if (!http) throw new Error('Expected the HTTP host.');
    const host = await readFile(join(http.sourcePath, '..', 'http.generated.ts'), 'utf8');
    expect(host).toContain('createApplicationHttpSignalRuntime');
    expect(host).toContain('signalHandle("neutral.approve-team.v1")');
    const reactive = await emitGeneratedApplicationReactive({ graph, outDir: join(root, 'reactive'), entrypoint, executionTarget: 'local' });
    const keeper = reactive.find(artifact => artifact.kind === 'queryGateway' && http.runtimeEndpoints.some(endpoint => endpoint.nodeId === artifact.nodeId));
    if (!keeper) throw new Error('Expected the route to depend on the gateway keeping the signal.');
    const gateway = await readFile(join(root, 'reactive', keeper?.name ?? '', 'gateway.generated.ts'), 'utf8');
    expect(gateway).toContain('verifyApplicationHttpSignalAdmission');
    expect(gateway).toContain(JSON.stringify({ 'neutral.approve-team.v1': ['archimancy://http/api/operations/approve'] }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 240_000);

it('names the gateway to deploy when the signal\'s subscription sits on a gateway without a workload', async () => {
  const undeployed = new URL('./fixtures/signal-decide-undeployed/app.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(undeployed, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const root = await mkdtemp(join(tmpdir(), 'archimancy-signal-decide-undeployed-'));
  try {
    await expect(emitGeneratedApplicationHttpServers({ graph: discovered.value.graph, outDir: root, entrypoint: undeployed, executionTarget: 'local' }))
      .rejects.toThrow(/subscription neutral-pending-teams is on gateway neutral-public, which has no deployment\. Give gateway neutral-public a deployment/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 240_000);
