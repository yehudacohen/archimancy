import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createEksProductArtifactLiveTagHook } from '../src/application-alchemy-deployment.js';
import { formatActiveDeploymentImageTag } from '@archimancy/deployment-provider-oci';
import {
  buildEcrAwsCliEnv,
  computeContainerContextDigest,
  computeInlineContainerDigest,
  isLoopbackEndpoint,
  publishContentAddressedEcrImage,
  stampApplicationEcrLiveTag,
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

  it('stamps live-<env>-<workload> on both content-addressed skip-if-present adopted and newly built digests', async () => {
    const stamped: Array<{ readonly tag: string; readonly digest: string }> = [];
    const liveTag = formatActiveDeploymentImageTag('Staging', 'runtime:worker-a');
    expect(liveTag).toBe('live-staging-runtime-worker-a');

    // Content-addressed skip-if-present path: 0 builds, still refreshes live-* tag on reused digest.
    let builds = 0;
    const adoptedResult = await publishContentAddressedEcrImage({
      repositoryUri: REPOSITORY,
      tag: 'archimancy-unchanged',
      liveTag,
      region: 'us-east-1',
      probe: async () => EXISTING_DIGEST,
      stampLiveTag: async ({ tag, digest }) => {
        stamped.push({ tag, digest });
        return { tag, digest, status: 'updated' };
      },
      buildAndPush: async () => {
        builds += 1;
        return BUILT_DIGEST;
      },
    });
    expect(builds).toBe(0);
    expect(adoptedResult.adopted).toBe(true);
    expect(adoptedResult.imageUri).toBe(`${REPOSITORY}@${EXISTING_DIGEST}`);
    expect(adoptedResult.liveTag).toEqual({
      tag: liveTag,
      digest: EXISTING_DIGEST,
      status: 'updated',
    });

    // Fresh build path: stamps live-* tag on newly pushed digest.
    const freshResult = await publishContentAddressedEcrImage({
      repositoryUri: REPOSITORY,
      tag: 'archimancy-new',
      liveTag,
      region: 'us-east-1',
      probe: async () => undefined,
      stampLiveTag: async ({ tag, digest }) => {
        stamped.push({ tag, digest });
        return { tag, digest, status: 'updated' };
      },
      buildAndPush: async () => BUILT_DIGEST,
    });
    expect(freshResult.adopted).toBe(false);
    expect(freshResult.liveTag).toEqual({
      tag: liveTag,
      digest: BUILT_DIGEST,
      status: 'updated',
    });
    expect(stamped).toEqual([
      { tag: liveTag, digest: EXISTING_DIGEST },
      { tag: liveTag, digest: BUILT_DIGEST },
    ]);
  });

  it('skips ECR PutImage when live-* already points to the target digest and auto-upgrades IMMUTABLE_WITH_EXCLUSION once on conflict', async () => {
    let putCalls = 0;
    let upgradeCalls = 0;
    const unchanged = await stampApplicationEcrLiveTag({
      repositoryUri: REPOSITORY,
      tag: 'live-prod-api',
      digest: EXISTING_DIGEST,
      region: 'us-east-1',
      probe: async () => EXISTING_DIGEST,
      batchGetAndPutImage: async () => {
        putCalls += 1;
        return { status: 'updated' };
      },
      upgradeLiveTagMutability: async () => {
        upgradeCalls += 1;
      },
    });
    expect(putCalls).toBe(0);
    expect(upgradeCalls).toBe(0);
    expect(unchanged).toEqual({
      tag: 'live-prod-api',
      digest: EXISTING_DIGEST,
      status: 'unchanged',
    });

    // Auto-upgrade to IMMUTABLE_WITH_EXCLUSION (WILDCARD live-*) and retry put-image once.
    const upgraded = await stampApplicationEcrLiveTag({
      repositoryUri: REPOSITORY,
      tag: 'live-prod-api',
      digest: BUILT_DIGEST,
      region: 'us-east-1',
      probe: async () => EXISTING_DIGEST,
      batchGetAndPutImage: async () => {
        putCalls += 1;
        if (putCalls === 1) {
          return {
            status: 'immutable-conflict',
            message: 'Repository rejected updating live-prod-api under IMMUTABLE mutability.',
          };
        }
        return { status: 'updated' };
      },
      upgradeLiveTagMutability: async () => {
        upgradeCalls += 1;
      },
    });
    expect(putCalls).toBe(2);
    expect(upgradeCalls).toBe(1);
    expect(upgraded).toEqual({
      tag: 'live-prod-api',
      digest: BUILT_DIGEST,
      status: 'updated',
      mutabilityUpgraded: true,
    });

    // Graceful fallback when IAM denies ecr:PutImageTagMutability.
    let deniedPutCalls = 0;
    const denied = await stampApplicationEcrLiveTag({
      repositoryUri: REPOSITORY,
      tag: 'live-prod-api',
      digest: BUILT_DIGEST,
      region: 'us-east-1',
      probe: async () => EXISTING_DIGEST,
      batchGetAndPutImage: async () => {
        deniedPutCalls += 1;
        return {
          status: 'immutable-conflict',
          message: 'Repository rejected updating live-prod-api under IMMUTABLE mutability.',
        };
      },
      upgradeLiveTagMutability: async () => {
        throw new Error('AccessDeniedException: User is not authorized to perform ecr:PutImageTagMutability');
      },
    });
    expect(deniedPutCalls).toBe(1);
    expect(denied.status).toBe('immutable-conflict');
    expect(denied.message).toMatch(/IMMUTABLE_WITH_EXCLUSION/u);
    expect(denied.message).toMatch(/AccessDeniedException/u);

    await expect(
      stampApplicationEcrLiveTag({
        repositoryUri: REPOSITORY,
        tag: 'not-live-api',
        digest: BUILT_DIGEST,
        region: 'us-east-1',
        probe: async () => undefined,
        batchGetAndPutImage: async () => ({ status: 'updated' }),
      }),
    ).rejects.toThrow(/must start with "live-"/u);
  });

  it('pre-emptively upgrades IMMUTABLE_WITH_EXCLUSION when ensureLiveTagMutability is enabled', async () => {
    const order: string[] = [];
    const result = await stampApplicationEcrLiveTag({
      repositoryUri: REPOSITORY,
      tag: 'live-staging-web',
      digest: BUILT_DIGEST,
      region: 'us-east-1',
      ensureLiveTagMutability: true,
      probe: async () => EXISTING_DIGEST,
      upgradeLiveTagMutability: async () => {
        order.push('upgrade');
      },
      batchGetAndPutImage: async () => {
        order.push('put');
        return { status: 'updated' };
      },
    });
    expect(order).toEqual(['upgrade', 'put']);
    expect(result).toEqual({
      tag: 'live-staging-web',
      digest: BUILT_DIGEST,
      status: 'updated',
      mutabilityUpgraded: true,
    });
  });

  it('stamps live-<env>-<workload> via shared EKS product onArtifactPublished hook for both adopted and pushed images', async () => {
    const stamped: Array<{
      readonly repositoryUri: string;
      readonly tag: string;
      readonly digest: string;
      readonly region: string;
      readonly profile?: string;
      readonly ensureLiveTagMutability?: boolean;
    }> = [];
    const warnings: string[] = [];
    const hook = createEksProductArtifactLiveTagHook(
      {
        // typecast: minimal plan fixture supplies only fields read by the live-tag hook.
        plan: {
          environment: 'staging',
          region: 'us-east-1',
        } as never,
        awsProfile: 'example-deployer',
        // typecast: minimal postgres stub; live-tag hook does not query postgres.
        postgres: {} as never,
      },
      {
        stampLiveTag: async (input) => {
          stamped.push({
            repositoryUri: input.repositoryUri,
            tag: input.tag,
            digest: input.digest,
            region: input.region,
            ...(input.profile ? { profile: input.profile } : {}),
            ...(input.ensureLiveTagMutability ? { ensureLiveTagMutability: true } : {}),
          });
          if (input.digest === BUILT_DIGEST) {
            return {
              tag: input.tag,
              digest: input.digest,
              status: 'immutable-conflict',
              message: 'Cannot upgrade IMMUTABLE repo in this test.',
            };
          }
          return { tag: input.tag, digest: input.digest, status: 'updated', mutabilityUpgraded: true };
        },
        onWarning: (msg) => warnings.push(msg),
      },
    );

    const signal = new AbortController().signal;
    const ecrRegistry = {
      type: 'oci' as const,
      registry: '123456789012.dkr.ecr.us-east-1.amazonaws.com',
      credentialBinding: 'aws-ecr',
    };

    // 1. Content-addressed skip-if-present adopted image (shared imageName 'example-web', distinct deploymentNodeId 'example-app')
    await hook(
      {
        deploymentNodeId: 'example-app',
        sourceDigest: EXISTING_DIGEST,
        immutableReference: `${REPOSITORY}@${EXISTING_DIGEST}`,
        taggedReference: `${REPOSITORY}:sha-hit`,
        publishedImmutableReference: `${REPOSITORY}@${EXISTING_DIGEST}`,
        publishedTaggedReference: `${REPOSITORY}:sha-hit`,
        repository: REPOSITORY,
        tag: 'sha-hit',
        digest: EXISTING_DIGEST,
        pushed: true,
        adopted: true,
        platforms: ['linux/arm64'],
      },
      {
        deploymentNodeId: 'example-app',
        sourceDigest: EXISTING_DIGEST,
        context: '/workspace/web',
        imageName: 'example-web',
        registry: ecrRegistry,
      },
      signal,
    );

    // 2. Freshly built/pushed image sharing the same imageName 'example-web' but distinct deploymentNodeId 'example-workers'
    await hook(
      {
        deploymentNodeId: 'example-workers',
        sourceDigest: BUILT_DIGEST,
        immutableReference: `${REPOSITORY}@${BUILT_DIGEST}`,
        taggedReference: `${REPOSITORY}:sha-miss`,
        publishedImmutableReference: `${REPOSITORY}@${BUILT_DIGEST}`,
        publishedTaggedReference: `${REPOSITORY}:sha-miss`,
        repository: REPOSITORY,
        tag: 'sha-miss',
        pushed: true,
        platforms: ['linux/arm64'],
      },
      {
        deploymentNodeId: 'example-workers',
        sourceDigest: BUILT_DIGEST,
        context: '/workspace/workers',
        imageName: 'example-web',
        registry: ecrRegistry,
      },
      signal,
    );

    // 3. Non-ECR registry is ignored cleanly
    await hook(
      {
        deploymentNodeId: 'artifact.harbor',
        sourceDigest: BUILT_DIGEST,
        immutableReference: `harbor.example/team/app@${BUILT_DIGEST}`,
        taggedReference: 'harbor.example/team/app:sha-1',
        publishedImmutableReference: `harbor.example/team/app@${BUILT_DIGEST}`,
        publishedTaggedReference: 'harbor.example/team/app:sha-1',
        repository: 'harbor.example/team/app',
        tag: 'sha-1',
        digest: BUILT_DIGEST,
        pushed: true,
        platforms: ['linux/arm64'],
      },
      {
        deploymentNodeId: 'artifact.harbor',
        sourceDigest: BUILT_DIGEST,
        context: '/workspace/app',
        imageName: 'team/app',
        registry: { type: 'harbor', registry: 'harbor.example', project: 'team' },
      },
      signal,
    );

    expect(stamped).toEqual([
      {
        repositoryUri: REPOSITORY,
        tag: 'live-staging-example-app',
        digest: EXISTING_DIGEST,
        region: 'us-east-1',
        profile: 'example-deployer',
        ensureLiveTagMutability: true,
      },
      {
        repositoryUri: REPOSITORY,
        tag: 'live-staging-example-workers',
        digest: BUILT_DIGEST,
        region: 'us-east-1',
        profile: 'example-deployer',
        ensureLiveTagMutability: true,
      },
    ]);
    expect(warnings).toEqual(['Cannot upgrade IMMUTABLE repo in this test.']);
  });

  it('injects dummy AWS credentials only for unprofiled loopback endpoints', async () => {
    expect(isLoopbackEndpoint(undefined)).toBe(false);
    expect(isLoopbackEndpoint('not-a-url')).toBe(false);
    expect(isLoopbackEndpoint('http://localhost:4566')).toBe(true);
    expect(isLoopbackEndpoint('http://127.0.0.1:4566')).toBe(true);
    expect(isLoopbackEndpoint('http://[::1]:4566')).toBe(true);
    expect(isLoopbackEndpoint('https://api.ecr.us-east-1.amazonaws.com')).toBe(false);
    expect(isLoopbackEndpoint('https://vpce-123.api.ecr.us-east-1.vpce.amazonaws.com')).toBe(false);

    const prevKey = process.env.AWS_ACCESS_KEY_ID;
    const prevSecret = process.env.AWS_SECRET_ACCESS_KEY;
    const prevPath = process.env.PATH;
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;

    const binDir = await mkdtemp(join(tmpdir(), 'archimancy-ecr-env-'));
    const logPath = join(binDir, 'calls.jsonl');
    const awsShim = join(binDir, 'aws');
    try {
      const vpceEnv = buildEcrAwsCliEnv({
        endpoint: 'https://vpce-123.api.ecr.us-east-1.vpce.amazonaws.com',
        profile: 'my-prof',
      });
      expect(vpceEnv.AWS_ACCESS_KEY_ID).toBeUndefined();
      expect(vpceEnv.AWS_SECRET_ACCESS_KEY).toBeUndefined();

      const customNoProfileEnv = buildEcrAwsCliEnv({
        endpoint: 'https://api.ecr.us-east-1.amazonaws.com',
      });
      expect(customNoProfileEnv.AWS_ACCESS_KEY_ID).toBeUndefined();
      expect(customNoProfileEnv.AWS_SECRET_ACCESS_KEY).toBeUndefined();

      const loopbackWithProfileEnv = buildEcrAwsCliEnv({
        endpoint: 'http://127.0.0.1:4566',
        profile: 'my-prof',
      });
      expect(loopbackWithProfileEnv.AWS_ACCESS_KEY_ID).toBeUndefined();
      expect(loopbackWithProfileEnv.AWS_SECRET_ACCESS_KEY).toBeUndefined();

      const loopbackNoProfileEnv = buildEcrAwsCliEnv({
        endpoint: 'http://127.0.0.1:4566',
      });
      expect(loopbackNoProfileEnv.AWS_ACCESS_KEY_ID).toBe('test');
      expect(loopbackNoProfileEnv.AWS_SECRET_ACCESS_KEY).toBe('test');

      // Exercise the real defaultUpgradeEcrLiveTagMutability and defaultBatchGetAndPutEcrImageTag paths.
      await writeFile(
        awsShim,
        `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({
  subcommand: args.slice(0, 2).join(' '),
  keyId: process.env.AWS_ACCESS_KEY_ID ?? null,
  secretKey: process.env.AWS_SECRET_ACCESS_KEY ?? null,
}) + '\\n');
if (args[1] === 'batch-get-image') {
  process.stdout.write(JSON.stringify({ images: [{ imageManifest: '{}', imageManifestMediaType: 'application/vnd.oci.image.manifest.v1+json' }] }));
}
`,
      );
      await chmod(awsShim, 0o755);
      process.env.PATH = `${binDir}:${prevPath ?? ''}`;

      await stampApplicationEcrLiveTag({
        repositoryUri: REPOSITORY,
        tag: 'live-prod-api',
        digest: BUILT_DIGEST,
        region: 'us-east-1',
        profile: 'my-prof',
        endpoint: 'https://vpce-123.api.ecr.us-east-1.vpce.amazonaws.com',
        ensureLiveTagMutability: true,
        probe: async () => undefined,
      });
      await stampApplicationEcrLiveTag({
        repositoryUri: REPOSITORY,
        tag: 'live-local-api',
        digest: BUILT_DIGEST,
        region: 'us-east-1',
        endpoint: 'http://127.0.0.1:4566',
        ensureLiveTagMutability: true,
        probe: async () => undefined,
      });

      const recorded = (await readFile(logPath, 'utf8'))
        .trim()
        .split('\n')
        // typecast: mock aws shim script writes one JSON record per line with these exact fields.
        .map((line) => JSON.parse(line) as { subcommand: string; keyId: string | null; secretKey: string | null });
      expect(recorded).toEqual([
        { subcommand: 'ecr put-image-tag-mutability', keyId: null, secretKey: null },
        { subcommand: 'ecr batch-get-image', keyId: null, secretKey: null },
        { subcommand: 'ecr put-image', keyId: null, secretKey: null },
        { subcommand: 'ecr put-image-tag-mutability', keyId: 'test', secretKey: 'test' },
        { subcommand: 'ecr batch-get-image', keyId: 'test', secretKey: 'test' },
        { subcommand: 'ecr put-image', keyId: 'test', secretKey: 'test' },
      ]);
    } finally {
      if (prevKey === undefined) delete process.env.AWS_ACCESS_KEY_ID;
      else process.env.AWS_ACCESS_KEY_ID = prevKey;
      if (prevSecret === undefined) delete process.env.AWS_SECRET_ACCESS_KEY;
      else process.env.AWS_SECRET_ACCESS_KEY = prevSecret;
      if (prevPath === undefined) delete process.env.PATH;
      else process.env.PATH = prevPath;
      await rm(binDir, { recursive: true, force: true });
    }
  });
});
