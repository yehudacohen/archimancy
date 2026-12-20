import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileApplicationDeploymentGraph } from '@archimancy/deployment-compiler';
import { expect, it } from 'vitest';
import { issueRealV6NeutralSource } from './fixtures/retained-v6-real-issued-source.js';

it('schedules an ordered supplemental migration as a retained readiness gate, not a composition image', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-ordered-migration-edges-'));
  try {
    const issued = await issueRealV6NeutralSource(root);
    try {
      const { graph } = compileApplicationDeploymentGraph({
        // Placement of the fixture's command workloads is out of scope; the
        // migration edges are target-independent.
        graph: issued.graph, implementationPlan: issued.plan,
        sourceGraphDigest: `sha256:${'1'.repeat(64)}`, compilerVersion: '0.1.0',
        identity: {
          connection: { provider: 'local', cluster: 'neutral', digest: `sha256:${'0'.repeat(64)}` },
          application: issued.graph.metadata.name, controlPlaneNamespace: 'application-system',
          instance: 'qualification', profile: 'cluster',
        },
        strategy: 'direct', installationSpec: {}, artifacts: [issued.requirement],
      });
      const fromMigration = graph.edges.filter(edge => edge.from === issued.requirement.id);
      expect(fromMigration).toContainEqual({ from: issued.requirement.id, to: 'kubernetes.application', relationship: 'requiresReady' });
      expect(fromMigration.some(edge => edge.relationship === 'requiresOutput' || edge.relationship === 'publishes')).toBe(false);
      const root = graph.nodes.find(node => node.id === 'kubernetes.application');
      expect(Object.keys(root?.inputs ?? {})).not.toContain(`artifact.${issued.requirement.id}`);
    } finally {
      await issued.lease.release();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
