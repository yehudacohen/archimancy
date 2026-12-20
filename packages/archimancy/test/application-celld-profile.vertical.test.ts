import { ActorRuntime, app, applicationGraphFor, CelldOperator, config, ContainerRegistry, KubernetesCluster, ObjectStorage } from '@archimancy/archimancy';
import { applicationCelldRuntimeManifest, applicationDeploymentGraphForImplementationPlan,
  builtinApplicationDeploymentContributors, compileApplicationDeploymentGraph } from '@archimancy/deployment-compiler';
import type { ApplicationDeploymentPlanningContext } from '@archimancy/deployment-compiler';
import { describe, expect, it } from 'vitest';

describe('Celld profile dependencies', () => {
  it.each([
    `registry.example.test:32080/celld/operator@sha256:${'a'.repeat(64)}`,
    `sha256:${'a'.repeat(64)}`,
  ])('retains exact external operator image %s without an owned operator bootstrap', image => {
    const application = app('celld-external', { namespace: 'celld-external' });
    const cluster = KubernetesCluster.current({ namespace: 'celld-external' });
    const registry = ContainerRegistry.local();
    const objects = ObjectStorage.s3({ bucket: 'celld-state', region: 'us-east-1', ownership: 'external',
      credentialsSecret: { apiVersion: 'v1', kind: 'Secret', namespace: 'celld-external', name: 'celld-state' } });
    const operator = CelldOperator.external({ cluster,
      crd: { name: 'celldfleets.celld.archimancy.io', uid: 'retained-crd-uid' },
      deployment: { namespace: 'celld-system', name: 'celld-operator', uid: 'retained-deployment-uid',
        image,
        replicas: 2, serviceAccountName: 'celld-operator' },
    });
    application.profile('external', profile => {
      profile.provide(ContainerRegistry, registry);
      profile.provide(ObjectStorage, objects);
      profile.provide(CelldOperator, operator);
      profile.provide(ActorRuntime, ActorRuntime.celld({ cluster, registry, operator }));
    });
    const plan = application.implementationPlan('external');
    const actors = plan.implementations.find(implementation => implementation.identity.capability.interface === 'ActorRuntime@v1alpha1');
    const selectedOperator = plan.implementations.find(implementation => implementation.identity.capability.interface === 'CelldOperator@v1alpha1');
    expect(plan.dependencies).toEqual(expect.arrayContaining([
      expect.objectContaining({ consumer: actors?.id, slot: 'operator', dependency: selectedOperator?.id }),
    ]));
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected Celld application graph.');
    const selected = applicationDeploymentGraphForImplementationPlan(graph, plan);
    expect(selected.nodes.find(node => node.kind === 'provider' && node.interface === 'CelldOperator')).toMatchObject({
      implementation: 'external-celld-operator',
      config: { celldOperator: { kind: 'external-celld-operator', crd: { uid: 'retained-crd-uid' } } },
    });
    const provider = selected.nodes.find(node => node.kind === 'provider' && node.interface === 'ActorRuntime');
    if (provider?.kind !== 'provider') throw new Error('Expected selected Celld provider.');
    const runtimeManifest = applicationCelldRuntimeManifest(`sha256:${'1'.repeat(64)}`);
    const contributor = builtinApplicationDeploymentContributors().find(candidate =>
      candidate.interface === 'ActorRuntime' && candidate.implementation === 'celld-actors');
    const contribution = contributor?.contribute(provider, {
      graph: selected, implementationPlan: plan, target: 'kubernetes', profile: 'external', instance: 'qualification', strategy: 'direct',
      connection: { provider: 'kubernetes', cluster: 'orbstack', digest: `sha256:${'0'.repeat(64)}` },
      installationSpec: {},
      artifacts: [{ id: 'artifact.celld-runtime', artifactType: 'containerImage', name: 'celld-actor-runtime',
        sourceDigest: runtimeManifest.manifestDigest, sourceDescriptor: JSON.parse(JSON.stringify({ runtimeManifest })),
        logicalReference: 'archimancy/celld-actor-runtime:source' }],
      materializedComposition: { resources: [{ id: 'celldExternalHttpService', template: {
        apiVersion: 'v1', kind: 'Service', metadata: { name: 'celld-external-api', namespace: 'celld-external',
          labels: { 'app.kubernetes.io/component': 'typed-http' } },
        spec: { selector: { 'app.kubernetes.io/component': 'typed-http' },
          ports: [{ name: 'http', port: 8080, targetPort: 'http' }] },
      } }], status: {} },
    });
    const selectedOperatorProvider = selected.nodes.find(node => node.kind === 'provider' && node.interface === 'CelldOperator');
    if (selectedOperatorProvider?.kind !== 'provider') throw new Error('Expected selected Celld operator provider.');
    const operatorContributor = builtinApplicationDeploymentContributors().find(candidate =>
      candidate.interface === 'CelldOperator' && candidate.implementation === 'external-celld-operator');
    const operatorContribution = operatorContributor?.contribute(selectedOperatorProvider, {
      graph: selected, implementationPlan: plan, target: 'kubernetes', profile: 'external', instance: 'qualification', strategy: 'direct',
      connection: { provider: 'kubernetes', cluster: 'orbstack', digest: `sha256:${'0'.repeat(64)}` },
      installationSpec: {}, artifacts: [], materializedComposition: { resources: [], status: {} },
    });
    const operatorNodeId = `external.${selectedOperatorProvider.id}.celld-operator`;
    expect(operatorContribution?.nodes.find(node => node.id === operatorNodeId)).toMatchObject({
      kind: 'externalProvider', lifecycle: { ownership: 'external' },
      spec: { resourceType: 'celldOperatorReadiness', configuration: {
        crd: { uid: 'retained-crd-uid' }, controller: { uid: 'retained-deployment-uid', image },
      } },
    });
    expect(contribution?.nodes.some(node => node.id === operatorNodeId)).toBe(false);
    expect(contribution?.edges).toContainEqual({ from: operatorNodeId,
      to: `direct.${provider.id}.celld`, relationship: 'requiresReady' });
    expect(contribution?.edges.some(edge => edge.from === 'artifact.operator.archimancy-celld-operator')).toBe(false);
    const compiled = compileApplicationDeploymentGraph({
      graph: selected, implementationPlan: plan,
      sourceGraphDigest: `sha256:${'1'.repeat(64)}`, compilerVersion: '0.1.0',
      identity: {
        connection: { provider: 'kubernetes', cluster: 'orbstack', digest: `sha256:${'0'.repeat(64)}` },
        application: 'celld-external', controlPlaneNamespace: 'archimancy-system',
        instance: 'qualification', profile: 'external',
      },
      strategy: 'direct', installationSpec: {},
      artifacts: [{ id: 'artifact.celld-runtime', artifactType: 'containerImage', name: 'celld-actor-runtime',
        sourceDigest: runtimeManifest.manifestDigest, sourceDescriptor: JSON.parse(JSON.stringify({ runtimeManifest })),
        logicalReference: 'archimancy/celld-actor-runtime:source' }],
      materializedComposition: { resources: [{ id: 'celldExternalHttpService', template: {
        apiVersion: 'v1', kind: 'Service', metadata: { name: 'celld-external-api', namespace: 'celld-external',
          labels: { 'app.kubernetes.io/component': 'typed-http' } },
        spec: { selector: { 'app.kubernetes.io/component': 'typed-http' },
          ports: [{ name: 'http', port: 8080, targetPort: 'http' }] },
      } }], status: {} },
    });
    expect(compiled.graph.nodes.filter(node => node.id === operatorNodeId)).toHaveLength(1);
    expect(compiled.graph.edges).toContainEqual({ from: operatorNodeId,
      to: `direct.${provider.id}.celld`, relationship: 'requiresReady' });
  });

  it('rejects mutable or malformed external operator images rather than inventing provenance', () => {
    const cluster = KubernetesCluster.current({ namespace: 'operator-image-fixture' });
    for (const image of ['celld:latest', 'sha256:', `sha256:${'a'.repeat(63)}`, `sha256:${'A'.repeat(64)}`,
      `sha256:${'a'.repeat(64)}\n`, `registry.example/celld@sha256:${'a'.repeat(63)}`]) {
      expect(() => CelldOperator.external({ cluster,
        crd: { name: 'celldfleets.celld.archimancy.io', uid: 'crd-uid' },
        deployment: { namespace: 'operators', name: 'celld', uid: 'deployment-uid',
          image, replicas: 2, serviceAccountName: 'celld' },
      })).toThrow('immutable image identities');
    }
  });

  it('resolves the documented cluster and registry authoring form through selected ObjectStorage', () => {
    const application = app('celld-profile', { namespace: 'celld-profile' });
    const registry = ContainerRegistry.local();
    const objects = ObjectStorage.s3({
      bucket: 'celld-state', region: 'us-east-1', ownership: 'external',
      credentialsSecret: { apiVersion: 'v1', kind: 'Secret', namespace: 'celld-profile', name: 'celld-state' },
    });
    application.profile('starter', profile => {
      profile.provide(ContainerRegistry, registry);
      profile.provide(ObjectStorage, objects);
      profile.provide(ActorRuntime, ActorRuntime.celld({
        cluster: KubernetesCluster.current({ namespace: 'celld-profile' }), registry,
      }));
    });

    const plan = application.implementationPlan('starter');
    const actors = plan.implementations.find(implementation => implementation.identity.capability.interface === 'ActorRuntime@v1alpha1');
    const cluster = plan.implementations.find(implementation => implementation.identity.capability.interface === 'KubernetesCluster@v1alpha1');
    const storage = plan.implementations.find(implementation => implementation.identity.capability.interface === 'ObjectStorage@v1alpha1');
    const images = plan.implementations.find(implementation => implementation.identity.capability.interface === 'ContainerRegistry@v1alpha1');
    expect(actors && cluster && storage && images).toBeTruthy();
    expect(plan.dependencies.filter(edge => edge.consumer === actors?.id)).toEqual(expect.arrayContaining([
      expect.objectContaining({ slot: 'cluster', dependency: cluster?.id }),
      expect.objectContaining({ slot: 'state-store', dependency: storage?.id }),
      expect.objectContaining({ slot: 'registry', dependency: images?.id }),
    ]));
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected Celld application graph.');
    const selected = applicationDeploymentGraphForImplementationPlan(graph, plan);
    expect(selected.nodes.filter(node => node.kind === 'provider' && node.interface === 'KubernetesCluster')).toHaveLength(0);
    const provider = selected.nodes.find(node => node.kind === 'provider' && node.interface === 'ActorRuntime');
    expect(provider).toMatchObject({
      implementation: 'celld-actors',
      config: {
        actorRuntime: { kind: 'celld-actors', cluster: { kind: 'current-kubernetes-cluster' } },
        assemblyDependencies: expect.arrayContaining([
          expect.objectContaining({ slot: 'cluster', implementationId: cluster?.id }),
          expect.objectContaining({ slot: 'state-store', implementationId: storage?.id }),
          expect.objectContaining({ slot: 'registry', implementationId: images?.id }),
        ]),
      },
    });
    if (provider?.kind !== 'provider') throw new Error('Expected selected Celld provider.');
    const runtimeManifest = applicationCelldRuntimeManifest(`sha256:${'1'.repeat(64)}`);
    const contributor = builtinApplicationDeploymentContributors().find(candidate =>
      candidate.interface === 'ActorRuntime' && candidate.implementation === 'celld-actors');
    const contribution = contributor?.contribute(provider, {
      graph: selected, implementationPlan: plan, target: 'kubernetes', profile: 'starter', instance: 'qualification', strategy: 'direct',
      connection: { provider: 'kubernetes', cluster: 'orbstack', digest: `sha256:${'0'.repeat(64)}` },
      installationSpec: {},
      artifacts: [{ id: 'artifact.celld-runtime', artifactType: 'containerImage', name: 'celld-actor-runtime',
        sourceDigest: runtimeManifest.manifestDigest, sourceDescriptor: JSON.parse(JSON.stringify({ runtimeManifest })),
        logicalReference: 'archimancy/celld-actor-runtime:source' }],
      materializedComposition: { resources: [{ id: 'celldProfileHttpService', template: {
        apiVersion: 'v1', kind: 'Service', metadata: { name: 'celld-profile-api', namespace: 'celld-profile',
          labels: { 'app.kubernetes.io/component': 'typed-http' } },
        spec: { selector: { 'app.kubernetes.io/component': 'typed-http' },
          ports: [{ name: 'http', port: 8080, targetPort: 'http' }] },
      } }], status: {} },
    });
    expect(contribution?.nodes.find(node => node.id === `direct.${provider.id}.celld`)).toMatchObject({
      kind: 'kubernetesDirect', spec: { configuration: { fleet: { objectStore: { bucket: 'celld-state' } } } },
    });
  });
  it('lowers an authored configured cluster while fencing missing values and contradictory selection', () => {
    const application = app('configured-celld', { namespace: 'configured-celld' });
    const cluster = KubernetesCluster.current({ namespace: config.env('CELLD_NAMESPACE') });
    const registry = ContainerRegistry.local();
    application.profile('starter', profile => {
      profile.provide(ContainerRegistry, registry);
      profile.provide(ObjectStorage, ObjectStorage.s3({ bucket: 'celld-state', region: 'us-east-1', ownership: 'external',
        credentialsSecret: { apiVersion: 'v1', kind: 'Secret', namespace: 'configured-celld', name: 'celld-state' } }));
      profile.provide(ActorRuntime, ActorRuntime.celld({ cluster, registry }));
    });
    const plan = application.implementationPlan('starter');
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected authored application graph.');
    expect(() => applicationDeploymentGraphForImplementationPlan(graph, plan, { configuration: {} })).toThrow(/CELLD_NAMESPACE/u);
    const selected = applicationDeploymentGraphForImplementationPlan(graph, plan, { configuration: { CELLD_NAMESPACE: 'configured-celld' } });
    const provider = selected.nodes.find(node => node.kind === 'provider' && node.interface === 'ActorRuntime');
    if (provider?.kind !== 'provider') throw new Error('Expected selected actor.');
    const runtimeManifest = applicationCelldRuntimeManifest(`sha256:${'1'.repeat(64)}`);
    const contributor = builtinApplicationDeploymentContributors().find(candidate => candidate.interface === 'ActorRuntime' && candidate.implementation === 'celld-actors');
    if (!contributor) throw new Error('Expected maintained Celld contributor.');
    const context: ApplicationDeploymentPlanningContext = {
      graph: selected, implementationPlan: plan, target: 'kubernetes', profile: 'starter', instance: 'qualification', strategy: 'direct',
      connection: { provider: 'kubernetes', cluster: 'orbstack', digest: `sha256:${'0'.repeat(64)}` }, installationSpec: {},
      artifacts: [{ id: 'artifact.celld-runtime', artifactType: 'containerImage', name: 'celld-actor-runtime', sourceDigest: runtimeManifest.manifestDigest,
        sourceDescriptor: JSON.parse(JSON.stringify({ runtimeManifest })), logicalReference: 'archimancy/celld-actor-runtime:source' }],
      materializedComposition: { resources: [{ id: 'configuredCelldHttp', template: {
        apiVersion: 'v1', kind: 'Service', metadata: { name: 'configured-celld-api', namespace: 'configured-celld', labels: { 'app.kubernetes.io/component': 'typed-http' } },
        spec: { selector: { 'app.kubernetes.io/component': 'typed-http' }, ports: [{ name: 'http', port: 8080, targetPort: 'http' }] },
      } }], status: {} },
    };
    expect(contributor.contribute(provider, context).nodes.find(node => node.id === `direct.${provider.id}.celld`)).toMatchObject({ scope: { namespace: 'configured-celld' } });
    const actorConfiguration = provider.config?.actorRuntime;
    if (!actorConfiguration || typeof actorConfiguration !== 'object' || Array.isArray(actorConfiguration)) throw new Error('Expected actor configuration.');
    expect(() => contributor.contribute({ ...provider, config: { ...provider.config,
      actorRuntime: { ...actorConfiguration, cluster: { kind: 'current-kubernetes-cluster', namespace: 'contradictory' } },
    } }, context)).toThrow(/configuration provenance differs/u);
    expect(() => contributor.contribute(provider, { ...context, implementationPlan: { ...plan,
      dependencies: plan.dependencies.filter(edge => edge.slot !== 'cluster'),
    } })).toThrow(/no exact selected KubernetesCluster/u);
  });

});
