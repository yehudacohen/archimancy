import {
  app,
  applicationGraphFor,
  Database,
  TransactionalDatabase,
  type,
} from '@archimancy/archimancy';
import { validateApplicationGraph } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import {
  applicationInProcessImplementationDependencies,
  pruneUnreachedApplicationImplementations,
} from '../src/implementation-contributions.js';
import {
  applicationSatelliteHubBrokerHost,
  applicationSatelliteHubDiscoveryEnvironment,
  applicationSatelliteHubEnvVarName,
  applicationSatelliteHubServiceUrl,
  applicationSatelliteHubWorkloadName,
  compileApplicationSatelliteHubResources,
} from '../src/satellite-hub-plan.js';

describe('managed satellite hub EKS workload compilation', () => {
  it('compiles application.satellite(...) into a hardened Deployment, ClusterIP Service (HTTP + broker), PDB, HTTPRoute, and sibling discovery env', () => {
    const application = app('neutral-hub', {
      namespace: 'neutral-staging',
      spec: type({ name: 'string' }),
      status: type({ ready: 'boolean' }),
    });
    const db = Database.postgres.local();
    application.provide(TransactionalDatabase, db);

    const handle = application.satellite('edge-relay', {
      entrypoint: 'scripts/run-edge-relay-hub.ts',
      httpPort: 8090,
      brokerPort: 8443,
      replicas: 2,
      healthPath: '/healthz',
      exposure: {
        visibility: 'public',
        hostname: 'relay.example.test',
        pathPrefix: '/v1/relay',
      },
      env: {
        RELAY_MODE: 'route-only',
      },
    });
    expect(handle.name).toBe('edge-relay');

    // Re-acquiring the handle without options is idempotent and preserves the node config.
    expect(application.satellite('edge-relay').name).toBe('edge-relay');

    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected authored application graph.');
    expect(validateApplicationGraph(graph).filter((d) => d.severity === 'error')).toEqual([]);

    const satelliteNodes = graph.nodes.filter((node) => node.kind === 'satellite');
    expect(satelliteNodes).toHaveLength(1);
    expect(satelliteNodes[0]).toMatchObject({
      id: 'satellite.edge-relay',
      kind: 'satellite',
      name: 'edge-relay',
      entrypoint: 'scripts/run-edge-relay-hub.ts',
      httpPort: 8090,
      brokerPort: 8443,
      replicas: 2,
      healthPath: '/healthz',
    });

    const compiled = compileApplicationSatelliteHubResources({
      graph,
      image: '123456789012.dkr.ecr.us-east-1.amazonaws.com/neutral-hub:v1',
    });
    expect(compiled).toHaveLength(1);
    const workload = compiled[0];
    if (!workload) throw new Error('Expected compiled satellite hub workload.');
    expect(workload.workloadName).toBe('neutral-hub-edge-relay-hub');
    expect(workload.workloadName).toBe(applicationSatelliteHubWorkloadName('neutral-hub', 'edge-relay'));
    expect(workload.serviceUrl).toBe('http://neutral-hub-edge-relay-hub.neutral-staging.svc.cluster.local:8090');
    expect(workload.serviceUrl).toBe(applicationSatelliteHubServiceUrl('neutral-hub', 'edge-relay', 'neutral-staging', 8090));
    expect(workload.brokerHost).toBe('neutral-hub-edge-relay-hub.neutral-staging.svc.cluster.local');
    expect(workload.brokerHost).toBe(applicationSatelliteHubBrokerHost('neutral-hub', 'edge-relay', 'neutral-staging'));

    const kinds = workload.resources.map((resource) => resource.kind);
    expect(kinds).toEqual(['ServiceAccount', 'Service', 'Deployment', 'PodDisruptionBudget', 'HTTPRoute']);

    const service = workload.resources.find((resource) => resource.kind === 'Service');
    expect(service).toMatchObject({
      apiVersion: 'v1',
      kind: 'Service',
      metadata: { name: 'neutral-hub-edge-relay-hub', namespace: 'neutral-staging' },
      spec: {
        type: 'ClusterIP',
        trafficDistribution: 'PreferClose',
        ports: [
          { name: 'http', protocol: 'TCP', port: 8090, targetPort: 'http' },
          { name: 'broker', protocol: 'TCP', port: 8443, targetPort: 'broker' },
        ],
      },
    });

    const deployment = workload.resources.find((resource) => resource.kind === 'Deployment');
    const selector = deployment?.spec && typeof deployment.spec === 'object'
      ? Reflect.get(deployment.spec, 'selector')
      : undefined;
    const matchLabels = selector && typeof selector === 'object'
      ? Reflect.get(selector, 'matchLabels')
      : undefined;
    expect(matchLabels).toBeTruthy();
    expect(deployment).toMatchObject({
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'neutral-hub-edge-relay-hub', namespace: 'neutral-staging' },
      spec: {
        replicas: 2,
        template: {
          spec: {
            serviceAccountName: 'neutral-hub-edge-relay-hub',
            automountServiceAccountToken: false,
            securityContext: { seccompProfile: { type: 'RuntimeDefault' } },
            containers: [{
              name: 'satellite-hub',
              image: '123456789012.dkr.ecr.us-east-1.amazonaws.com/neutral-hub:v1',
              ports: [
                { name: 'http', protocol: 'TCP', containerPort: 8090 },
                { name: 'broker', protocol: 'TCP', containerPort: 8443 },
              ],
              readinessProbe: { httpGet: { path: '/healthz', port: 'http' } },
              livenessProbe: { httpGet: { path: '/healthz', port: 'http' } },
              securityContext: {
                allowPrivilegeEscalation: false,
                readOnlyRootFilesystem: true,
                runAsNonRoot: true,
                capabilities: { drop: ['ALL'] },
              },
            }],
            topologySpreadConstraints: [{
              maxSkew: 1,
              topologyKey: 'kubernetes.io/hostname',
              whenUnsatisfiable: 'ScheduleAnyway',
              labelSelector: {
                matchLabels,
              },
            }],
            affinity: {
              podAntiAffinity: {
                preferredDuringSchedulingIgnoredDuringExecution: [{
                  weight: 100,
                  podAffinityTerm: {
                    labelSelector: {
                      matchLabels,
                    },
                    topologyKey: 'kubernetes.io/hostname',
                  },
                }],
              },
            },
          },
        },
      },
    });

    const route = workload.resources.find((resource) => resource.kind === 'HTTPRoute');
    expect(route).toMatchObject({
      apiVersion: 'gateway.networking.k8s.io/v1',
      kind: 'HTTPRoute',
      spec: {
        parentRefs: [{ kind: 'Gateway', name: 'public', namespace: 'platform-gateway' }],
        hostnames: ['relay.example.test'],
        rules: [{
          matches: [{ path: { type: 'PathPrefix', value: '/v1/relay' } }],
          backendRefs: [{ kind: 'Service', name: 'neutral-hub-edge-relay-hub', port: 8090 }],
        }],
      },
    });

    const discoveryEnv = applicationSatelliteHubDiscoveryEnvironment(graph, 'neutral-staging');
    expect(discoveryEnv).toEqual([
      {
        name: applicationSatelliteHubEnvVarName('edge-relay', 'HUB_URL'),
        value: 'http://neutral-hub-edge-relay-hub.neutral-staging.svc.cluster.local:8090',
      },
      {
        name: applicationSatelliteHubEnvVarName('edge-relay', 'BROKER_HOST'),
        value: 'neutral-hub-edge-relay-hub.neutral-staging.svc.cluster.local',
      },
      {
        name: applicationSatelliteHubEnvVarName('edge-relay', 'BROKER_PORT'),
        value: '8443',
      },
      {
        name: 'ARCHIMANCY_SATELLITE_HUB_URL',
        value: 'http://neutral-hub-edge-relay-hub.neutral-staging.svc.cluster.local:8090',
      },
      {
        name: 'ARCHIMANCY_SATELLITE_BROKER_HOST',
        value: 'neutral-hub-edge-relay-hub.neutral-staging.svc.cluster.local',
      },
      {
        name: 'ARCHIMANCY_SATELLITE_BROKER_PORT',
        value: '8443',
      },
    ]);
  });

  it('supports multiple satellites without colliding env aliases and remains compatible with local implementation admission', () => {
    const application = app('neutral-multi-sat', {
      namespace: 'neutral-local',
      spec: type({ name: 'string' }),
      status: type({ ready: 'boolean' }),
    });
    const db = Database.postgres.local();
    application.provide(TransactionalDatabase, db);
    application.profile('local', (profile) => {
      profile.provide(TransactionalDatabase, db);
    });
    application.satellite('alpha', { httpPort: 8090 });
    application.satellite('beta', { httpPort: 8091, brokerPort: 8444 });

    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected authored application graph.');
    expect(validateApplicationGraph(graph).filter((d) => d.severity === 'error')).toEqual([]);

    const compiled = compileApplicationSatelliteHubResources({ graph });
    expect(compiled.map((w) => w.workloadName)).toEqual([
      'neutral-multi-sat-alpha-hub',
      'neutral-multi-sat-beta-hub',
    ]);
    // Single-replica satellites omit PDB and undeclared exposure omits HTTPRoute.
    expect(compiled[0]?.resources.map((r) => r.kind)).toEqual(['ServiceAccount', 'Service', 'Deployment']);
    expect(compiled[1]?.resources.map((r) => r.kind)).toEqual(['ServiceAccount', 'Service', 'Deployment']);

    const discovery = applicationSatelliteHubDiscoveryEnvironment(graph, 'neutral-local');
    expect(discovery.map((e) => e.name)).toEqual([
      'ARCHIMANCY_SATELLITE_ALPHA_HUB_URL',
      'ARCHIMANCY_SATELLITE_BETA_HUB_URL',
      'ARCHIMANCY_SATELLITE_BETA_BROKER_HOST',
      'ARCHIMANCY_SATELLITE_BETA_BROKER_PORT',
    ]);

    // Local implementation admission admits the graph with zero unreached infrastructure refusals.
    const plan = application.implementationPlan('local');
    const nativeIds = new Set(
      plan.implementations
        .filter((item) => item.identity.provider.export === 'Database.postgres.local')
        .map((item) => item.id),
    );
    const inProcessIds = new Set(
      plan.implementations
        .filter((item) => applicationInProcessImplementationDependencies(item, plan.dependencies)?.every((e) => nativeIds.has(e.dependency)) === true)
        .map((item) => item.id),
    );
    const pruning = pruneUnreachedApplicationImplementations(graph, plan, new Set([...nativeIds, ...inProcessIds]));
    expect(pruning.refused).toEqual([]);
  });

  it('inherits product hostname and gateway sectionName onto HTTPRoute when satellite.exposure.hostname is omitted', () => {
    const application = app('neutral-bound-sat', {
      namespace: 'neutral-bound',
      spec: type({ name: 'string' }),
      status: type({ ready: 'boolean' }),
    });
    application.satellite('relay', {
      httpPort: 8090,
      exposure: { visibility: 'internal', pathPrefix: '/v1/relay' },
    });

    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected authored application graph.');
    const compiled = compileApplicationSatelliteHubResources({
      graph,
      namespace: 'neutral-bound',
      hostname: 'app.staging.example.test',
      gatewayName: 'internal',
      gatewayNamespace: 'platform-gateway',
      gatewaySectionName: 'https',
    });
    expect(compiled).toHaveLength(1);
    const httpRoute = compiled[0]?.resources.find((r) => r.kind === 'HTTPRoute');
    expect(httpRoute).toBeDefined();
    expect(httpRoute?.spec).toMatchObject({
      hostnames: ['app.staging.example.test'],
      parentRefs: [{
        group: 'gateway.networking.k8s.io',
        kind: 'Gateway',
        name: 'internal',
        namespace: 'platform-gateway',
        sectionName: 'https',
      }],
    });
  });

  it('compiles lakehouse-bound satellites with external ServiceAccount, /tmp scratch volume, and 1Gi memory limit', () => {
    const application = app('neutral-lakehouse-sat', {
      namespace: 'neutral-staging',
      spec: type({ name: 'string' }),
      status: type({ ready: 'boolean' }),
    });
    expect(() => application.satellite('bad-ops', {
      httpPort: 8091,
      lakehouse: { operations: [] },
    })).toThrow(/lakehouse\.operations/u);
    expect(() => application.satellite('bad-sa', {
      httpPort: 8091,
      lakehouse: { serviceAccount: 'default', operations: ['read'] },
    })).toThrow(/lakehouse\.serviceAccount/u);

    application.satellite('archiver', {
      entrypoint: 'scripts/run-archiver.ts',
      httpPort: 8091,
      replicas: 1,
      healthPath: '/healthz',
      lakehouse: {
        serviceAccount: 'neutral-lakehouse-writer',
        operations: ['write', 'read'],
      },
    });

    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected authored application graph.');
    const satNode = graph.nodes.find((n) => n.kind === 'satellite' && n.name === 'archiver');
    expect(satNode?.kind === 'satellite' ? satNode.lakehouse : undefined).toEqual({
      serviceAccount: 'neutral-lakehouse-writer',
      operations: ['read', 'write'],
    });

    const compiled = compileApplicationSatelliteHubResources({
      graph,
      namespace: 'neutral-staging',
    });
    expect(compiled).toHaveLength(1);
    const workload = compiled[0];
    if (!workload) throw new Error('Expected compiled lakehouse satellite workload.');
    // External ServiceAccount is provisioned by eks-product-plan, so no duplicate ServiceAccount resource is emitted.
    expect(workload.resources.map((r) => r.kind)).toEqual(['Service', 'Deployment']);
    const deployment = workload.resources.find((r) => r.kind === 'Deployment');
    expect(deployment).toMatchObject({
      spec: {
        template: {
          spec: {
            serviceAccountName: 'neutral-lakehouse-writer',
            volumes: [{ name: 'tmp', emptyDir: {} }],
            containers: [{
              name: 'satellite-hub',
              volumeMounts: [{ name: 'tmp', mountPath: '/tmp' }],
              resources: {
                requests: { cpu: '100m', memory: '256Mi' },
                limits: { cpu: '1000m', memory: '1Gi' },
              },
              securityContext: {
                readOnlyRootFilesystem: true,
              },
            }],
          },
        },
      },
    });
  });

  it('emits TLSRoute passthrough, scoped ingress NetworkPolicy, and brokerTlsSecret env vars when configured', () => {
    const application = app('neutral-hub', {
      namespace: 'neutral-prod',
      spec: type({ name: 'string' }),
      status: type({ ready: 'boolean' }),
    });
    application.satellite('edge-relay', {
      httpPort: 8090,
      brokerPort: 8443,
      exposure: {
        visibility: 'public',
        hostname: 'relay.example.com',
        pathPrefix: '/v1/relay',
        brokerExposure: {
          hostname: 'broker.example.com',
          gatewayName: 'edge-public',
          gatewayNamespace: 'edge-gateway',
          gatewaySectionName: 'tls-passthrough',
        },
      },
      brokerTlsSecret: {
        secretName: 'relay-broker-tls',
      },
    });

    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected authored application graph.');
    expect(validateApplicationGraph(graph).filter((d) => d.severity === 'error')).toEqual([]);

    const [workload] = compileApplicationSatelliteHubResources({
      graph,
      namespace: 'neutral-prod',
      protectedDomain: 'example.com',
    });
    if (!workload) throw new Error('Expected compiled satellite hub workload.');
    expect(workload.resources.map((r) => r.kind)).toEqual([
      'ServiceAccount', 'Service', 'Deployment', 'HTTPRoute', 'TLSRoute', 'NetworkPolicy',
    ]);

    const deployment = workload.resources.find((r) => r.kind === 'Deployment');
    // typecast: compiled Deployment JSON spec is inspected directly in this test.
    const env = ((deployment?.spec as { template?: { spec?: { containers?: { env?: unknown[] }[] } } })
      ?.template?.spec?.containers?.[0]?.env ?? []);
    expect(env).toEqual(expect.arrayContaining([
      { name: 'ARCHIMANCY_SATELLITE_BROKER_TLS_KEY', valueFrom: { secretKeyRef: { name: 'relay-broker-tls', key: 'tls.key' } } },
      { name: 'ARCHIMANCY_SATELLITE_BROKER_TLS_CERT', valueFrom: { secretKeyRef: { name: 'relay-broker-tls', key: 'tls.crt' } } },
    ]));

    const tlsRoute = workload.resources.find((r) => r.kind === 'TLSRoute');
    expect(tlsRoute).toMatchObject({
      apiVersion: 'gateway.networking.k8s.io/v1alpha2',
      kind: 'TLSRoute',
      metadata: { name: 'neutral-hub-edge-relay-hub-broker', namespace: 'neutral-prod' },
      spec: {
        parentRefs: [{
          group: 'gateway.networking.k8s.io',
          kind: 'Gateway',
          name: 'edge-public',
          namespace: 'edge-gateway',
          sectionName: 'tls-passthrough',
        }],
        hostnames: ['broker.example.com'],
        rules: [{ backendRefs: [{ kind: 'Service', name: 'neutral-hub-edge-relay-hub', port: 8443 }] }],
      },
    });

    const netpol = workload.resources.find((r) => r.kind === 'NetworkPolicy');
    expect(netpol).toMatchObject({
      apiVersion: 'networking.k8s.io/v1',
      kind: 'NetworkPolicy',
      metadata: { name: 'neutral-hub-edge-relay-hub-broker-ingress', namespace: 'neutral-prod' },
      spec: {
        podSelector: { matchLabels: { 'app.kubernetes.io/name': 'neutral-hub-edge-relay-hub' } },
        policyTypes: ['Ingress'],
        ingress: [{
          from: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'edge-gateway' } } }],
          ports: [{ protocol: 'TCP', port: 8443 }],
        }],
      },
    });

    // Rejects brokerExposure or brokerTlsSecret without brokerPort, or tlsPassthrough: false.
    const invalidApp = app('invalid-hub', { namespace: 'neutral-prod', spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) });
    invalidApp.satellite('bad', {
      httpPort: 8090,
      exposure: { visibility: 'public', pathPrefix: '/v1/relay', brokerExposure: { hostname: 'broker.example.com' } },
    });
    const invalidGraph = applicationGraphFor(invalidApp.composition);
    if (!invalidGraph) throw new Error('Expected invalid graph.');
    expect(validateApplicationGraph(invalidGraph).some((d) => d.severity === 'error')).toBe(true);
    expect(() => compileApplicationSatelliteHubResources({ graph: invalidGraph })).toThrow('SATELLITE_BROKER_EXPOSURE_INVALID');

    const nonPassthroughApp = app('non-pt-hub', { namespace: 'neutral-prod', spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) });
    nonPassthroughApp.satellite('bad', {
      httpPort: 8090,
      brokerPort: 8443,
      exposure: { visibility: 'public', pathPrefix: '/v1/relay', brokerExposure: { hostname: 'broker.example.com', tlsPassthrough: false } },
    });
    const nonPtGraph = applicationGraphFor(nonPassthroughApp.composition);
    if (!nonPtGraph) throw new Error('Expected non-passthrough graph.');
    expect(() => compileApplicationSatelliteHubResources({
      graph: nonPtGraph,
      protectedDomain: 'example.com',
    })).toThrow('SATELLITE_BROKER_EXPOSURE_INVALID');

    // Normalizes trimmed mixed-case brokerExposure.hostname directly in satellite-hub-plan.
    const mixedCaseApp = app('mixed-hub', { namespace: 'neutral-prod', spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) });
    mixedCaseApp.satellite('relay', {
      httpPort: 8090,
      brokerPort: 8443,
      exposure: { visibility: 'public', pathPrefix: '/v1/relay', brokerExposure: { hostname: '  Broker.Example.COM  ' } },
    });
    const mixedCaseGraph = applicationGraphFor(mixedCaseApp.composition);
    if (!mixedCaseGraph) throw new Error('Expected mixed-case graph.');
    const [mixedWorkload] = compileApplicationSatelliteHubResources({
      graph: mixedCaseGraph,
      namespace: 'neutral-prod',
      protectedDomain: 'example.com',
    });
    expect(mixedWorkload?.resources.find((r) => r.kind === 'TLSRoute')).toMatchObject({
      spec: { hostnames: ['broker.example.com'] },
    });

    // Rejects bare platform apex domain as brokerExposure.hostname.
    const apexApp = app('apex-hub', { namespace: 'neutral-prod', spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) });
    apexApp.satellite('bad', {
      httpPort: 8090,
      brokerPort: 8443,
      exposure: { visibility: 'public', pathPrefix: '/v1/relay', brokerExposure: { hostname: ' EXAMPLE.COM ' } },
    });
    const apexGraph = applicationGraphFor(apexApp.composition);
    if (!apexGraph) throw new Error('Expected apex graph.');
    expect(() => compileApplicationSatelliteHubResources({
      graph: apexGraph,
      protectedDomain: 'example.com',
    })).toThrow('SATELLITE_BROKER_EXPOSURE_INVALID');

    const noBrokerTlsApp = app('no-broker-tls', { namespace: 'neutral-prod', spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) });
    noBrokerTlsApp.satellite('bad', {
      httpPort: 8090,
      brokerTlsSecret: { secretName: 'relay-broker-tls' },
    });
    const noBrokerTlsGraph = applicationGraphFor(noBrokerTlsApp.composition);
    if (!noBrokerTlsGraph) throw new Error('Expected no-broker-tls graph.');
    expect(() => compileApplicationSatelliteHubResources({ graph: noBrokerTlsGraph })).toThrow('SATELLITE_BROKER_TLS_SECRET_INVALID');

    // Rejects brokerTlsSecret env var collisions with built-in, declared env, or extraEnv entries.
    const collisionApp = app('collision-hub', { namespace: 'neutral-prod', spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) });
    collisionApp.satellite('bad', {
      httpPort: 8090,
      brokerPort: 8443,
      brokerTlsSecret: { secretName: 'relay-broker-tls', keyEnv: 'PORT' },
    });
    const collisionGraph = applicationGraphFor(collisionApp.composition);
    if (!collisionGraph) throw new Error('Expected collision graph.');
    expect(() => compileApplicationSatelliteHubResources({ graph: collisionGraph })).toThrow('SATELLITE_BROKER_TLS_SECRET_INVALID');

    const extraCollisionApp = app('extra-collision-hub', { namespace: 'neutral-prod', spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) });
    extraCollisionApp.satellite('bad', {
      httpPort: 8090,
      brokerPort: 8443,
      brokerTlsSecret: { secretName: 'relay-broker-tls', keyEnv: 'MY_TLS_KEY' },
    });
    const extraCollisionGraph = applicationGraphFor(extraCollisionApp.composition);
    if (!extraCollisionGraph) throw new Error('Expected extra collision graph.');
    expect(() => compileApplicationSatelliteHubResources({
      graph: extraCollisionGraph,
      extraEnv: [{ name: 'MY_TLS_KEY', value: 'literal' }],
    })).toThrow('SATELLITE_BROKER_TLS_SECRET_INVALID');
  });

  it('supports workingSetMiB and resources overrides on satellite hubs while preserving 1Gi lakehouse default', () => {
    const containerResourcesOf = (workload: ReturnType<typeof compileApplicationSatelliteHubResources>[number] | undefined): unknown => {
      const deployment = workload?.resources.find((r) => r.kind === 'Deployment');
      // typecast: compiled Deployment spec follows apps/v1 PodTemplate container shape.
      const containers = (deployment?.spec as { template?: { spec?: { containers?: Array<{ resources?: unknown }> } } } | undefined)?.template?.spec?.containers;
      return containers?.[0]?.resources;
    };

    const defaultApp = app('lake-default', { namespace: 'neutral-prod', spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) });
    defaultApp.satellite('lake', { httpPort: 8090, lakehouse: { operations: ['write'] } });
    const defaultGraph = applicationGraphFor(defaultApp.composition);
    if (!defaultGraph) throw new Error('Expected default lakehouse graph.');
    const [defaultWorkload] = compileApplicationSatelliteHubResources({ graph: defaultGraph });
    expect(containerResourcesOf(defaultWorkload)).toEqual({
      requests: { cpu: '100m', memory: '256Mi' },
      limits: { cpu: '1000m', memory: '1Gi' },
    });

    const sizedApp = app('lake-sized', { namespace: 'neutral-prod', spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) });
    sizedApp.satellite('lake', { httpPort: 8090, lakehouse: { operations: ['write'] }, workingSetMiB: 2048 });
    const sizedGraph = applicationGraphFor(sizedApp.composition);
    if (!sizedGraph) throw new Error('Expected sized lakehouse graph.');
    expect(validateApplicationGraph(sizedGraph).filter((d) => d.severity === 'error')).toEqual([]);
    const [sizedWorkload] = compileApplicationSatelliteHubResources({ graph: sizedGraph });
    expect(containerResourcesOf(sizedWorkload)).toEqual({
      requests: { cpu: '100m', memory: '2048Mi' },
      limits: { cpu: '1000m', memory: '4096Mi' },
    });
    expect(sizedWorkload?.digest).not.toBe(defaultWorkload?.digest);

    const explicitApp = app('lake-explicit', { namespace: 'neutral-prod', spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) });
    explicitApp.satellite('lake', {
      httpPort: 8090,
      lakehouse: { operations: ['read', 'write'] },
      workingSetMiB: 512,
      resources: {
        requests: { cpu: '500m', memory: '1Gi' },
        limits: { cpu: '2000m', memory: '4Gi' },
      },
    });
    const explicitGraph = applicationGraphFor(explicitApp.composition);
    if (!explicitGraph) throw new Error('Expected explicit resources graph.');
    expect(validateApplicationGraph(explicitGraph).filter((d) => d.severity === 'error')).toEqual([]);
    const [explicitWorkload] = compileApplicationSatelliteHubResources({ graph: explicitGraph });
    expect(containerResourcesOf(explicitWorkload)).toEqual({
      requests: { cpu: '500m', memory: '1Gi' },
      limits: { cpu: '2000m', memory: '4Gi' },
    });

    // Fail-closed validation at authoring and compilation.
    const badApp = app('lake-bad', { namespace: 'neutral-prod', spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) });
    expect(() => badApp.satellite('lake', { httpPort: 8090, workingSetMiB: 8 })).toThrow(/workingSetMiB/u);
    expect(() => badApp.satellite('lake', {
      httpPort: 8090,
      resources: { requests: { cpu: '100m', memory: '0Mi' }, limits: { cpu: '500m', memory: '1Gi' } },
    })).toThrow(/positive Kubernetes resource quantity/u);

    expect(() => compileApplicationSatelliteHubResources({ graph: defaultGraph, workingSetMiB: 100_000 }))
      .toThrow('SATELLITE_HUB_RESOURCES_INVALID');
    expect(() => compileApplicationSatelliteHubResources({
      graph: defaultGraph,
      resources: { requests: { cpu: '0', memory: '256Mi' }, limits: { cpu: '1', memory: '1Gi' } },
    })).toThrow('SATELLITE_HUB_RESOURCES_INVALID');
  });

  it('requires explicit non-internal pathPrefix for visibility public satellites while leaving internal routing unchanged', () => {
    const buildApp = (exposure: { visibility: 'public' | 'internal'; pathPrefix?: string }) => {
      const instance = app('neutral-exposure-guard', {
        namespace: 'neutral-prod',
        spec: type({ name: 'string' }),
        status: type({ ready: 'boolean' }),
      });
      instance.satellite('edge', {
        httpPort: 8090,
        exposure,
      });
      const graph = applicationGraphFor(instance.composition);
      if (!graph) throw new Error('Expected authored application graph.');
      return graph;
    };

    for (const invalidPathPrefix of [
      undefined,
      '',
      '/',
      '/v1',
      '/v1/',
      '/v1/internal',
      '/V1/INTERNAL',
      '/v1/internal/health',
      '/v1/%69nternal',
      '/__archimancy',
      '/__archimancy/v1/readyz',
      '/v1/./hub',
      '/v1/../hub',
      '/v1//hub',
    ]) {
      const graph = buildApp(
        invalidPathPrefix === undefined
          ? { visibility: 'public' }
          : { visibility: 'public', pathPrefix: invalidPathPrefix },
      );
      expect(
        () => compileApplicationSatelliteHubResources({ graph, namespace: 'neutral-prod' }),
        `expected rejection for pathPrefix=${String(invalidPathPrefix)}`,
      ).toThrow('SATELLITE_HUB_EXPOSURE_INVALID');
    }

    const validPublicGraph = buildApp({ visibility: 'public', pathPrefix: '/v1/satellite' });
    const [publicWorkload] = compileApplicationSatelliteHubResources({
      graph: validPublicGraph,
      namespace: 'neutral-prod',
    });
    expect(publicWorkload?.resources.find((r) => r.kind === 'HTTPRoute')).toMatchObject({
      spec: {
        parentRefs: [{ name: 'public' }],
        rules: [{ matches: [{ path: { type: 'PathPrefix', value: '/v1/satellite' } }] }],
      },
    });

    // Internal exposure without pathPrefix continues defaulting to "/".
    const internalGraph = buildApp({ visibility: 'internal' });
    const [internalWorkload] = compileApplicationSatelliteHubResources({
      graph: internalGraph,
      namespace: 'neutral-prod',
    });
    expect(internalWorkload?.resources.find((r) => r.kind === 'HTTPRoute')).toMatchObject({
      spec: {
        parentRefs: [{ name: 'internal' }],
        rules: [{ matches: [{ path: { type: 'PathPrefix', value: '/' } }] }],
      },
    });
  });

  it('enforces allowedPublicHostnames and protectedDomain on public satellite hubs while leaving internal hubs untouched', () => {
    const buildApp = (exposure: {
      visibility: 'public' | 'internal';
      hostname?: string;
      pathPrefix?: string;
    }) => {
      const application = app('neutral-allowlist', {
        namespace: 'neutral-prod',
        spec: type({ name: 'string' }),
        status: type({ ready: 'boolean' }),
      });
      application.satellite('edge', {
        httpPort: 8090,
        exposure,
      });
      const graph = applicationGraphFor(application.composition);
      if (!graph) throw new Error('Expected authored application graph.');
      return graph;
    };

    // Authorized mixed-case hostname normalizes and succeeds.
    const authorizedGraph = buildApp({
      visibility: 'public',
      hostname: '  Satellites.Example.TEST  ',
      pathPrefix: '/v1/satellite',
    });
    const [authorized] = compileApplicationSatelliteHubResources({
      graph: authorizedGraph,
      namespace: 'neutral-prod',
      hostname: 'internal.staging.example.test',
      allowedPublicHostnames: ['satellites.example.test'],
      protectedDomain: 'example.test',
    });
    expect(authorized?.resources.find((r) => r.kind === 'HTTPRoute')).toMatchObject({
      spec: {
        parentRefs: [{ name: 'public' }],
        hostnames: ['satellites.example.test'],
      },
    });

    // Unauthorized explicit hostname fails closed.
    const unauthorizedGraph = buildApp({
      visibility: 'public',
      hostname: 'unlisted.example.test',
      pathPrefix: '/v1/satellite',
    });
    expect(() => compileApplicationSatelliteHubResources({
      graph: unauthorizedGraph,
      namespace: 'neutral-prod',
      hostname: 'internal.staging.example.test',
      allowedPublicHostnames: ['satellites.example.test'],
      protectedDomain: 'example.test',
    })).toThrow('SATELLITE_HUB_EXPOSURE_INVALID');

    // Empty allowlist or null (no public gateway) fails closed for public satellite hubs.
    expect(() => compileApplicationSatelliteHubResources({
      graph: authorizedGraph,
      namespace: 'neutral-prod',
      allowedPublicHostnames: [],
      protectedDomain: 'example.test',
    })).toThrow('SATELLITE_HUB_EXPOSURE_INVALID');
    expect(() => compileApplicationSatelliteHubResources({
      graph: authorizedGraph,
      namespace: 'neutral-prod',
      allowedPublicHostnames: null,
      protectedDomain: 'example.test',
    })).toThrow('SATELLITE_HUB_EXPOSURE_INVALID');

    // Omitting exposure.hostname falls back to input.hostname and fails closed when unlisted.
    const fallbackGraph = buildApp({
      visibility: 'public',
      pathPrefix: '/v1/satellite',
    });
    expect(() => compileApplicationSatelliteHubResources({
      graph: fallbackGraph,
      namespace: 'neutral-prod',
      hostname: 'internal.staging.example.test',
      allowedPublicHostnames: ['satellites.example.test'],
      protectedDomain: 'example.test',
    })).toThrow('SATELLITE_HUB_EXPOSURE_INVALID');

    // Platform apex domain is refused even if present in allowedPublicHostnames.
    const apexGraph = buildApp({
      visibility: 'public',
      hostname: 'example.test',
      pathPrefix: '/v1/satellite',
    });
    expect(() => compileApplicationSatelliteHubResources({
      graph: apexGraph,
      namespace: 'neutral-prod',
      allowedPublicHostnames: ['example.test'],
      protectedDomain: 'example.test',
    })).toThrow('SATELLITE_HUB_EXPOSURE_INVALID');

    // Internal satellite hub routing stays untouched even with an empty public allowlist.
    const internalGraph = buildApp({
      visibility: 'internal',
      pathPrefix: '/v1/internal-hub',
    });
    const [internal] = compileApplicationSatelliteHubResources({
      graph: internalGraph,
      namespace: 'neutral-prod',
      hostname: 'internal.staging.example.test',
      allowedPublicHostnames: [],
      protectedDomain: 'example.test',
    });
    expect(internal?.resources.find((r) => r.kind === 'HTTPRoute')).toMatchObject({
      spec: {
        parentRefs: [{ name: 'internal' }],
        hostnames: ['internal.staging.example.test'],
      },
    });
  });
});
