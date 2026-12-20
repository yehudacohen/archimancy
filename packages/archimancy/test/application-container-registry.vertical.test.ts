// typecast-file-boundary: vertical fixtures inspect normalized provider configuration and preserve literal discriminators for assertions.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ApplicationTypeKroHarborInstallationOptions, app, applicationGraphFor, ContainerRegistry, config, HarborInstallation, KubernetesCluster, ObjectStorage, secret } from '@archimancy/archimancy';
import { applicationDeploymentGraphForImplementationPlan, compileApplicationDeploymentGraph } from '@archimancy/deployment-compiler';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { bindApplicationTypeKroDirectNodes } from '@archimancy/deployment-typekro';
import { type } from 'arktype';
import { kubernetesComposition, simple } from 'typekro';
import { mapHarborLocalInstallationToHelmValues } from 'typekro/harbor';
import { describe, expect, it } from 'vitest';
import { assertExecutableGraphCoverage } from '../../deployment-alchemy/src/graph-coverage.js';
import { createApplicationAlchemyGraphDeployment } from '../../deployment-alchemy/src/index.js';
import { createApplicationKubernetesInfrastructureSafetyCapabilityForTest } from '../../deployment-provider-kubernetes/src/cluster-infrastructure-discovery.js';
import { applicationCapabilityImplementationMetadata } from '../src/application-capability-implementation.js';
import { applicationContainerRegistryFromGraph, resolveApplicationContainerRegistry } from '../src/deployment-registry.js';

describe('application ContainerRegistry capability', () => {
  it.each(['node-port', 'origin', 'configured-origin', 'installation-alias'] as const)(
    'materializes injected %s registry hosts through the selected installation and public resolver', async (route) => {
      const application = app('configured-registry', { namespace: 'application' });
      const isOrigin = route === 'origin' || route === 'configured-origin';
      const endpoint = isOrigin
        ? { ...ContainerRegistry.origin(route === 'configured-origin' ? config.env('REGISTRY_ORIGIN') : 'https://registry.example.test:8443'), pullHost: config.env('REGISTRY_PULL_HOST') }
        : ContainerRegistry.nodePort({ namespace: 'registry-system', service: 'harbor', port: 32_080,
          protocol: 'http', publishHost: config.env('REGISTRY_PUBLISH_HOST'),
          ...(route === 'node-port' ? { pullHost: config.env('REGISTRY_PULL_HOST') } : {}) });
      const installation = HarborInstallation.external({ endpoint,
        adminCredentials: { apiVersion: 'v1', kind: 'Secret', namespace: 'registry-system',
          name: 'harbor-admin', username: 'admin', passwordKey: 'password' } });
      application.profile('developer', profile => {
        profile.provide(HarborInstallation, installation);
        profile.provide(ContainerRegistry, ContainerRegistry.harbor({ installation, project: 'application',
          management: { secretNamespace: 'application' },
          ...(route === 'installation-alias' ? { pullHost: config.env('REGISTRY_PULL_HOST') } : {}) }));
      });
      const plan = application.implementationPlan('developer');
      const authored = applicationGraphFor(application.composition);
      if (!authored) throw new Error('Expected authored graph.');
      const installationId = plan.implementations.find(entry => entry.identity.capability.interface === 'HarborInstallation@v1alpha1')?.id;
      expect(plan.dependencies).toContainEqual(expect.objectContaining({ slot: 'installation', dependency: installationId }));
      expect(JSON.stringify(plan)).toContain('REGISTRY_PULL_HOST');
      expect(() => applicationDeploymentGraphForImplementationPlan(authored, plan, { configuration: {} }))
        .toThrow(/Required application configuration REGISTRY_(?:(?:PUBLISH|PULL)_HOST|ORIGIN) is not set/);
      const selected = applicationDeploymentGraphForImplementationPlan(authored, plan, {
        configuration: { REGISTRY_PUBLISH_HOST: 'publisher.example.test', REGISTRY_PULL_HOST: '127.0.0.1', REGISTRY_ORIGIN: 'HTTPS://REGISTRY.EXAMPLE.TEST:8443/' },
      });
      const provider = applicationContainerRegistryFromGraph(selected);
      const resolved = await resolveApplicationContainerRegistry(provider, async nodePort => {
        expect(nodePort).toMatchObject({ publishHost: 'publisher.example.test', port: 32_080 });
        return `http://${nodePort.publishHost}:${nodePort.port}`;
      });
      expect(resolved.origin).toBe(isOrigin ? 'https://registry.example.test:8443' : 'http://publisher.example.test:32080');
      expect(resolved.pullOrigin).toBe(isOrigin ? 'https://127.0.0.1:8443' : 'http://127.0.0.1:32080');
      expect(resolved.provider).toMatchObject({ project: 'application', management: { adminCredentials: { name: 'harbor-admin' } } });
      const physical = compileApplicationDeploymentGraph({
        graph: selected, implementationPlan: plan,
        sourceGraphDigest: `sha256:${'a'.repeat(64)}`, compilerVersion: '0.1.0',
        identity: { connection: { provider: 'kubernetes', cluster: 'test', digest: `sha256:${'b'.repeat(64)}` },
          application: 'configured-registry', controlPlaneNamespace: 'archimancy-system',
          instance: 'configured-registry', profile: 'developer' },
        strategy: 'kro', installationSpec: { name: 'configured-registry', profile: 'developer' }, artifacts: [],
      }).graph;
      expect(physical.nodes.filter(node => node.kind === 'externalReference' && node.id.endsWith('.harbor-installation')))
        .toEqual([expect.objectContaining({ lifecycle: { ownership: 'external', deletion: 'none', adoption: 'externalOnly' } })]);
      expect(physical.edges).toContainEqual(expect.objectContaining({ relationship: 'requiresReady',
        from: expect.stringMatching(/\.harbor-installation$/), to: expect.stringMatching(/\.harbor-project$/) }));
      expect(JSON.stringify(physical)).toContain('127.0.0.1');
      expect(JSON.stringify(physical)).not.toContain('REGISTRY_PULL_HOST');
      expect(JSON.stringify(authored)).not.toContain('publisher.example.test');
      expect(JSON.stringify(plan)).not.toContain('publisher.example.test');
    },
  );

  it('rejects non-string and Secret origin or host sources without evaluating configuration at authoring', () => {
    for (const host of [config.env.integer('REGISTRY_PORT'), config.env.url('REGISTRY_URL'), secret.env('REGISTRY_PASSWORD')]) {
      expect(() => ContainerRegistry.origin(host as never)).toThrow(/config.env/);
      expect(() => ContainerRegistry.nodePort({ namespace: 'registry-system', service: 'harbor', port: 32_080,
        protocol: 'http', publishHost: host as never })).toThrow(/config.env/);
      expect(() => ContainerRegistry.nodePort({ namespace: 'registry-system', service: 'harbor', port: 32_080,
        protocol: 'http', pullHost: host as never })).toThrow(/config.env/);
    }
  });

  it('records a credential-free Harbor deployment contract in the ApplicationGraph', () => {
    const application = app('registry-contract', { namespace: 'registry-contract' });
    const endpoint = ContainerRegistry.nodePort({
      namespace: 'harbor-system',
      service: 'harbor',
      port: 32_080,
      protocol: 'http',
      publishHost: '192.0.2.10',
      pullHost: '127.0.0.1',
    });
    const binding = application.provide(ContainerRegistry, ContainerRegistry.harbor({
      endpoint,
      project: 'registry-contract',
      pushCredentials: {
        apiVersion: 'v1',
        kind: 'Secret',
        name: 'registry-contract-push',
        namespace: 'registry-control',
      },
      pullSecret: {
        apiVersion: 'v1',
        kind: 'Secret',
        name: 'registry-contract-pull',
        namespace: 'registry-contract',
      },
      tls: { plainHttp: true },
    }));

    expect(binding).toMatchObject({
      kind: 'applicationProvider',
      implementation: { kind: 'harbor-container-registry', project: 'registry-contract' },
    });
    expect(applicationGraphFor(application.composition)?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'provider',
        interface: 'ContainerRegistry',
        implementation: 'harbor-container-registry',
        config: expect.objectContaining({
          bindingKind: 'provided',
          provider: 'harbor-container-registry',
          containerRegistry: {
            kind: 'harbor-container-registry',
            endpoint,
            project: 'registry-contract',
            pushCredentials: {
              apiVersion: 'v1',
              kind: 'Secret',
              name: 'registry-contract-push',
              namespace: 'registry-control',
            },
            pullSecret: {
              apiVersion: 'v1',
              kind: 'Secret',
              name: 'registry-contract-pull',
              namespace: 'registry-contract',
            },
            tls: { plainHttp: true },
          },
        }),
      }),
    ]));
  });

  it('binds two Harbor projects to the same exact installation implementation in the selected plan', () => {
    const application = app('shared-harbor-registry', { namespace: 'application' });
    const installation = HarborInstallation.external({
      cluster: KubernetesCluster.current({ namespace: 'registry-system' }),
      endpoint: ContainerRegistry.origin('https://harbor.example.test'),
      adminCredentials: { apiVersion: 'v1', kind: 'Secret', namespace: 'registry-system',
        name: 'harbor-admin', username: 'admin', passwordKey: 'password' },
    });
    const Images = ContainerRegistry.named('images');
    const Workers = ContainerRegistry.named('workers');
    application.profile('kubernetes', profile => {
      profile.provide(HarborInstallation, installation);
      profile.provide(Images, ContainerRegistry.harbor({
        installation, project: 'images', management: { secretNamespace: 'application' },
      }));
      profile.provide(Workers, ContainerRegistry.harbor({
        installation, project: 'workers', management: { secretNamespace: 'application' },
      }));
    });
    const plan = application.implementationPlan('kubernetes');
    const harbor = plan.implementations.filter(candidate => candidate.identity.capability.interface === 'HarborInstallation@v1alpha1');
    expect(harbor).toHaveLength(1);
    expect(harbor[0]?.identity.source).toBe('binding');
    expect(harbor[0]?.deploymentFamily).toBe('kubernetes');
    const dependentEdges = plan.dependencies.filter(edge => edge.dependency === harbor[0]?.id);
    expect(dependentEdges).toHaveLength(2);
    expect(dependentEdges.map(edge => edge.slot)).toEqual(['installation', 'installation']);
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Expected authored graph.');
    const selected = applicationDeploymentGraphForImplementationPlan(authored, plan);
    const installationProvider = selected.nodes.find(node => node.kind === 'provider' && node.interface === 'HarborInstallation');
    expect(installationProvider).toMatchObject({
      config: { assemblyBinding: { implementationId: harbor[0]?.id },
        harborInstallation: { kind: 'external-harbor-installation' } },
    });
    const registryProviders = selected.nodes.filter((node): node is Extract<typeof node, { kind: 'provider' }> => node.kind === 'provider'
      && node.interface === 'ContainerRegistry' && node.implementation === 'harbor-container-registry');
    expect(registryProviders).toHaveLength(2);
    for (const registry of registryProviders) {
      expect(registry.config?.assemblyDependencies).toEqual([expect.objectContaining({
        slot: 'installation', implementationId: harbor[0]?.id,
      })]);
    }
    const compiled = compileApplicationDeploymentGraph({
      graph: selected,
      implementationPlan: plan,
      sourceGraphDigest: `sha256:${'a'.repeat(64)}`,
      compilerVersion: '0.1.0',
      identity: {
        connection: { provider: 'kubernetes', cluster: 'test', digest: `sha256:${'b'.repeat(64)}` },
        application: 'shared-harbor-registry', controlPlaneNamespace: 'archimancy-system',
        instance: 'shared-harbor-registry', profile: 'kubernetes',
      },
      strategy: 'kro',
      installationSpec: { name: 'shared-harbor-registry', profile: 'kubernetes' },
      artifacts: [],
    }).graph;
    const installationNodeId = `external.${installationProvider?.id}.harbor-installation`;
    expect(compiled.nodes.filter(node => node.id === installationNodeId)).toHaveLength(1);
    expect(compiled.nodes.find(node => node.id === installationNodeId)).toMatchObject({
      kind: 'externalReference', lifecycle: { ownership: 'external', deletion: 'none' },
    });
    for (const registry of registryProviders) {
      expect(compiled.edges).toContainEqual({ from: installationNodeId,
        to: `external.${registry.id}.harbor-project`, relationship: 'requiresReady' });
    }
    expect(compiled.edges.some(edge => edge.from === installationNodeId && edge.to === 'kubernetes.application')).toBe(false);
    expect(() => assertExecutableGraphCoverage(compiled)).not.toThrow();
  });

  it.each(['injected', 'generated', 'generated-matching-overrides', 'redirected', 'collision', 'credential-shape', 'core-shape', 'jobservice-shape', 'registry-shape', 'rook', 'rook-mismatch', 'rook-override-secret', 'rook-override-bucket', 'rook-override-endpoint', 'rook-override-region', 'rook-override-type', 'rook-override-inline', 'rook-override-shape', 'rook-matching-overrides'] as const)('lowers TypeKro-owned Harbor with %s credentials through the public graph', async (route) => {
    const generatedCredentials = route !== 'injected';
    const application = app('owned-harbor-registry', { namespace: 'application' });
    const usesRook = route.startsWith('rook');
    const RegistryObjects = ObjectStorage.named('registry-objects');
    const objectStorage = ObjectStorage.rookCeph({
      cluster: KubernetesCluster.current({ namespace: 'bucket-system' }),
      name: 'harbor-bucket', namespace: 'bucket-system', bucket: 'harbor',
      region: 'test', endpoint: 'https://s3.example.test', storageClassName: 'bucket-retain',
      credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'harbor-bucket', namespace: 'bucket-system' },
    });
    // Preserve the public token-inferred binding signature; no narrowed cast.
    const objectsBinding = usesRook ? application.provide(RegistryObjects, objectStorage) : undefined;
    const installationOptions = {
      name: 'owned-harbor', namespace: 'registry-system', profile: 'local-development',
      exposure: { type: 'clusterIP', externalUrl: 'https://harbor.example.test',
        tls: { enabled: true, source: 'secret', secretName: 'harbor-tls' } },
      storage: { bucket: 'harbor', region: 'test', regionEndpoint: route === 'rook-mismatch' ? 'https://different.example.test' : 'https://s3.example.test',
        existingSecret: route === 'collision' ? 'harbor-admin' : 'harbor-storage' },
      adminPasswordSecret: { name: 'harbor-admin' },
      componentSecrets: { encryptionKey: 'harbor-encryption', core: 'harbor-core-secret',
        jobservice: 'harbor-jobservice-secret', registry: 'harbor-registry-secret',
        registryCredentials: 'harbor-registry-credentials', xsrf: 'harbor-xsrf' },
      ...(generatedCredentials ? { credentials: { kind: 'generated' as const } } : {}),
      ...(objectsBinding ? { dependencies: { objectStorage: objectsBinding } } : {}),
      ...(route === 'generated-matching-overrides' ? { values: {
        existingSecretAdminPassword: 'harbor-admin', existingSecretSecretKey: 'harbor-encryption',
        core: { existingSecret: 'harbor-core-secret', existingXsrfSecret: 'harbor-xsrf' },
        jobservice: { existingSecret: 'harbor-jobservice-secret' },
        registry: { existingSecret: 'harbor-registry-secret',
          credentials: { existingSecret: 'harbor-registry-credentials', username: 'harbor_registry_user' } },
        metrics: { enabled: true },
      } } : {}),
      ...(route === 'redirected' ? { values: { registry: { credentials: { username: 'different-user' } } } } : {}),
      ...(route === 'credential-shape' ? { values: { registry: { credentials: [] } } } : {}),
      ...(route === 'core-shape' ? { values: { core: false } } : {}),
      ...(route === 'jobservice-shape' ? { values: { jobservice: [] } } : {}),
      ...(route === 'registry-shape' ? { values: { registry: false } } : {}),
      ...(route.startsWith('rook-override') || route === 'rook-matching-overrides' ? { values: {
        persistence: { imageChartStorage: {
          type: route === 'rook-override-type' ? 'filesystem' : 's3',
          s3: route === 'rook-override-shape' ? [] : {
            existingSecret: route === 'rook-override-secret' ? 'different-secret' : 'harbor-storage',
            bucket: route === 'rook-override-bucket' ? 'different-bucket' : 'harbor',
            regionendpoint: route === 'rook-override-endpoint' ? 'https://different.example.test' : 'https://s3.example.test',
            secure: true, region: route === 'rook-override-region' ? 'different-region' : 'test',
            ...(route === 'rook-override-inline' ? { accesskey: 'synthetic-inline-key' } : {}),
          },
        } },
      } } : {}),
    } satisfies ApplicationTypeKroHarborInstallationOptions;
    const installation = HarborInstallation.typekro(installationOptions);
    application.profile('kubernetes', profile => {
      if (usesRook) profile.provide(RegistryObjects, objectStorage);
      profile.provide(HarborInstallation, installation);
      profile.provide(ContainerRegistry, ContainerRegistry.harbor({
        installation, project: 'application', management: { secretNamespace: 'application' },
        pullHost: '127.0.0.1',
      }));
    });
    const plan = application.implementationPlan('kubernetes');
    expect(plan.implementations.find(candidate => candidate.identity.capability.interface === 'HarborInstallation@v1alpha1')?.deploymentFamily).toBe('kubernetes');
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Expected authored graph.');
    const selected = applicationDeploymentGraphForImplementationPlan(authored, plan);
    const installationProvider = selected.nodes.find(node => node.kind === 'provider'
      && node.interface === 'HarborInstallation');
    const registryProvider = selected.nodes.find(node => node.kind === 'provider'
      && node.interface === 'ContainerRegistry');
    expect(installationProvider).toBeDefined();
    expect(registryProvider).toBeDefined();
    const compile = () => compileApplicationDeploymentGraph({
      graph: selected, implementationPlan: plan,
      sourceGraphDigest: `sha256:${'a'.repeat(64)}`, compilerVersion: '0.1.0',
      identity: {
        connection: { provider: 'kubernetes', cluster: 'test', digest: `sha256:${'b'.repeat(64)}` },
        application: 'owned-harbor-registry', controlPlaneNamespace: 'archimancy-system',
        instance: 'owned-harbor-registry', profile: 'kubernetes',
      },
      strategy: 'kro',
      installationSpec: { name: 'owned-harbor-registry', profile: 'kubernetes' },
      artifacts: [{ id: 'artifact.registry-readback', artifactType: 'containerImage',
        name: 'registry-readback', sourceDigest: `sha256:${'c'.repeat(64)}`,
        sourceDescriptor: { contextPath: '/tmp/harbor-plan',
          dockerfilePath: '/tmp/harbor-plan/Dockerfile' },
        logicalReference: 'archimancy/registry-readback:source' }],
      materializedComposition: {
        resources: [{ id: 'applicationConfig', template: {
          apiVersion: 'v1', kind: 'ConfigMap',
          metadata: { name: 'owned-harbor-registry', namespace: 'application' },
          data: { ready: 'true', image: 'archimancy/registry-readback:source' },
        } }],
        status: { ready: true },
      },
    }).graph;
    if (route === 'redirected' || route === 'collision' || route === 'rook-mismatch' || route.startsWith('rook-override') || route.endsWith('shape')) {
      expect(compile).toThrow(route === 'redirected' || (route.endsWith('shape') && !route.startsWith('rook')) ? /cannot redirect generated credential/
        : route.startsWith('rook-override') ? /chart values cannot redirect its selected ObjectStorage/
          : route === 'rook-mismatch' ? /S3 connection must match its selected ObjectStorage dependency/
          : /collides with an injected infrastructure Secret/);
      return;
    }
    const compiled = compile();
    const installationNodeId = `direct.${installationProvider?.id}.harbor-installation`;
    expect(compiled.nodes.filter(node => node.id === installationNodeId)).toHaveLength(1);
    expect(compiled.nodes.find(node => node.id === installationNodeId)).toMatchObject({
      kind: 'kubernetesDirect', spec: { compositionId: 'harbor-local-installation' },
      lifecycle: { ownership: 'shared', deletion: 'retain' },
    });
    if (usesRook) {
      expect(mapHarborLocalInstallationToHelmValues(installationOptions)).toMatchObject({
        persistence: { enabled: true, imageChartStorage: { type: 's3', s3: {
          existingSecret: 'harbor-storage', bucket: 'harbor', region: 'test',
          regionendpoint: 'https://s3.example.test', secure: true,
        } } },
      });
      const storageProvider = selected.nodes.find(node => node.kind === 'provider' && node.interface === 'ObjectStorage');
      const projectionId = `direct.${installationProvider?.id}.harbor-storage-credentials`;
      expect(compiled.nodes.find(node => node.id === projectionId)).toMatchObject({
        kind: 'kubernetesDirect', spec: { compositionId: 'harbor-rook-s3-credentials',
          configuration: { name: 'harbor-storage', namespace: 'registry-system',
            source: { namespace: 'bucket-system', claimName: 'harbor-bucket' } } },
        lifecycle: { ownership: 'application', deletion: 'retain' },
      });
      expect(compiled.edges).toContainEqual({ from: `direct.${storageProvider?.id}.claim`,
        to: projectionId, relationship: 'requiresReady' });
      expect(compiled.edges).toContainEqual({ from: projectionId,
        to: installationNodeId, relationship: 'requiresReady' });
      const projection = bindApplicationTypeKroDirectNodes(compiled, { namespace: 'registry-system' })[projectionId];
      const records = await projection?.declarations('direct');
      expect(records).toHaveLength(1);
      expect(records?.[0]?.props.artifactExecutionRecord).toContain('rookCredentials');
      expect(records?.[0]?.props.artifactExecutionRecord).toContain('harbor-bucket');
    }
    const generatedSecrets = compiled.nodes.filter(node => node.kind === 'externalProvider'
      && node.spec.resourceType === 'kubernetesGeneratedSecret');
    expect(generatedSecrets).toHaveLength(generatedCredentials ? 7 : 0);
    for (const secret of generatedSecrets) {
      expect(secret.lifecycle).toMatchObject({ ownership: 'application', deletion: 'retain' });
      expect(compiled.edges).toContainEqual({
        from: secret.id, to: installationNodeId, relationship: 'requiresReady',
      });
    }
    if (generatedCredentials) {
      expect(mapHarborLocalInstallationToHelmValues(installationOptions)).toMatchObject({
        existingSecretAdminPassword: 'harbor-admin',
        existingSecretSecretKey: 'harbor-encryption',
        core: { existingSecret: 'harbor-core-secret', existingXsrfSecret: 'harbor-xsrf' },
        jobservice: { existingSecret: 'harbor-jobservice-secret' },
        registry: { existingSecret: 'harbor-registry-secret',
          credentials: { existingSecret: 'harbor-registry-credentials' } },
      });
      expect(generatedSecrets.find(node => node.kind === 'externalProvider'
        && node.spec.configuration?.name === 'harbor-registry-credentials')).toMatchObject({
        spec: { configuration: { values: {
          REGISTRY_PASSWD: { kind: 'random', bytes: 32, encoding: 'base64url' },
          REGISTRY_HTPASSWD: { kind: 'htpasswd', username: 'harbor_registry_user',
            passwordKey: 'REGISTRY_PASSWD', rounds: 12 },
        } } },
      });
    }
    expect(compiled.edges).toContainEqual({ from: installationNodeId,
      to: `external.${registryProvider?.id}.harbor-project`, relationship: 'requiresReady' });
    expect(compiled.edges.some(edge => edge.from === installationNodeId && edge.to === 'kubernetes.application')).toBe(false);
    const binding = bindApplicationTypeKroDirectNodes(compiled, { namespace: 'registry-system' })[installationNodeId];
    expect(binding?.compositionId).toBe('harbor-local-installation');
    const declarations = await binding?.declarations('kro');
    const serialized = JSON.stringify(declarations);
    expect(serialized).toContain('HelmRelease');
    expect(serialized).toContain('harbor-storage');
    expect(serialized).toContain('harbor-admin');

    const stateRoot = await mkdtemp(join(tmpdir(), 'archimancy-selected-harbor-plan-'));
    try {
      const definition = {
        name: 'owned-harbor-registry', apiVersion: 'testing.archimancy.com/v1alpha1',
        kind: 'OwnedHarborRegistry', spec: type({ name: 'string' }),
        status: type({ ready: 'boolean' }),
      };
      const source = kubernetesComposition(definition, (spec) => {
        simple.ConfigMap({ id: 'applicationConfig', name: spec.name, data: { ready: 'true' } });
        return { ready: true };
      });
      Object.defineProperty(source, '__archimancyTypeKroDefinition', {
        value: definition, enumerable: false,
      });
      const deployment = await createApplicationAlchemyGraphDeployment({
        graph: compiled, source, spec: { name: 'owned-harbor-registry' }, stateRoot,
        artifactRegistry: { type: 'harbor', registry: 'https://harbor.example.test',
          project: 'application' },
        infrastructureSafety: createApplicationKubernetesInfrastructureSafetyCapabilityForTest({
          client: { async read() { throw { statusCode: 404 }; }, async list() { return []; } },
          clusterIdentity: 'kubernetes-cluster/test', providerBindingIdentity: 'provider-binding/test',
          providerBindingDigest: digestApplicationDeploymentValue({ binding: 'test' }),
          connectionDigest: compiled.metadata.identity.connection.digest,
        }),
        factory: { namespace: 'application', waitForReady: false },
      });
      const alchemyPlan = await deployment.plan();
      expect(alchemyPlan.changes).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'TypeKro.KroResource' }),
        expect.objectContaining({ type: 'Archimancy.HarborProject' }),
        expect.objectContaining({ type: 'Archimancy.ContainerArtifact' }),
      ]));
      expect(alchemyPlan.changes.filter(change => change.type === 'Archimancy.GeneratedSecret'))
        .toHaveLength(generatedCredentials ? 7 : 0);
    } finally {
      await rm(stateRoot, { recursive: true, force: true });
    }
  });

  it.each(['literal', 'configured', 'configured-standalone'] as const)('keeps production Harbor %s origin, TLS, storage, database and cache inputs in the selected TypeKro installation', async route => {
    const configured = route !== 'literal';
    const standalone = route === 'configured-standalone';
    const application = app('production-harbor-registry', { namespace: 'application' });
    const resources = { requests: { cpu: '250m', memory: '512Mi' }, limits: { cpu: '1', memory: '1Gi' } };
    const installation = HarborInstallation.typekro({
      name: 'production-harbor', namespace: 'registry-system', profile: 'production',
      exposure: { type: 'ingress', externalUrl: configured ? config.env('HARBOR_ORIGIN') : 'https://harbor.example.test',
        tls: { enabled: true, source: 'secret', secretName: 'harbor-tls' },
        ingress: { host: 'harbor.example.test', className: 'nginx' } },
      certificate: { secretName: 'harbor-tls', issuerRef: { name: 'platform-ca', kind: 'ClusterIssuer' } },
      storage: { bucket: 'harbor', region: 'test', regionEndpoint: 'https://s3.example.test',
        existingSecret: 'harbor-storage', secure: true, skipVerify: false },
      database: { host: 'harbor-rw.database.svc', username: 'harbor', database: 'harbor',
        existingSecret: 'harbor-database', sslMode: 'verify-full' },
      cache: { address: 'valkey-primary.valkey.svc:6379', existingSecret: 'harbor-valkey',
        tls: { enabled: true, caBundleSecretName: 'valkey-ca' } },
      adminPasswordSecret: { name: 'harbor-admin' },
      componentSecrets: { encryptionKey: 'harbor-encryption', core: 'harbor-core-secret',
        jobservice: 'harbor-jobservice-secret', registry: 'harbor-registry-secret',
        registryCredentials: 'harbor-registry-credentials', xsrf: 'harbor-xsrf' },
      networkPolicy: { enabled: true,
        ingressNamespaceLabels: { 'kubernetes.io/metadata.name': 'ingress-nginx' },
        egressNamespaceLabels: [{ 'kubernetes.io/metadata.name': 'database' },
          { 'kubernetes.io/metadata.name': 'valkey' }] },
      replicas: { core: 2, portal: 2, registry: 2, jobservice: 2, exporter: 2 },
      resources: { core: resources, portal: resources, registry: resources,
        jobservice: resources, exporter: resources },
    });
    const registry = ContainerRegistry.harbor({
      installation, project: 'application', management: { secretNamespace: 'application' },
    });
    application.profile('kubernetes', profile => {
      profile.provide(HarborInstallation, installation);
      if (!standalone) profile.provide(ContainerRegistry, registry);
    });
    const plan = application.implementationPlan('kubernetes');
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Expected authored graph.');
    const compile = (graph: Parameters<typeof compileApplicationDeploymentGraph>[0]['graph']) => compileApplicationDeploymentGraph({
      graph, implementationPlan: plan,
      sourceGraphDigest: `sha256:${'a'.repeat(64)}`, compilerVersion: '0.1.0',
      identity: { connection: { provider: 'kubernetes', cluster: 'test', digest: `sha256:${'b'.repeat(64)}` },
        application: 'production-harbor-registry', controlPlaneNamespace: 'archimancy-system',
        instance: 'production-harbor-registry', profile: 'kubernetes' },
      strategy: 'kro', installationSpec: { name: 'production-harbor-registry', profile: 'kubernetes' },
      artifacts: [],
    }).graph;
    if (configured) {
      expect(() => applicationDeploymentGraphForImplementationPlan(authored, plan, { configuration: {} }))
        .toThrow(/Required application configuration HARBOR_ORIGIN is not set/);
      await expect(resolveApplicationContainerRegistry(registry, async () => {
        throw new Error('Unresolved origin must not discover an endpoint');
      })).rejects.toThrow(/configuration must be materialized/);
      for (const origin of ['https://user:synthetic-password@harbor.example.test',
        'https://harbor.example.test/path', 'https://harbor.example.test?query=value',
        'https://harbor.example.test#fragment', 'not-an-origin']) {
        if (!standalone) expect(() => applicationContainerRegistryFromGraph(
          applicationDeploymentGraphForImplementationPlan(authored, plan, {
            configuration: { HARBOR_ORIGIN: origin },
          }),
        )).toThrow();
        expect(() => compile(applicationDeploymentGraphForImplementationPlan(authored, plan, {
          configuration: { HARBOR_ORIGIN: origin },
        }))).toThrow();
      }
    }
    const selected = applicationDeploymentGraphForImplementationPlan(authored, plan, {
      configuration: { HARBOR_ORIGIN: 'HTTPS://HARBOR.EXAMPLE.TEST:443/' },
    });
    if (!standalone) {
      const resolved = await resolveApplicationContainerRegistry(applicationContainerRegistryFromGraph(selected), async () => {
        throw new Error('Origin endpoint must not perform NodePort discovery');
      });
      expect(resolved.origin).toBe('https://harbor.example.test');
    }
    const installationProvider = selected.nodes.find(node => node.kind === 'provider'
      && node.interface === 'HarborInstallation');
    const registryProvider = selected.nodes.find(node => node.kind === 'provider'
      && node.interface === 'ContainerRegistry');
    const compiled = compile(selected);
    const installationNodeId = `direct.${installationProvider?.id}.harbor-installation`;
    expect(compiled.nodes.find(node => node.id === installationNodeId)).toMatchObject({
      kind: 'kubernetesDirect', spec: { compositionId: 'harbor-production-installation' },
      lifecycle: { ownership: 'shared', deletion: 'retain' },
    });
    if (!standalone) expect(compiled.edges).toContainEqual({ from: installationNodeId,
      to: `external.${registryProvider?.id}.harbor-project`, relationship: 'requiresReady' });
    const binding = bindApplicationTypeKroDirectNodes(compiled, { namespace: 'registry-system' })[installationNodeId];
    expect(binding?.compositionId).toBe('harbor-production-installation');
    const declarations = await binding?.declarations('kro');
    const serialized = JSON.stringify(declarations);
    expect(serialized).not.toContain('HARBOR_ORIGIN');
    expect(serialized).toContain(configured ? 'HTTPS://HARBOR.EXAMPLE.TEST:443/' : 'https://harbor.example.test');
    for (const required of ['HelmRelease', 'harbor-tls', 'harbor-storage', 'harbor-database',
      'harbor-valkey', 'valkey-ca', 'harbor-rw.database.svc', 'valkey-primary.valkey.svc:6379']) {
      expect(serialized).toContain(required);
    }
  });

  it('accepts an explicit TypeKro installation and an external Harbor connection as distinct dependencies', () => {
    const owned = ContainerRegistry.harbor({
      installation: HarborInstallation.typekro({
          name: 'shared-harbor', profile: 'local-development', namespace: 'harbor-system',
          exposure: { type: 'clusterIP', externalUrl: 'https://harbor.example.test',
            tls: { enabled: true, source: 'secret', secretName: 'harbor-tls' } },
          storage: { bucket: 'harbor', region: 'test', regionEndpoint: 'https://s3.example.test',
            existingSecret: 'harbor-storage' },
          adminPasswordSecret: { name: 'harbor-admin' },
          componentSecrets: {
            encryptionKey: 'harbor-encryption', core: 'harbor-core-secret',
            jobservice: 'harbor-jobservice-secret', registry: 'harbor-registry-secret',
            registryCredentials: 'harbor-registry-credentials', xsrf: 'harbor-xsrf',
          },
        }),
      project: 'application', management: { secretNamespace: 'application' },
      pullHost: '127.0.0.1',
    });
    expect(owned).toMatchObject({
      kind: 'harbor-container-registry',
      endpoint: { kind: 'origin', origin: 'https://harbor.example.test', pullHost: '127.0.0.1' },
      management: { adminCredentials: { name: 'harbor-admin', namespace: 'harbor-system' } },
      installation: { kind: 'typekro-harbor-installation' },
    });

    const external = ContainerRegistry.harbor({
      installation: HarborInstallation.external({
        endpoint: ContainerRegistry.origin('https://retained-harbor.example.test'),
        adminCredentials: { apiVersion: 'v1', kind: 'Secret', namespace: 'registry-system',
          name: 'retained-harbor-admin', username: 'admin', passwordKey: 'password' },
      }),
      project: 'application', management: { secretNamespace: 'application' },
    });
    expect(external).toMatchObject({
      kind: 'harbor-container-registry',
      endpoint: { kind: 'origin', origin: 'https://retained-harbor.example.test' },
      management: { adminCredentials: { name: 'retained-harbor-admin', namespace: 'registry-system' } },
      installation: { kind: 'external-harbor-installation' },
    });
    expect(ContainerRegistry.local()).not.toHaveProperty('installation');
    const application = app('typed-installation-registry', { namespace: 'application' });
    application.provide(HarborInstallation, HarborInstallation.typekro({
      name: 'shared-harbor', profile: 'local-development', namespace: 'harbor-system',
      exposure: { type: 'clusterIP', externalUrl: 'https://harbor.example.test', tls: { enabled: true, source: 'secret', secretName: 'harbor-tls' } },
      storage: { bucket: 'harbor', region: 'test', regionEndpoint: 'https://s3.example.test', existingSecret: 'harbor-storage' },
      adminPasswordSecret: { name: 'harbor-admin' },
      componentSecrets: { encryptionKey: 'harbor-encryption', core: 'harbor-core-secret', jobservice: 'harbor-jobservice-secret', registry: 'harbor-registry-secret', registryCredentials: 'harbor-registry-credentials', xsrf: 'harbor-xsrf' },
    }));
    application.provide(ContainerRegistry, owned);
    expect(applicationGraphFor(application.composition)?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'provider', interface: 'ContainerRegistry',
        config: expect.objectContaining({ containerRegistry: expect.objectContaining({
          installation: expect.objectContaining({ kind: 'typekro-harbor-installation' }),
        }) }),
      }),
    ]));
  });

  it('records an installation-selected deployment provider', () => {
    const application = app('selected-registry', {
      apiVersion: 'applications.example.test/v1alpha1',
      kind: 'SelectedRegistryInstallation',
      spec: type({ profile: "'starter' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    const local = ContainerRegistry.local();
    const external = ContainerRegistry.oci({
      endpoint: ContainerRegistry.origin('https://registry.example.test'),
      repositoryPrefix: 'selected-registry',
    });
    application.provide(ContainerRegistry, application.selectProvider(application.installation.spec.profile, {
      external,
      default: local,
    }));

    const provider = applicationGraphFor(application.composition)?.nodes.find((node) => node.kind === 'provider' && node.interface === 'ContainerRegistry');
    expect(provider).toMatchObject({
      kind: 'provider',
      implementation: 'application-provider-selection',
      config: {
        containerRegistry: {
          kind: 'application-provider-selection',
          selector: 'schema.spec.profile',
          cases: { external: { kind: 'oci-container-registry' } },
          default: { kind: 'orbstack-container-registry' },
        },
      },
    });
  });

  it('derives a cluster-global Harbor project from the concrete installation while keeping Secret names resolvable', () => {
    const application = app('installable-registry', {
      apiVersion: 'applications.example.test/v1alpha1',
      kind: 'RegistryInstallation',
      spec: type({ name: 'string' }),
      status: type({ ready: 'boolean' }),
    });
    const project = application.installation.spec.name;
    const endpoint = ContainerRegistry.nodePort({ namespace: 'harbor-system', service: 'harbor', port: 32_080, protocol: 'http' });
    expect(() => ContainerRegistry.harbor({
      endpoint,
      project,
      management: {
        adminCredentials: { apiVersion: 'v1', kind: 'Secret', name: 'harbor-admin', namespace: 'harbor-system' },
        secretNamespace: project,
      },
    })).toThrow(/requires explicit management\.pushSecretName and management\.pullSecretName/);

    application.provide(ContainerRegistry, ContainerRegistry.harbor({
      endpoint,
      project,
      management: {
        adminCredentials: { apiVersion: 'v1', kind: 'Secret', name: 'harbor-admin', namespace: 'harbor-system' },
        secretNamespace: project,
        pushSecretName: 'registry-push',
        pullSecretName: 'registry-pull',
      },
    }));
    const provider = applicationGraphFor(application.composition)?.nodes.find((node) => node.kind === 'provider' && node.interface === 'ContainerRegistry');
    if (provider?.kind !== 'provider') throw new Error('Expected an installation-derived ContainerRegistry provider node.');
    const installationName = ['$', '{schema.spec.name}'].join('');
    expect(provider?.config?.containerRegistry).toMatchObject({
      project: installationName,
      pushCredentials: { name: 'registry-push', namespace: installationName },
      pullSecret: { name: 'registry-pull', namespace: installationName },
    });
  });

  it('authors a local binding while retaining the OrbStack image-store contract and rejects unsafe Harbor declarations', () => {
    const local = ContainerRegistry.local();
    expect(local).toEqual({ kind: 'orbstack-container-registry' });
    expect(applicationCapabilityImplementationMetadata(local)?.provider.export).toBe('ContainerRegistry.local');
    expect(ContainerRegistry.orbstack()).toEqual({ kind: 'orbstack-container-registry' });
    expect(applicationCapabilityImplementationMetadata(ContainerRegistry.orbstack())?.provider.export).toBe('ContainerRegistry.orbstack');
    expect(ContainerRegistry.oci({
      endpoint: ContainerRegistry.origin('https://registry.example.test'),
      repositoryPrefix: 'applications',
    })).toMatchObject({ kind: 'oci-container-registry', repositoryPrefix: 'applications' });
    expect(() => ContainerRegistry.harbor({
      endpoint: ContainerRegistry.origin('https://harbor.example.test'),
      project: 'applications',
      pushCredentials: {
        apiVersion: 'v1',
        kind: 'Secret',
        name: 'push',
        namespace: 'control',
      },
    } as never)).toThrow(/pullSecret/);
    expect(() => ContainerRegistry.nodePort({
      namespace: 'harbor-system',
      service: 'harbor',
      port: 32_080,
      protocol: 'http',
      publishHost: ' ',
    })).toThrow(/publishHost must not be empty/);
    expect(() => ContainerRegistry.nodePort({
      namespace: 'harbor-system',
      service: 'harbor',
      port: 32_080,
      protocol: 'http',
      pullHost: ' ',
    })).toThrow(/pullHost must not be empty/);
    expect(ContainerRegistry.origin('HTTPS://REGISTRY.EXAMPLE.TEST:443/')).toEqual({
      kind: 'origin',
      origin: 'https://registry.example.test',
    });
    for (const origin of [
      'https://robot:secret@registry.example.test',
      'https://registry.example.test/project',
      'https://registry.example.test?token=secret',
      'https://registry.example.test#credential',
      'ftp://registry.example.test',
      ' https://registry.example.test',
    ]) {
      expect(() => ContainerRegistry.origin(origin)).toThrow(/ContainerRegistry origin/);
    }
  });

  it('derives purpose-scoped robot Secret references from one managed Harbor project declaration', () => {
    expect(ContainerRegistry.harbor({
      endpoint: ContainerRegistry.nodePort({
        namespace: 'harbor-system',
        service: 'harbor',
        port: 32_080,
        protocol: 'http',
      }),
      project: 'chirp',
      management: {
        adminCredentials: {
          apiVersion: 'v1',
          kind: 'Secret',
          name: 'harbor-admin',
          namespace: 'harbor-system',
          username: 'admin',
          passwordKey: 'HARBOR_ADMIN_PASSWORD',
        },
        secretNamespace: 'chirp',
        autoScan: true,
        autoSbomGeneration: true,
        immutableTags: { tagPattern: 'sha-*' },
        retention: { keepMostRecent: 50 },
      },
      tls: { plainHttp: true },
    })).toMatchObject({
      kind: 'harbor-container-registry',
      project: 'chirp',
      pushCredentials: {
        apiVersion: 'v1',
        kind: 'Secret',
        name: 'chirp-registry-push',
        namespace: 'chirp',
        dockerConfigJsonKey: '.dockerconfigjson',
      },
      pullSecret: {
        apiVersion: 'v1',
        kind: 'Secret',
        name: 'chirp-registry-pull',
        namespace: 'chirp',
      },
    });
    expect(() => ContainerRegistry.harbor({
      endpoint: ContainerRegistry.origin('https://harbor.example.test'),
      project: 'chirp',
      management: {
        adminCredentials: {
          apiVersion: 'v1',
          kind: 'Secret',
          name: 'harbor-admin',
          namespace: 'harbor-system',
          username: 'admin',
          usernameKey: 'username',
        },
        secretNamespace: 'chirp',
      },
    })).toThrow(/either username or usernameKey/);
  });
});
