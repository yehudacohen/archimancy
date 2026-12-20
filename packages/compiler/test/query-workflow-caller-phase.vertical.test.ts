import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
// Neutral compiler scheduling metadata; no emitted child, database or server.
import { expect, it } from 'vitest';
import type { WorkflowContract } from '../src/application-workflows/contracts.js';
import { workflowGatewayCallerOwners } from '../src/application-workflows/gateway-callers.js';
import { readLocalRuntimeArtifacts } from '../src/pipeline/runtime-artifact-inventory.js';

const reader = { nodeId: 'gateway.neutral-reader', operator: 'neutral-reader', namespace: 'neutral-system', serviceAccount: 'neutral-reader',
  contracts: ['neutral.root.v1'], queryObservations: [{ contract: 'neutral.root.v1', application: 'neutral-observation',
    queryOperationId: 'archimancy://queries/neutral.read/snapshot', queryVersion: 'v1', catalogRevision: 'neutral-catalog',
    audience: 'gateway.neutral-reader', target: { kind: 'all' } }] } satisfies WorkflowContract['gatewayCallers'][number];
const { queryObservations: _readGrants, ...writer } = reader;

it('marks only query-only readers as invocation dependencies without changing their distinct workload identity', () => {
  expect(workflowGatewayCallerOwners([reader])).toEqual([{ nodeId: reader.nodeId,
    identity: 'system:serviceaccount:neutral-system:neutral-reader', requiredAt: 'invocation' }]);
  expect(workflowGatewayCallerOwners([writer])).toEqual([{ nodeId: reader.nodeId,
    identity: 'system:serviceaccount:neutral-system:neutral-reader' }]);
  expect(workflowGatewayCallerOwners([{ ...writer, queryObservations: [] }])).toEqual(workflowGatewayCallerOwners([writer]));
});

it('keeps startup ordering when the same workload has any ordinary caller grant, independent of iteration order', () => {
  const expected = workflowGatewayCallerOwners([writer]);
  expect(workflowGatewayCallerOwners([reader, writer])).toEqual(expected);
  expect(workflowGatewayCallerOwners([writer, reader])).toEqual(expected);
  expect(workflowGatewayCallerOwners([reader, reader])).toEqual(workflowGatewayCallerOwners([reader]));
});

it('refuses identity aliases across different workloads and missing workload identities', () => {
  expect(() => workflowGatewayCallerOwners([reader, { ...reader, nodeId: 'gateway.foreign' }])).toThrow('conflicting workload owners');
  const { nodeId: _node, ...unowned } = reader;
  expect(() => workflowGatewayCallerOwners([unowned])).toThrow('lacks an explicit workload identity');
});

it('preserves closed caller phases through the real bundle inventory codec and rejects unknown phases', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-workflow-caller-phase-')));
  const source = 'export const inert = true;', manifest = join(root, 'composition.json');
  const digest = 'sha256:' + createHash('sha256').update(source).digest('hex');
  try {
    await writeFile(join(root, 'worker.mjs'), source, { mode: 0o600 });
    for (const phase of ['startup', 'invocation', undefined]) {
      const authority = { endpoint: 'http://neutral-worker:8081', namespace: 'neutral-system',
        callers: [{ nodeId: reader.nodeId, identity: 'system:serviceaccount:neutral-system:neutral-reader',
          ...(phase ? { requiredAt: phase } : {}) }] };
      await writeFile(manifest, JSON.stringify({ apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
        spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, workflows: [{ name: 'neutral-worker', nodeId: 'workflowWorker.neutral', source: 'worker.mjs', digest, workflowGateway: authority }] } }), { mode: 0o600 });
      // Inventory decoding only: this target avoids Local preflight and no
      // compiler/native process or cloud/provider action is launched.
      const artifacts = await readLocalRuntimeArtifacts(manifest, root, 'kubernetes');
      expect(artifacts[0]?.workflowGateway).toEqual(authority);
    }
    await writeFile(manifest, JSON.stringify({ apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
      spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, workflows: [{ name: 'neutral-worker', nodeId: 'workflowWorker.neutral', source: 'worker.mjs', digest,
        workflowGateway: { endpoint: 'http://neutral-worker:8081', namespace: 'neutral-system',
          callers: [{ nodeId: reader.nodeId, identity: 'system:serviceaccount:neutral-system:neutral-reader', requiredAt: 'unknown' }] } }] } }));
    await expect(readLocalRuntimeArtifacts(manifest, root, 'kubernetes')).rejects.toThrow('Malformed workflow gateway caller');
  } finally { await rm(root, { recursive: true, force: true }); }
});
