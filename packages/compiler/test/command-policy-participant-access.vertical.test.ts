// Per-workload PostgreSQL roles (docs/per-workload-postgres-roles.md): a workload that runs a command handler
// itself also uses the models the handler's transaction declares, which its beforeCommit policy reads.
import { applicationLocalWorkloadDatabaseConnections } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import type { ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { emitGeneratedApplicationWorkflows } from '../src/application-workflows/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const entrypoint = new URL('./fixtures/command-policy-participants/app.ts', import.meta.url).pathname;

it('grants a workflow worker and a stream processor the tables their command policies read', async () => {
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph, selectedImplementationPlan: plan } = discovered.value;
  if (!plan) throw new Error('The local profile selected no implementation plan.');
  const guard = graph.nodes.find(node => node.kind === 'model' && node.name === 'PolicyGuard');
  const workerNode = graph.nodes.find(node => node.kind === 'workflowWorker');
  const output = await mkdtemp(join(tmpdir(), 'archimancy-policy-participants-'));
  try {
    const [worker, ...others] = await emitGeneratedApplicationWorkflows({ graph, entrypoint, outDir: output, executionTarget: 'local' });
    expect(others).toEqual([]);
    expect(worker?.databaseConsumerNodeIds).toContain(guard?.id);
    // typecast: the access inference reads only an artifact's role, node identities and database consumers.
    const artifact = { name: 'workflow', nodeId: workerNode?.id, role: 'workflow', source: 'worker.mjs', digest: `sha256:${'0'.repeat(64)}`,
      executionNodeIds: [], databaseConsumerNodeIds: worker?.databaseConsumerNodeIds } as unknown as ApplicationRuntimeArtifact;
    const [connection] = applicationLocalWorkloadDatabaseConnections({ graph, plan, artifacts: [artifact] });
    expect(connection?.tables).toContainEqual({ schema: 'public', table: 'policy_guards', access: 'write' });
    expect(connection?.tables).toContainEqual({ schema: 'public', table: 'policy_entries', access: 'write' });
    const processor = (await emitGeneratedApplicationReactive({ graph, entrypoint, outDir: join(output, 'reactive'), executionTarget: 'local' }))
      .find(candidate => candidate.kind === 'streamProcessorWorker');
    expect(processor?.databaseConsumerNodeIds).toContain(guard?.id);
  } finally { await rm(output, { recursive: true, force: true }); }
}, 120_000);
