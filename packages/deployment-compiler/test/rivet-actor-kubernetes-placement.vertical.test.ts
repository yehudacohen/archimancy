import {
  ActorRuntime,
  actor,
  app,
  applicationGraphFor,
  EventLog,
} from '@archimancy/archimancy';
import {
  type DeploymentJsonObject,
  validateApplicationDeploymentGraph,
} from '@archimancy/deployment-contract';
import { type } from 'arktype';
import { describe, expect, it } from 'vitest';
import {
  applicationProviderGuaranteesForGraph,
  compileApplicationDeploymentGraph,
} from '../src/index.js';

const sourceGraphDigest = `sha256:${'a'.repeat(64)}`;
const connectionDigest = `sha256:${'b'.repeat(64)}`;
const artifactDigest = `sha256:${'c'.repeat(64)}`;
const hostImage = 'registry.internal.test/neutral/web:v1';

function buildNeutralRivetActorGraph(options: { readonly namespace?: string } = {}) {
  const namespace = options.namespace ?? 'neutral-system';
  const application = app('neutral-rivet-actors', {
    namespace,
    spec: type({ profile: "'staging'" }),
    status: type({ ready: 'boolean' }),
  });
  const rivetToken = {
    secret: { apiVersion: 'v1' as const, kind: 'Secret' as const, name: 'rivet-token', namespace },
    key: 'token',
  };
  const rivetActors = ActorRuntime.rivet({
    endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
    namespace: 'neutral-staging',
    pool: 'actors',
    token: rivetToken,
  });
  application.provide(ActorRuntime, rivetActors);
  application.provide(EventLog, EventLog.rivet({
    actorRuntime: rivetActors,
    stream: 'NEUTRAL_EVENTS',
    pool: 'events',
  }));
  const coordinator = application.actor('session-coordinator', {
    key: type('string > 0'),
    state: type({ count: 'number.integer' }),
    protocol: {
      bump: actor.command({
        input: type({ delta: 'number.integer' }),
        output: type({ count: 'number.integer' }),
      }),
    },
  });
  coordinator.on.initialize(() => ({ count: 0 }));
  coordinator.on.bump(async (turn, input) => {
    const previous = await turn.state();
    const count = previous.count + input.delta;
    await turn.setState({ count });
    return { count };
  });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected neutral Rivet actor ApplicationGraph.');
  return {
    ...graph,
    metadata: {
      ...graph.metadata,
      namespace,
    },
  };
}

function deploymentResource(options: {
  readonly name: string;
  readonly namespace: string;
  readonly component: 'application-host' | 'typed-http';
  readonly image: string;
  readonly secretRef?: { readonly name: string; readonly key: string };
}): DeploymentJsonObject {
  const selector = {
    'app.kubernetes.io/name': options.name,
    'app.kubernetes.io/component': options.component,
  };
  return {
    id: `${options.component}Deployment`,
    template: {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: options.name,
        namespace: options.namespace,
        labels: selector,
      },
      spec: {
        selector: { matchLabels: selector },
        template: {
          metadata: { labels: selector },
          spec: {
            serviceAccountName: 'default',
            containers: [{
              name: options.component === 'application-host' ? 'application' : 'http',
              image: options.image,
              env: [
                { name: 'ARCHIMANCY_RIVET_ENDPOINT', value: 'http://rivet.platform-rivet.svc.cluster.local:6420' },
                { name: 'ARCHIMANCY_RIVET_NAMESPACE', value: 'neutral-staging' },
                { name: 'ARCHIMANCY_RIVET_POOL', value: 'actors' },
                ...(options.secretRef
                  ? [{
                      name: 'ARCHIMANCY_RIVET_TOKEN',
                      valueFrom: { secretKeyRef: { name: options.secretRef.name, key: options.secretRef.key } },
                    }]
                  : []),
              ],
            }],
          },
        },
      },
    },
  };
}

describe('Kubernetes ActorRuntime/rivet-actors guarantees and physical workload placement', () => {
  it('qualifies ActorRuntime/rivet-actors guarantees on kubernetes and local without claiming realtime WebSockets', () => {
    const graph = buildNeutralRivetActorGraph();
    for (const target of ['kubernetes', 'local'] as const) {
      const manifests = applicationProviderGuaranteesForGraph({ graph, target });
      const actorManifest = manifests.find((manifest) => manifest.capability.interface === 'ActorRuntime');
      expect(actorManifest?.capability.implementation).toBe('rivet-actors');
      expect(actorManifest?.guarantees).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'runtime-access', disposition: 'bounded' }),
        expect.objectContaining({ id: 'actor-durableState', disposition: 'bounded' }),
        expect.objectContaining({ id: 'actor-serializedTurns', disposition: 'bounded' }),
        expect.objectContaining({ id: 'actor-transactionalOutbox', disposition: 'bounded' }),
        expect.objectContaining({ id: 'actor-durableAlarms', disposition: 'bounded' }),
        expect.objectContaining({ id: 'actor-realtimeConnections', disposition: 'unsupported' }),
      ]));
      const eventLogManifest = manifests.find((manifest) => manifest.capability.interface === 'EventLog');
      expect(eventLogManifest?.capability.implementation).toBe('rivet-event-log');
      expect(eventLogManifest?.guarantees).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'runtime-access', disposition: 'bounded' }),
      ]));
    }
  });

  it('assigns Rivet actor execution boundaries to the ApplicationHost Deployment and lowers exact Rivet egress', () => {
    const graph = buildNeutralRivetActorGraph();
    const actorNode = graph.nodes.find((node) => node.kind === 'actor');
    if (!actorNode) throw new Error('Expected actor node in neutral graph.');

    // Even when the ApplicationHost artifact does not pre-list actor node IDs
    // (for instance when ActorRuntime.rivet is selected by a deployment profile),
    // Kubernetes workload placement binds Rivet actors to application-host.
    const hostResource = deploymentResource({
      name: 'neutral-rivet-actors-web',
      namespace: 'neutral-system',
      component: 'application-host',
      image: hostImage,
      secretRef: { name: 'rivet-token', key: 'token' },
    });
    const compiled = compileApplicationDeploymentGraph({
      graph,
      sourceGraphDigest,
      compilerVersion: '0.1.0',
      strategy: 'direct',
      target: 'kubernetes',
      identity: {
        application: 'neutral-rivet-actors',
        instance: 'neutral-system',
        controlPlaneNamespace: 'archimancy-system',
        profile: 'staging',
        connection: {
          provider: 'kubernetes',
          cluster: 'neutral-eks',
          digest: connectionDigest,
        },
      },
      installationSpec: { profile: 'staging' },
      artifacts: [{
        id: 'artifact.application-host',
        name: 'application-host',
        artifactType: 'containerImage',
        sourceDigest: artifactDigest,
        sourceDescriptor: { name: 'application-host', logicalReference: hostImage },
        logicalReference: hostImage,
        semanticNodeId: 'provider.ApplicationHost',
        executionNodeIds: [actorNode.id],
        credentialProjections: [{
          target: 'kubernetes',
          namespace: 'neutral-system',
          name: 'rivet-token',
          keys: ['token'],
        }],
      }],
      materializedComposition: {
        resources: [hostResource],
        status: {},
      },
      runtimeAccessKubernetesNetworkPolicyProvider: 'cilium',
    });

    expect(
      compiled.graph.runtimeAccess.diagnostics.filter((diagnostic) =>
        diagnostic.code === 'RUNTIME_ACCESS_PROVIDER_GUARANTEE_UNSUPPORTED'),
    ).toEqual([]);
    expect(validateApplicationDeploymentGraph(compiled.graph)).toEqual({
      valid: true,
      diagnostics: [],
    });

    const hostWorkload = compiled.graph.runtimeAccess.workloads.find(
      (workload) => workload.workloadIdentity === 'apps/v1:Deployment:neutral-system:neutral-rivet-actors-web',
    );
    expect(hostWorkload).toBeDefined();
    expect(hostWorkload?.executionIdentities.some((id) => id.includes('actor'))).toBe(true);
    expect(hostWorkload?.kubernetes?.externalEgress).toEqual(expect.arrayContaining([
      expect.objectContaining({
        protocol: 'TCP',
        port: 6420,
        destination: { kind: 'dnsName', hostname: 'rivet.platform-rivet.svc.cluster.local' },
        fidelity: 'port-only',
      }),
    ]));
    expect(hostWorkload?.kubernetes?.networkEnforcement).toEqual({
      kind: 'cilium-network-policy',
      apiVersion: 'cilium.io/v2',
      fidelity: 'exact',
    });
  });

  it('places Rivet actor executions onto the ApplicationHost or sole typed-http Deployment even without pre-listed artifact executionNodeIds', () => {
    const graph = buildNeutralRivetActorGraph();
    for (const component of ['application-host', 'typed-http'] as const) {
      const workloadName = component === 'application-host'
        ? 'neutral-rivet-actors-web'
        : 'neutral-rivet-actors-api';
      const compiled = compileApplicationDeploymentGraph({
        graph,
        sourceGraphDigest,
        compilerVersion: '0.1.0',
        strategy: 'direct',
        target: 'kubernetes',
        identity: {
          application: 'neutral-rivet-actors',
          instance: 'neutral-system',
          controlPlaneNamespace: 'archimancy-system',
          profile: 'staging',
          connection: {
            provider: 'kubernetes',
            cluster: 'neutral-eks',
            digest: connectionDigest,
          },
        },
        installationSpec: { profile: 'staging' },
        artifacts: [{
          id: `artifact.${component}`,
          name: component,
          artifactType: 'containerImage',
          sourceDigest: artifactDigest,
          sourceDescriptor: { name: component, logicalReference: hostImage },
          logicalReference: hostImage,
          executionNodeIds: [],
        }],
        materializedComposition: {
          resources: [deploymentResource({
            name: workloadName,
            namespace: 'neutral-system',
            component,
            image: hostImage,
          })],
          status: {},
        },
      });

      expect(validateApplicationDeploymentGraph(compiled.graph)).toEqual({
      valid: true,
      diagnostics: [],
    });
      const placed = compiled.graph.runtimeAccess.workloads.find(
        (workload) => workload.workloadIdentity === `apps/v1:Deployment:neutral-system:${workloadName}`,
      );
      expect(placed?.executionIdentities.some((id) => id.includes('actor'))).toBe(true);
    }
  });
});
