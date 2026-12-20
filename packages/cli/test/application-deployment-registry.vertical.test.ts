import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationGraph } from '@archimancy/core';
import { ContainerRegistry, secret } from '@archimancy/archimancy';
import { resolveApplicationContainerRegistry } from '@archimancy/archimancy/deployment-registry';
import { afterEach, describe, expect, it } from 'vitest';

import { assertOrbstackRegistryNodes, resolveDeploymentContainerRegistry } from '../src/application-deployment-registry.js';
import { applicationAlchemyArtifactRegistry } from '../src/application-alchemy-deployment.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { force: true, recursive: true })),
  );
});

describe('deployment registry profile resolution', () => {
  it('publishes multiple EKS product artifacts through one retained ECR repository', () => {
    const origin = 'https://111122223333.dkr.ecr.us-east-1.amazonaws.com';
    const repositoryPrefix = 'example/web';
    const resolved = {
      provider: {
        kind: 'ecr' as const,
        account: { kind: 'aws-account' as const, accountId: '111122223333', region: 'us-east-1', credentials: secret.env('EXAMPLE_AWS_CREDENTIALS') },
        repositoryPrefix,
      },
      origin, pullOrigin: origin, remote: true, repositoryPrefix,
    };
    expect(applicationAlchemyArtifactRegistry(resolved, 'staging', true)).toEqual({
      type: 'oci', registry: origin, fixedRepository: repositoryPrefix, credentialBinding: 'aws-ecr',
    });
    expect(() => applicationAlchemyArtifactRegistry(resolved, 'staging')).toThrow(/native AWS deployment plan/u);
  });
  it.each([
    ['HTTP://REGISTRY.EXAMPLE.TEST:80/', 'http://registry.example.test', true],
    ['HTTPS://REGISTRY.EXAMPLE.TEST:443/', 'https://registry.example.test', false],
  ] as const)('selects publisher TLS from the canonical materialized origin %s', async (origin, expected, plainHttp) => {
    const provider = ContainerRegistry.oci({ endpoint: { kind: 'origin', origin }, repositoryPrefix: 'application' });
    const resolved = await resolveApplicationContainerRegistry(provider, async () => {
      throw new Error('Origin resolution must not discover a NodePort');
    });
    expect(resolved.origin).toBe(expected);
    const registry = applicationAlchemyArtifactRegistry(resolved, 'test');
    expect(registry).toMatchObject({ type: 'oci', registry: expected });
    expect(registry.type === 'oci' && registry.tls?.plainHttp === true).toBe(plainHttp);
  });

  it('rejects an OrbStack image-store binding for Kind or mixed Kubernetes nodes', () => {
    const orbstack = { status: { nodeInfo: {
      osImage: 'OrbStack', containerRuntimeVersion: 'docker://28.5.2',
    } } };
    const kind = { status: { nodeInfo: {
      osImage: 'Debian GNU/Linux 12', containerRuntimeVersion: 'containerd://2.1.3',
    } } };
    expect(() => assertOrbstackRegistryNodes('orbstack', [orbstack])).not.toThrow();
    expect(() => assertOrbstackRegistryNodes('kind', [kind]))
      .toThrow(/ContainerRegistry\.local\(\).*Select a reachable OCI or Harbor registry binding/u);
    expect(() => assertOrbstackRegistryNodes('mixed', [orbstack, kind]))
      .toThrow(/every selected cluster node must use the OrbStack image store/u);
    expect(() => assertOrbstackRegistryNodes('empty', [])).toThrow(/OrbStack image store/u);
  });

  it('resolves only the unqualified default and never evaluates inactive named-provider metadata', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-registry-'));
    temporaryDirectories.push(directory);
    const graphPath = join(directory, 'application-graph.json');
    const bundlePath = join(directory, 'bundle.json');
    const starter = {
      kind: 'oci-container-registry',
      endpoint: {
        kind: 'origin',
        origin: 'https://starter.registry.example.test',
      },
      repositoryPrefix: 'chirp',
    };
    const external = {
      kind: 'oci-container-registry',
      endpoint: {
        kind: 'origin',
        origin: '${schema.spec.providers.registry.origin}',
      },
      repositoryPrefix: '${schema.spec.providers.registry.repositoryPrefix}',
    };
    const graph: ApplicationGraph = {
      apiVersion: 'archimancy.appGraph/v1alpha1',
      kind: 'ApplicationGraph',
      metadata: { name: 'chirp' },
      nodes: [
        {
          id: 'provider.container-registry',
          kind: 'provider',
          name: 'ContainerRegistry',
          stability: 'stable',
          interface: 'ContainerRegistry',
          implementation: 'application-provider-selection',
          config: {
            bindingKind: 'provided',
            aliasOf: 'provider.container-registry.v1alpha1.images',
            containerRegistry: {
              kind: 'application-provider-selection',
              selector: 'schema.spec.profile',
              cases: { starter, external },
              default: starter,
            },
          },
        },
        {
          id: 'provider.container-registry.v1alpha1.images',
          kind: 'provider',
          name: 'ContainerRegistry',
          stability: 'stable',
          interface: 'ContainerRegistry',
          implementation: 'application-provider-selection',
          config: {
            bindingKind: 'provided',
            qualification: {
              apiVersion: 'archimancy.providerQualification/v1alpha1',
              capability: 'ContainerRegistry',
              compatibilityRevision: 'v1alpha1',
              key: 'ContainerRegistry@v1alpha1:images',
              name: 'images',
            },
            containerRegistry: {
              kind: 'application-provider-selection',
              selector: 'schema.spec.profile',
              cases: { starter, external },
              default: starter,
            },
            profile: {
              branches: [
                {
                  variant: 'external',
                  implementation: 'oci-container-registry',
                  config: external,
                },
              ],
            },
          },
        },
      ],
      edges: [],
      providerRequirements: [],
      providerBindings: [],
      compatibility: {
        stablePublicApis: [],
        documentedInternalContracts: [],
        experimentalSurfaces: [],
        postV3Surfaces: [],
        labels: [],
      },
    };
    await writeFile(graphPath, `${JSON.stringify(graph)}\n`);
    await writeFile(bundlePath, `${JSON.stringify({
      spec: {
        applicationGraph: { path: graphPath },
      },
    })}\n`);

    const resolved = await resolveDeploymentContainerRegistry(
      bundlePath,
      'unused',
      { profile: 'starter' },
      { cwd: directory, stdout() {} },
    );

    expect(resolved).toMatchObject({
      remote: true,
      origin: 'https://starter.registry.example.test',
      repositoryPrefix: 'chirp',
    });

    await writeFile(graphPath, `${JSON.stringify({ ...graph, nodes: [] })}\n`);
    await expect(resolveDeploymentContainerRegistry(
      bundlePath, 'unused', { profile: 'starter' }, { cwd: directory, stdout() {} },
    )).rejects.toThrow(/no selected ContainerRegistry provider/u);

    await writeFile(graphPath, `${JSON.stringify({ ...graph, nodes: [graph.nodes[1]] })}\n`);
    await expect(resolveDeploymentContainerRegistry(
      bundlePath, 'unused', { profile: 'starter' }, { cwd: directory, stdout() {} },
    )).rejects.toThrow(/named ContainerRegistry providers but no unqualified application default/u);

    await writeFile(bundlePath, `${JSON.stringify({ spec: {} })}\n`);
    await expect(resolveDeploymentContainerRegistry(
      bundlePath, 'unused', { profile: 'starter' }, { cwd: directory, stdout() {} },
    )).rejects.toThrow(/does not reference an ApplicationGraph/u);
  });
});
