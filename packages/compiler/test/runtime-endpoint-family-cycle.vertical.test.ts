// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { emitGeneratedApplicationAgents } from '../src/application-agents/index.js';
import { compileApplicationMcpPlacementRoutes } from '../src/application-mcp/index.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { assertLocalRuntimeProcessReadinessAcyclic } from '../../deployment-compiler/src/local-runtime-process-readiness.js';

it('validates real agent query/tool and public MCP receiver edges without a WorkflowGateway', async () => {
  const fixture = new URL('./fixtures/runtime-endpoint-family-app.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(fixture, 'endpointFamilyProof');
  if (!discovered.ok) throw new Error(discovered.error.message);
  const graph = discovered.value.graph, root = await mkdtemp(join(tmpdir(), 'neutral-family-cycle-'));
  try {
    const agents = await emitGeneratedApplicationAgents({ graph, entrypoint: fixture, outDir: root });
    const agent = agents[0]; if (!agent) throw new Error('Missing genuine agent emission');
    expect(agent.runtimeEndpoints.length).toBeGreaterThan(0);
    const routes = compileApplicationMcpPlacementRoutes(graph, compileApplicationOperationCatalog(graph));
    expect(routes.length).toBeGreaterThan(0);
    // typecast: Actual producer endpoint tables retain their distinct owner/receiver tuple types.
    for (const [owner, receivers] of [
      [agent.agentId, agent.runtimeEndpoints.map(endpoint => endpoint.nodeId)],
      ['mcpServer.record-tools', routes.map(route => route.receiver.nodeId)],
    ] as const) {
      const distinct = [...new Set(receivers)];
      const normal = [{ nodeId: owner, dependencyNodeIds: distinct }, ...distinct.map(nodeId => ({ nodeId, dependencyNodeIds: [] as string[] }))];
      expect(() => assertLocalRuntimeProcessReadinessAcyclic(normal)).not.toThrow();
      const first = distinct[0]; if (!first) throw new Error('Missing actual receiver');
      expect(() => assertLocalRuntimeProcessReadinessAcyclic(normal.map(row => row.nodeId === first ? { ...row, dependencyNodeIds: [owner] } : row)))
        .toThrow('LOCAL_RUNTIME_WORKLOAD_DEPENDENCY_CYCLE');
    }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60000);
