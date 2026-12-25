import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeContainerContextDigest,
  computeInlineContainerDigest,
  publishContentAddressedEcrImage,
} from '../src/application-ecr-publication.js';

const REPOSITORY = '123456789012.dkr.ecr.us-east-1.amazonaws.com/example/workloads';
const EXISTING_DIGEST = `sha256:${'a'.repeat(64)}` as const;
const BUILT_DIGEST = `sha256:${'b'.repeat(64)}` as const;

describe('content-addressed ECR image publication', () => {
  it('skips build and push when the content-addressed tag already exists in ECR', async () => {
    let builds = 0;
    let probedTag: string | undefined;
    const result = await publishContentAddressedEcrImage({
      repositoryUri: REPOSITORY,
      tag: 'archimancy-0123456789abcdef0123',
      region: 'us-east-1',
      probe: async ({ tag }) => {
        probedTag = tag;
        return EXISTING_DIGEST;
      },
      buildAndPush: async () => {
        builds += 1;
        return BUILT_DIGEST;
      },
    });
    expect(probedTag).toBe('archimancy-0123456789abcdef0123');
    expect(builds).toBe(0);
    expect(result).toEqual({
      imageUri: `${REPOSITORY}@${EXISTING_DIGEST}`,
      adopted: true,
    });
  });

  it('builds and pushes normally when the remote tag is absent', async () => {
    let builds = 0;
    const result = await publishContentAddressedEcrImage({
      repositoryUri: REPOSITORY,
      tag: 'archimancy-missing',
      region: 'us-east-1',
      probe: async () => undefined,
      buildAndPush: async () => {
        builds += 1;
        return BUILT_DIGEST;
      },
    });
    expect(builds).toBe(1);
    expect(result).toEqual({
      imageUri: `${REPOSITORY}@${BUILT_DIGEST}`,
      adopted: false,
    });
  });

  it('bypasses remote adoption when forceRebuild is enabled', async () => {
    let probes = 0;
    let builds = 0;
    const result = await publishContentAddressedEcrImage({
      repositoryUri: REPOSITORY,
      tag: 'archimancy-unchanged',
      region: 'us-east-1',
      forceRebuild: true,
      probe: async () => {
        probes += 1;
        return EXISTING_DIGEST;
      },
      buildAndPush: async () => {
        builds += 1;
        return BUILT_DIGEST;
      },
    });
    expect(probes).toBe(0);
    expect(builds).toBe(1);
    expect(result).toEqual({
      imageUri: `${REPOSITORY}@${BUILT_DIGEST}`,
      adopted: false,
    });
  });

  it('changes only the affected workload digest on a 1-byte context or inline input edit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-ecr-digest-'));
    try {
      const workerA = join(root, 'worker-a');
      const workerB = join(root, 'worker-b');
      await mkdir(join(workerA, 'src'), { recursive: true });
      await mkdir(join(workerB, 'src'), { recursive: true });
      await writeFile(join(workerA, 'Dockerfile'), 'FROM scratch\nCOPY src/index.js /\n');
      await writeFile(join(workerA, 'src/index.js'), 'export const value = 1;\n');
      await writeFile(join(workerB, 'Dockerfile'), 'FROM scratch\nCOPY src/index.js /\n');
      await writeFile(join(workerB, 'src/index.js'), 'export const value = 1;\n');

      const initialA = await computeContainerContextDigest(workerA);
      const initialB = await computeContainerContextDigest(workerB);
      expect(initialA).toBe(initialB);

      // 1-byte change in workerA invalidates only workerA; workerB stays identical.
      await writeFile(join(workerA, 'src/index.js'), 'export const value = 2;\n');
      const changedA = await computeContainerContextDigest(workerA);
      const unchangedB = await computeContainerContextDigest(workerB);
      expect(changedA).not.toBe(initialA);
      expect(unchangedB).toBe(initialB);

      const inlineBase = computeInlineContainerDigest({
        Dockerfile: 'FROM scratch\n',
        'worker.mjs': 'export default {};\n',
      });
      const inlineChanged = computeInlineContainerDigest({
        Dockerfile: 'FROM scratch\n',
        'worker.mjs': 'export default { v: 1 };\n',
      });
      expect(inlineChanged).not.toBe(inlineBase);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
