import {
  ActorRuntime,
  EventLog,
  actor,
  app,
  applicationGraphFor,
} from '@archimancy/archimancy';
import { compileApplicationDeploymentGraph } from '@archimancy/deployment-compiler';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { type } from 'arktype';
import { describe, expect, it } from 'vitest';
import { createApplicationKubernetesInfrastructureSafetyCapabilityForTest } from '../../deployment-provider-kubernetes/src/cluster-infrastructure-discovery.js';
import {
  adaptApplicationDeploymentToTypeKro,
  assembleApplicationTypeKroComposition,
  bindApplicationTypeKroDirectNodes,
  bindTypeKroComposition,
  typeKroArtifactRequirements,
} from '../src/index.js';

const sourceGraphDigest = `sha256:${'a'.repeat(64)}`;
const connectionDigest = `sha256:${'b'.repeat(64)}`;
const artifactDigest = `sha256:${'c'.repeat(64)}`;
const hostImage = 'registry.internal.test/neutral/web:v1';

describe('TypeKro deployment adaptation with ActorRuntime.rivet', () => {
  it('adapts an actor application using ActorRuntime.rivet without missing celld-operator artifact outputs', async () => {
    const namespace = 'neutral-rivet-actors';
    const application = app('neutral-rivet-actors', {
      namespace,
      spec: type({ profile: "'staging'" }),
      status: type({ ready: 'boolean' }),
    });
    const rivetActors = ActorRuntime.rivet({
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'neutral-staging',
      pool: 'actors',
      token: {
        secret: { apiVersion: 'v1', kind: 'Secret', name: 'rivet-token', namespace },
        key: 'token',
      },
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
      const current = await turn.state();
      const count = current.count + input.delta;
      await turn.setState({ count });
      return { count };
    });
    application.config('runtime-settings', {
      namespace,
      value: 'staging',
    });

    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected neutral Rivet actor ApplicationGraph.');
    const actorNode = graph.nodes.find((node) => node.kind === 'actor');
    if (!actorNode) throw new Error('Expected actor node in neutral Rivet actor graph.');

    const compiled = compileApplicationDeploymentGraph({
      graph: { ...graph, metadata: { ...graph.metadata, namespace } },
      sourceGraphDigest,
      compilerVersion: '0.1.0',
      strategy: 'direct',
      target: 'kubernetes',
      identity: {
        application: 'neutral-rivet-actors',
        instance: 'neutral-rivet-actors',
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
          namespace,
          name: 'rivet-token',
          keys: ['token'],
        }],
      }],
      materializedComposition: {
        resources: [{
          id: 'applicationHostDeployment',
          template: {
            apiVersion: 'apps/v1',
            kind: 'Deployment',
            metadata: {
              name: 'neutral-rivet-actors-web',
              namespace,
              labels: {
                'app.kubernetes.io/name': 'neutral-rivet-actors-web',
                'app.kubernetes.io/component': 'application-host',
              },
            },
            spec: {
              selector: {
                matchLabels: {
                  'app.kubernetes.io/name': 'neutral-rivet-actors-web',
                  'app.kubernetes.io/component': 'application-host',
                },
              },
              template: {
                metadata: {
                  labels: {
                    'app.kubernetes.io/name': 'neutral-rivet-actors-web',
                    'app.kubernetes.io/component': 'application-host',
                  },
                },
                spec: {
                  serviceAccountName: 'default',
                  containers: [{
                    name: 'application',
                    image: hostImage,
                    env: [
                      { name: 'ARCHIMANCY_RIVET_ENDPOINT', value: 'http://rivet.platform-rivet.svc.cluster.local:6420' },
                      { name: 'ARCHIMANCY_RIVET_NAMESPACE', value: 'neutral-staging' },
                      { name: 'ARCHIMANCY_RIVET_POOL', value: 'actors' },
                      { name: 'ARCHIMANCY_RIVET_TOKEN', valueFrom: { secretKeyRef: { name: 'rivet-token', key: 'token' } } },
                    ],
                  }],
                },
              },
            },
          },
        }],
        status: {},
      },
    });

    expect(
      compiled.graph.nodes.some((node) => node.id === 'artifact.operator.archimancy-celld-operator'),
    ).toBe(false);

    const assembled = assembleApplicationTypeKroComposition(
      compiled.graph,
      application.composition,
    );
    const adapted = await adaptApplicationDeploymentToTypeKro({
      graph: compiled.graph,
      direct: bindApplicationTypeKroDirectNodes(compiled.graph),
      root: bindTypeKroComposition(
        assembled,
        { profile: 'staging' },
        {
          factory: { namespace, waitForReady: false },
          instanceNameOverride: 'neutral-rivet-actors',
          artifacts: typeKroArtifactRequirements(compiled.graph, 'kubernetes.application'),
        },
      ),
      infrastructureSafety: createApplicationKubernetesInfrastructureSafetyCapabilityForTest({
        client: {
          async read(): Promise<Readonly<Record<string, unknown>>> {
            throw { statusCode: 404 };
          },
          async list() {
            return [];
          },
        },
        clusterIdentity: 'kubernetes-cluster/neutral-rivet-fixture',
        providerBindingIdentity: 'provider-binding/neutral-rivet-test',
        providerBindingDigest: digestApplicationDeploymentValue({ fixture: 'neutral-rivet-binding' }),
        connectionDigest: compiled.graph.metadata.identity.connection.digest,
      }),
    });

    expect(adapted.root.strategy).toBe('direct');
    expect(adapted.evidenceDigest).toMatch(/^sha256:[a-f0-9]{64}$/u);
  });
});
