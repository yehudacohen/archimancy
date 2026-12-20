import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applicationFoundationApiVersion,
  validateApplicationPlan,
  type ApplicationCanonicalIdentity,
  type ApplicationPlan,
  type ApplicationSemanticPlanEdge,
} from '@archimancy/core';
import { afterEach, describe, expect, it } from 'vitest';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { captureGeneratedRuntimeModuleClosure } from '../src/application-containers/module-closure.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

function canonicalIdentity(
  kind: ApplicationCanonicalIdentity['kind'],
  semanticKey: string,
): ApplicationCanonicalIdentity {
  return {
    apiVersion: applicationFoundationApiVersion,
    kind,
    id: `archimancy://neutral-dx2-app/${kind}/${semanticKey}`,
    application: 'neutral-dx2-app',
    semanticKey,
  };
}

function minimalValidPlan(): ApplicationPlan {
  const application = canonicalIdentity('application', 'neutral-dx2-app');
  const target = canonicalIdentity('target', 'local');
  return {
    schemaVersion: 'archimancy.applicationPlan/v1alpha1',
    sourceGraphVersion: 'archimancy.appGraph/v1alpha1',
    generatedAt: '2026-12-02T00:00:00.000Z',
    sourceDigest: `sha256:${'a'.repeat(64)}`,
    application,
    target: {
      apiVersion: 'archimancy.target/v1alpha1',
      identity: target,
      target: 'local',
      profile: 'local',
      lifecycleAuthority: 'local-supervisor',
      attributes: {},
    },
    identities: [application, target],
    semantic: {
      nodes: [],
      edges: [],
      executions: [],
      authority: [],
      dataFlows: [],
      state: [],
      exposures: [],
      observability: [],
      runtimeAccess: [],
    },
    resolution: {
      capabilities: [],
    },
    physical: {
      nodes: [],
      edges: [],
      nativePlans: [],
    },
    diagnostics: [],
    estimates: [],
    evidence: [],
  };
}

describe('DX-2 actionable fix-it compiler and authority diagnostics', () => {
  it('reports offending identity, conflicting sections, provenance, invariant, and fix for PLAN_IDENTITY_COLLISION', () => {
    const base = minimalValidPlan();
    const duplicatedIdentity = canonicalIdentity('provider', 'shared-ai');
    const stepIdentity = canonicalIdentity('graph-node', 'workflow.step');
    const collidedEdge: ApplicationSemanticPlanEdge = {
      id: 'edge:provides:provider.ai->workflow.step',
      from: duplicatedIdentity.id,
      to: stepIdentity.id,
      relationship: 'provides',
      fact: 'declared',
      provenance: [
        {
          apiVersion: 'archimancy.provenance/v1alpha1',
          id: 'prov:workflow-step',
          origin: 'authored',
          module: 'src/workflow.ts',
          symbol: 'StepWorkflow',
          location: { file: 'src/workflow.ts', line: 42, column: 3 },
        },
      ],
    };
    const plan: ApplicationPlan = {
      ...base,
      identities: [...base.identities, duplicatedIdentity, duplicatedIdentity, stepIdentity],
      semantic: {
        ...base.semantic,
        edges: [collidedEdge, collidedEdge],
      },
    };

    const result = validateApplicationPlan(plan);
    expect(result.valid).toBe(false);
    const collisions = result.diagnostics.filter((diagnostic) => diagnostic.code === 'PLAN_IDENTITY_COLLISION');
    expect(collisions).toHaveLength(2);

    const identityCollision = collisions.find((diagnostic) => diagnostic.subjectId === duplicatedIdentity.id);
    expect(identityCollision?.message).toContain(duplicatedIdentity.id);
    expect(identityCollision?.message).toContain('shared-ai');
    expect(identityCollision?.message).toContain('Invariant:');
    expect(identityCollision?.message).toContain('Fix:');

    const edgeCollision = collisions.find((diagnostic) => diagnostic.subjectId === collidedEdge.id);
    expect(edgeCollision?.message).toContain(collidedEdge.id);
    expect(edgeCollision?.message).toContain('semantic.edges');
    expect(edgeCollision?.message).toContain('src/workflow.ts:42:3');
    expect(edgeCollision?.message).toContain('Invariant:');
    expect(edgeCollision?.message).toContain('Fix:');
  });

  it('reports exact violated layout constraint, workload, invariant, and fix for SHARED_RUNTIME_CONTAINER_LAYOUT_UNSUPPORTED', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-dx2-container-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const entrypoint = join(root, 'server.mjs');
    await writeFile(entrypoint, 'export const ok = true;\n', 'utf8');
    const closure = await captureGeneratedRuntimeModuleClosure(root, entrypoint, [entrypoint]);

    await expect(
      emitGeneratedApplicationContainer({
        graphName: 'neutral-dx2-app',
        workloadName: 'neutral-worker',
        role: 'reactive',
        artifactDir: root,
        sourcePath: entrypoint,
        entrypoint: '/app/server.mjs',
        sourceDigest: closure.digest,
        baseImage: `node:22.22.1-slim@sha256:${'b'.repeat(64)}`,
        destinationDirectory: '/custom',
        command: ['node', '/custom/server.mjs'],
        moduleClosure: closure,
      }),
    ).rejects.toThrow(
      /^SHARED_RUNTIME_CONTAINER_LAYOUT_UNSUPPORTED: workload "neutral-worker"[\s\S]*custom command override is set[\s\S]*destinationDirectory="\/custom"[\s\S]*Invariant:[\s\S]*Fix:/u,
    );
  });

  it('emits actionable route/task/agent context, declared operations, invariant, and fix for undeclared operation errors', async () => {
    const httpSource = await readFile(
      new URL('../src/application-http/index.ts', import.meta.url),
      'utf8',
    );
    const workflowSource = await readFile(
      new URL('../src/application-workflows/source.ts', import.meta.url),
      'utf8',
    );
    const agentSource = await readFile(
      new URL('../src/application-agents/index.ts', import.meta.url),
      'utf8',
    );

    expect(httpSource).toContain('HTTP route attempted undeclared operation ');
    expect(httpSource).toContain('Invariant: HTTP route callbacks may only invoke operations statically proved');
    expect(httpSource).toContain('Fix: call the model/command handle directly inside the route callback');

    expect(workflowSource).toContain('Workflow step attempted to call undeclared operation ');
    expect(workflowSource).toContain('Invariant: workflow steps may only invoke operations statically proved');
    expect(workflowSource).toContain('Fix: call the model/command handle directly inside the step callback');

    expect(agentSource).toContain('Agent callback attempted undeclared function-native operation ');
    expect(agentSource).toContain('Invariant: agents operate under explicit least-privilege capability grants');
    expect(agentSource).toContain('Fix: add .can(<OperationHandle>)');
  });
});
