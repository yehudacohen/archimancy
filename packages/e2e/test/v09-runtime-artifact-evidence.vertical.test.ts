import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { readV09RuntimeArtifactEvidence } from '../../../scripts/v09-runtime-artifact-evidence.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('v0.9 runtime artifact evidence', () => {
  test('retains legacy schema-1 artifact evidence without inventing custody', async () => {
    const path = await fixture({
      schemaVersion: 1,
      suite: 'v09-finite-jobs',
      containerImageDigest: `sha256:${'a'.repeat(64)}`,
      resourceSetDigest: `sha256:${'b'.repeat(64)}`,
      resourceCount: 10,
    });

    await expect(readV09RuntimeArtifactEvidence(
      path,
      'v09-finite-jobs',
      'unused-for-schema-1',
      { allowLegacySchema1: true },
    )).resolves.toEqual({
      schemaVersion: 1,
      suite: 'v09-finite-jobs',
      containerImageDigest: `sha256:${'a'.repeat(64)}`,
      resourceSetDigest: `sha256:${'b'.repeat(64)}`,
      resourceCount: 10,
    });
  });

  test('rejects legacy schema-1 evidence for a newly issued parent run', async () => {
    const path = await fixture({
      schemaVersion: 1,
      suite: 'v09-finite-jobs',
      containerImageDigest: `sha256:${'a'.repeat(64)}`,
      resourceSetDigest: `sha256:${'b'.repeat(64)}`,
      resourceCount: 10,
    });

    await expect(readV09RuntimeArtifactEvidence(
      path,
      'v09-finite-jobs',
      'new-parent-run',
    )).rejects.toThrow(/correlated custody schema 2/u);
  });

  test('accepts complete schema-2 successful custody for the exact parent run', async () => {
    const evidence = completeEvidence();
    const path = await fixture(evidence);

    await expect(readV09RuntimeArtifactEvidence(
      path,
      'v09-finite-jobs',
      'run-success',
    )).resolves.toEqual(evidence);
  });

  test('rejects schema-2 custody from another run', async () => {
    const path = await fixture(completeEvidence());
    await expect(readV09RuntimeArtifactEvidence(
      path,
      'v09-finite-jobs',
      'run-other',
    )).rejects.toThrow(/run correlation/u);
  });

  test('rejects schema-2 custody without terminal owned cleanup', async () => {
    const evidence = completeEvidence();
    const path = await fixture({
      ...evidence,
      custody: {
        ...evidence.custody,
        cleanup: { ...evidence.custody.cleanup, image: 'failed' },
      },
    });
    await expect(readV09RuntimeArtifactEvidence(
      path,
      'v09-finite-jobs',
      'run-success',
    )).rejects.toThrow(/cleanup custody/u);
  });

  test('rejects invalid process identities and port ranges', async () => {
    const evidence = completeEvidence();
    const path = await fixture({
      ...evidence,
      custody: {
        ...evidence.custody,
        portForwards: [{ pid: 0, localPort: 70_000, remotePort: 8091 }],
      },
    });
    await expect(readV09RuntimeArtifactEvidence(
      path,
      'v09-finite-jobs',
      'run-success',
    )).rejects.toThrow(/port-forward custody/u);
  });

  test('rejects cleanup custody for a different Namespace identity', async () => {
    const evidence = completeEvidence();
    const path = await fixture({
      ...evidence,
      custody: {
        ...evidence.custody,
        cleanup: {
          ...evidence.custody.cleanup,
          namespace: { ...evidence.custody.cleanup.namespace, uid: 'replacement-uid' },
        },
      },
    });
    await expect(readV09RuntimeArtifactEvidence(
      path,
      'v09-finite-jobs',
      'run-success',
    )).rejects.toThrow(/cleanup custody/u);
  });

  test('rejects cleanup custody for a different admitted client identity', async () => {
    const evidence = completeEvidence();
    const path = await fixture({
      ...evidence,
      custody: {
        ...evidence.custody,
        cleanup: {
          ...evidence.custody.cleanup,
          namespace: {
            ...evidence.custody.cleanup.namespace,
            admittedClientIdentityDigest: `sha256:${'f'.repeat(64)}`,
          },
        },
      },
    });
    await expect(readV09RuntimeArtifactEvidence(
      path,
      'v09-finite-jobs',
      'run-success',
    )).rejects.toThrow(/cleanup custody/u);
  });

  test('rejects unsupported custody and nested credential fields', async () => {
    const evidence = completeEvidence();
    const path = await fixture({
      ...evidence,
      custody: {
        ...evidence.custody,
        authorization: 'Bearer inert-secret-marker',
        imageAcquisition: {
          ...evidence.custody.imageAcquisition,
          credentials: { password: 'inert-secret-marker' },
        },
      },
    });
    await expect(readV09RuntimeArtifactEvidence(
      path,
      'v09-finite-jobs',
      'run-success',
    )).rejects.toThrow(/unsupported fields/u);
  });
});

async function fixture(value: unknown): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-v09-runtime-artifact-evidence-'));
  roots.push(root);
  const path = join(root, 'evidence.json');
  await writeFile(path, `${JSON.stringify(value)}\n`);
  return path;
}

function completeEvidence() {
  return {
    schemaVersion: 2,
    suite: 'v09-finite-jobs',
    runId: 'run-success',
    containerImageDigest: `sha256:${'a'.repeat(64)}`,
    resourceSetDigest: `sha256:${'b'.repeat(64)}`,
    resourceCount: 10,
    custody: {
      namespace: {
        name: 'archimancy-v09-job-success',
        uid: 'namespace-uid',
        admittedClientIdentityDigest: `sha256:${'c'.repeat(64)}`,
      },
      imageAcquisition: {
        dockerContext: 'orbstack',
        daemonIdentityDigest: `sha256:${'d'.repeat(64)}`,
        acquisitionId: 'acquisition-success',
        validation: 'validated',
        imageId: `sha256:${'a'.repeat(64)}`,
      },
      portForwards: [{ pid: 1234, localPort: 43210, remotePort: 8091 }],
      privateOutputPath: '/private/tmp/archimancy-v09-generated-job-success',
      cleanup: {
        forward: 'deleted',
        resources: 'deleted',
        image: 'deleted',
        scratch: 'deleted',
        namespace: {
          status: 'deleted',
          name: 'archimancy-v09-job-success',
          uid: 'namespace-uid',
          admittedClientIdentityDigest: `sha256:${'c'.repeat(64)}`,
        },
      },
    },
  } as const;
}
