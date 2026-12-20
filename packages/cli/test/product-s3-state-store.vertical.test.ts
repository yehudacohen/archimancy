import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  type ApplicationAwsS3ProfileStateOptions,
  applicationObjectStoreRemoteState,
  createApplicationMemoryObjectStore,
  importApplicationAlchemyState,
} from '../../deployment-alchemy/src/index.js';
import { digestApplicationDeploymentValue } from '../../deployment-contract/src/index.js';
import { neutralIdentity, neutralIdentityPlatformOutputs, neutralProductSpec } from '../../deployment-compiler/test/fixtures/eks-product-spec.js';
import {
  assertRemoteAlchemyStateNotShadowedByLocalState,
  resolveApplicationAlchemyRemoteState,
} from '../src/application-alchemy-deployment.js';
import {
  applicationAwsPlatformProductStateLocation,
  resolveApplicationEksProductDeployState,
  runApplicationEksProductDeploy,
} from '../src/application-eks-product-command.js';

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'archimancy-product-s3-state-'));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function writeMinimalProductCompileOutput(outDir: string, namespace: string, profile: string): Promise<void> {
  const graph = join(outDir, 'application-graph.json');
  await mkdir(outDir, { recursive: true });
  await Promise.all([
    writeFile(graph, JSON.stringify({
      apiVersion: 'archimancy.appGraph/v1alpha1',
      metadata: { name: 'guestbook', namespace },
      nodes: [],
      edges: [],
    })),
    writeFile(join(outDir, 'typekro-composition.json'), JSON.stringify({
      apiVersion: 'archimancy.com/v1alpha1',
      kind: 'TypeKroCompositionBundle',
      spec: { applicationGraph: { path: graph }, selectedProfile: profile },
    })),
    writeFile(join(outDir, 'application-implementation-plans.json'), JSON.stringify({
      plans: [{
        schemaVersion: 'archimancy.implementationPlan/v1alpha1',
        application: 'guestbook',
        profile: { id: profile },
        implementations: [],
        bindings: [],
        dependencies: [],
      }],
    })),
    writeFile(join(outDir, 'resources.json'), JSON.stringify([{
      kind: 'ResourceGraphDefinition',
      metadata: { name: 'guestbook' },
      spec: { schema: { group: 'guestbook.example.test', apiVersion: 'v1alpha1', kind: 'GuestBook' } },
    }])),
  ]);
}

describe('product Alchemy S3 state store', () => {
  it('derives the platform S3 bucket and per-product/per-environment prefix automatically for aws-platform product deploys', async () => {
    const project = await mkdtemp(join(root, 'derived-'));
    const profile = 'aws-staging';
    const namespace = 'guestbook-staging';
    const repository = 'guestbook/web';
    const producer = neutralProductSpec({
      repository,
      identity: neutralIdentity,
      machineIdentity: {
        grants: [{ client: 'event-reader', revision: 1, consumer: 'reports', role: 'entry-reader', scopes: ['entries:read'] }],
      },
    });
    const consumer = neutralProductSpec({
      product: 'reports',
      machineIdentity: {
        clients: [{ client: 'event-reader', revision: 1, producer: 'guestbook' }],
      },
    });
    const outputs = neutralIdentityPlatformOutputs();
    const outputsWithRepo = {
      ...outputs,
      retained: {
        ...outputs.retained,
        repositories: [...outputs.retained.repositories, {
          name: repository,
          uri: `${outputs.platform.accountId}.dkr.ecr.${outputs.platform.region}.amazonaws.com/${repository}`,
        }],
      },
    };
    expect(applicationAwsPlatformProductStateLocation(outputs, producer)).toEqual({
      bucket: `${outputs.platform.name}-alchemy-state-${outputs.platform.accountId}-${outputs.platform.region}-an`,
      prefix: 'products/guestbook/staging',
    });

    const modulePath = join(project, 'producer.mjs');
    const peerPath = join(project, 'consumer.mjs');
    const entrypoint = join(project, 'application.ts');
    const platformOutputs = join(project, 'platform-outputs.json');
    const instancePath = join(project, 'kubernetes', 'staging', 'application.yaml');
    await mkdir(join(project, 'kubernetes', 'staging'), { recursive: true });
    await Promise.all([
      writeFile(join(project, 'package.json'), JSON.stringify({ name: 'neutral-derived-product', type: 'module' })),
      writeFile(entrypoint, 'export {};\n'),
      writeFile(modulePath, `export default ${JSON.stringify({ apiVersion: 'archimancy.eksProductDefinition/v1alpha1', profiles: { [profile]: producer } })};\n`),
      writeFile(peerPath, `export default ${JSON.stringify({ apiVersion: 'archimancy.eksProductDefinition/v1alpha1', profiles: { [profile]: consumer } })};\n`),
      writeFile(platformOutputs, JSON.stringify(outputsWithRepo)),
      writeFile(instancePath, JSON.stringify({
        apiVersion: 'guestbook.example.test/v1alpha1',
        kind: 'GuestBook',
        metadata: { name: 'guestbook', namespace },
        spec: { name: 'guestbook', profile: 'starter' },
      })),
    ]);

    const store = createApplicationMemoryObjectStore();
    const capturedRemoteOptions: ApplicationAwsS3ProfileStateOptions[] = [];
    const createRemoteState = (stateOptions: ApplicationAwsS3ProfileStateOptions) => {
      capturedRemoteOptions.push(stateOptions);
      return applicationObjectStoreRemoteState({
        store,
        prefix: stateOptions.prefix,
        description: `s3://${stateOptions.bucket}/${stateOptions.prefix}`,
        ...(stateOptions.breakLock ? { breakLock: stateOptions.breakLock } : {}),
      });
    };
    const applied = vi.fn(async (_input: { readonly state?: unknown; readonly planOnly?: boolean }) => 0);
    const stdout: string[] = [];
    const io = { cwd: project, stdout: (line: string) => stdout.push(line), stderr: vi.fn() };

    const code = await runApplicationEksProductDeploy({
      module: modulePath,
      profile,
      planOnly: false,
      platformOutputs,
      peerProducts: [peerPath],
      entrypoint,
      instance: instancePath,
      outDir: join(project, 'out'),
      awsProfile: 'staging-ops',
    }, io, {
      compile: ({ outDir }) => writeMinimalProductCompileOutput(outDir, namespace, profile),
      apply: applied,
      createRemoteState,
    });

    expect(code).toBe(0);
    expect(capturedRemoteOptions).toHaveLength(1);
    expect(capturedRemoteOptions[0]).toMatchObject({
      bucket: `${outputs.platform.name}-alchemy-state-${outputs.platform.accountId}-${outputs.platform.region}-an`,
      prefix: 'products/guestbook/staging',
      awsProfile: 'staging-ops',
      region: outputs.platform.region,
      accountId: outputs.platform.accountId,
    });
    expect(applied).toHaveBeenCalledOnce();
    expect(applied).toHaveBeenCalledWith(expect.objectContaining({
      state: {
        bucket: `${outputs.platform.name}-alchemy-state-${outputs.platform.accountId}-${outputs.platform.region}-an`,
        prefix: 'products/guestbook/staging',
        awsProfile: 'staging-ops',
        region: outputs.platform.region,
        accountId: outputs.platform.accountId,
      },
    }));
    expect(stdout.join('')).toContain(
      `Shared Alchemy state: s3://${outputs.platform.name}-alchemy-state-${outputs.platform.accountId}-${outputs.platform.region}-an/products/guestbook/staging`,
    );

    // State was persisted in S3 under the per-product/per-environment prefix, never on local disk.
    const stateDigest = digestApplicationDeploymentValue({
      cluster: outputs.cluster.arn,
      product: producer.product,
      environment: producer.environment,
    });
    const stateKey = `product-${stateDigest.slice(7)}`;
    const remoteEntry = await store.get(`products/guestbook/staging/eks-products/${stateKey}.json`);
    expect(remoteEntry?.text).toContain('event-reader');
    await expect(access(join(project, '.archimancy', 'state', 'eks-products', `${stateKey}.json`))).rejects.toThrow();
    await expect(access(join(project, '.archimancy', 'state', 'alchemy'))).rejects.toThrow();
  });

  it('never silently falls back to local state when S3 state is configured without AWS authority', async () => {
    const project = await mkdtemp(join(root, 'fail-closed-'));
    const profile = 'aws-staging';
    const spec = neutralProductSpec();
    const outputs = neutralIdentityPlatformOutputs();
    const modulePath = join(project, 'product.mjs');
    const platformOutputs = join(project, 'platform-outputs.json');
    await Promise.all([
      writeFile(join(project, 'package.json'), JSON.stringify({ name: 'neutral-fail-closed', type: 'module' })),
      writeFile(modulePath, `export default ${JSON.stringify({ apiVersion: 'archimancy.eksProductDefinition/v1alpha1', profiles: { [profile]: spec } })};\n`),
      writeFile(platformOutputs, JSON.stringify(outputs)),
    ]);

    const io = { cwd: project, stdout: vi.fn(), stderr: vi.fn() };
    await expect(runApplicationEksProductDeploy({
      module: modulePath,
      profile,
      planOnly: true,
      platformOutputs,
      outDir: join(project, 'out'),
      state: { bucket: 'custom-state-bucket', prefix: 'products/guestbook/staging' },
    }, io)).rejects.toThrow(/STATE_AUTHORITY_MISSING/);

    expect(() => resolveApplicationAlchemyRemoteState({
      state: { bucket: 'custom-state-bucket', prefix: 'products/guestbook/staging' },
    })).toThrow(/STATE_AUTHORITY_MISSING/);

    // Explicit state overrides the platform default while inheriting platform region/accountId/awsProfile.
    expect(resolveApplicationEksProductDeployState({
      outputs,
      spec,
      state: { bucket: 'custom-state-bucket', prefix: 'custom/guestbook/staging' },
      awsProfile: 'ops-profile',
      breakLock: 'stale-host:42',
    })).toEqual({
      bucket: 'custom-state-bucket',
      prefix: 'custom/guestbook/staging',
      awsProfile: 'ops-profile',
      region: outputs.platform.region,
      accountId: outputs.platform.accountId,
      breakLock: 'stale-host:42',
    });
  });

  it('fails closed when unmigrated local Alchemy state exists for an empty S3 prefix, then succeeds cleanly after state import', async () => {
    const project = await mkdtemp(join(root, 'migration-guard-'));
    const localStateRoot = join(project, '.archimancy', 'state', 'alchemy');
    const stackKey = 'app-guestbook-staging-direct-deadbeef';
    const stageDir = join(localStateRoot, 'alchemy-state', stackKey, 'installation');
    const identityDir = join(localStateRoot, 'identities');
    await mkdir(stageDir, { recursive: true });
    await mkdir(identityDir, { recursive: true });
    await writeFile(
      join(stageDir, 'resource.json'),
      JSON.stringify({ id: 'resource', type: 'Archimancy.Test', status: 'created', props: {}, attr: {} }),
    );
    await writeFile(
      join(identityDir, `${stackKey}.json`),
      JSON.stringify({ key: stackKey, digest: `sha256:${'a'.repeat(64)}`, claimedAt: '2026-01-01T00:00:00.000Z' }),
    );

    const store = createApplicationMemoryObjectStore();
    const remoteState = applicationObjectStoreRemoteState({
      store,
      prefix: 'products/guestbook/staging',
      description: 's3://example-platform-alchemy-state-123456789012-us-east-1-an/products/guestbook/staging',
    });
    const state = {
      bucket: 'example-platform-alchemy-state-123456789012-us-east-1-an',
      prefix: 'products/guestbook/staging',
      awsProfile: 'staging-ops',
      region: 'us-east-1',
    };

    // Unmigrated local state + empty S3 prefix => fail closed with exact state import guidance.
    await expect(assertRemoteAlchemyStateNotShadowedByLocalState({
      localStateRoot,
      remoteState,
      stackKey,
      state,
    })).rejects.toThrow(/LOCAL_STATE_MIGRATION_REQUIRED[\s\S]*archimancy state import --state-bucket example-platform-alchemy-state-123456789012-us-east-1-an --state-prefix products\/guestbook\/staging --aws-profile staging-ops --region us-east-1/);

    // Import local state byte-for-byte into S3 under the S3 writer lock.
    const report = await importApplicationAlchemyState({
      source: localStateRoot,
      destination: remoteState.storage,
      leaseProvider: remoteState.leaseProvider,
    });
    expect(report.written).toBe(2);

    // After migration, S3 has the stack state so the guard passes even while local files remain on disk.
    await expect(assertRemoteAlchemyStateNotShadowedByLocalState({
      localStateRoot,
      remoteState,
      stackKey,
      state,
    })).resolves.toBeUndefined();

    // After retiring the local state directory, S3-only operation continues cleanly.
    await rm(localStateRoot, { recursive: true, force: true });
    await expect(assertRemoteAlchemyStateNotShadowedByLocalState({
      localStateRoot,
      remoteState,
      stackKey,
      state,
    })).resolves.toBeUndefined();
  });

  it('wires resolveApplicationAlchemyRemoteState with eksProduct authority and never drops the S3 state location', () => {
    const captured: ApplicationAwsS3ProfileStateOptions[] = [];
    const store = createApplicationMemoryObjectStore();
    const remote = resolveApplicationAlchemyRemoteState({
      state: {
        bucket: 'example-platform-alchemy-state-123456789012-us-east-1-an',
        prefix: 'products/guestbook/staging',
        breakLock: 'old-host:9',
      },
      eksProduct: {
        awsProfile: 'staging-ops',
        // typecast: minimal plan fixture supplies the account/region fields read by resolveApplicationAlchemyRemoteState.
        plan: {
          apiVersion: 'archimancy.awsPlan/v1alpha1',
          application: 'guestbook',
          environment: 'staging',
          accountId: '123456789012',
          region: 'us-east-1',
          digest: `sha256:${'b'.repeat(64)}`,
          resources: [],
          runtimeArtifacts: [],
          runtimeAccess: {
            schemaVersion: 'archimancy.runtimeAccess/v1alpha1',
            application: 'guestbook',
            source: 'archimancy.eksProduct/guestbook/staging',
            workloads: [],
            providers: [],
            secrets: [],
            networkPolicies: [],
          },
        } as never,
        postgres: { namespace: 'platform-postgres', service: 'platform-rw', port: 5432 },
      },
    }, (options) => {
      captured.push(options);
      return applicationObjectStoreRemoteState({
        store,
        prefix: options.prefix,
        description: `s3://${options.bucket}/${options.prefix}`,
      });
    });

    expect(remote.description).toBe('s3://example-platform-alchemy-state-123456789012-us-east-1-an/products/guestbook/staging');
    expect(captured).toEqual([{
      bucket: 'example-platform-alchemy-state-123456789012-us-east-1-an',
      prefix: 'products/guestbook/staging',
      awsProfile: 'staging-ops',
      region: 'us-east-1',
      accountId: '123456789012',
      breakLock: { owner: 'old-host:9' },
    }]);
  });

  it('prefers published platform outputs alchemyState metadata when present and falls back cleanly for legacy outputs', () => {
    const withPublished = {
      platform: { name: 'example-platform', accountId: '123456789012', region: 'us-east-1', parentDomain: 'example.test' },
      alchemyState: {
        bucket: 'published-state-bucket-123456789012-us-west-2-an',
        region: 'us-west-2',
        prefix: 'archimancy',
        productPrefixTemplate: 'apps/{product}/envs/{environment}',
        kmsKeyArn: 'arn:aws:kms:us-west-2:123456789012:key/11111111-2222-3333-4444-555555555555',
      },
    };
    expect(applicationAwsPlatformProductStateLocation(withPublished, { product: 'catalog', environment: 'staging' })).toEqual({
      bucket: 'published-state-bucket-123456789012-us-west-2-an',
      prefix: 'apps/catalog/envs/staging',
    });
    expect(resolveApplicationEksProductDeployState({
      outputs: withPublished,
      spec: { product: 'catalog', environment: 'staging' },
      awsProfile: 'staging-ops',
    })).toEqual({
      bucket: 'published-state-bucket-123456789012-us-west-2-an',
      prefix: 'apps/catalog/envs/staging',
      region: 'us-west-2',
      accountId: '123456789012',
      awsProfile: 'staging-ops',
    });

    // Legacy platform outputs without alchemyState fall back to deterministic derivation.
    const legacy = {
      platform: { name: 'example-platform', accountId: '123456789012', region: 'us-east-1', parentDomain: 'example.test' },
    };
    expect(applicationAwsPlatformProductStateLocation(legacy, { product: 'catalog', environment: 'staging' })).toEqual({
      bucket: 'example-platform-alchemy-state-123456789012-us-east-1-an',
      prefix: 'products/catalog/staging',
    });
  });
});
