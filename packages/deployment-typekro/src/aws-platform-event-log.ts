// typecast-file-boundary: TypeKro's NATS factory types its chart values with
// upstream shapes; the plan's JSON spec is validated by the ArkType schema
// below before it reaches them.
import { type } from 'arktype';
import { kubernetesComposition } from 'typekro';
import { makeNatsBootstrap } from 'typekro/nats';
import type { ApplicationTypeKroPlatformComposition } from './aws-platform-compositions.js';

const toleration = type({ key: 'string', operator: "'Equal' | 'Exists'", 'value?': 'string', effect: "'NoSchedule' | 'PreferNoSchedule' | 'NoExecute'" });
const resources = type({ requests: 'Record<string, string>', 'limits?': 'Record<string, string>' });

const NatsEventLogSpec = type({
  namespace: 'string',
  /** The chart's Service name, which the published outputs name. */
  service: 'string',
  /** Whether this composition owns the namespace; `false` when the platform secret stores already create it. */
  ownsNamespace: 'boolean',
  chartVersion: 'string',
  controllerChartVersion: 'string',
  replicas: 'number.integer >= 1',
  storage: { size: 'string', storageClass: 'string' },
  tolerations: toleration.array(),
  nodeSelector: 'Record<string, string>',
  serverResources: resources,
  controllerResources: resources,
  /**
   * The operator-mode server configuration (public JWTs only), an
   * `output://` reference to the platform's issued accounts.
   */
  operatorConfig: 'string',
});

function parse<T>(schema: (value: unknown) => T | type.errors, value: unknown, id: string): T {
  const parsed = schema(value);
  if (parsed instanceof type.errors) throw new Error(`Platform composition ${id} spec is invalid: ${parsed.summary}`);
  return parsed;
}

/**
 * The platform's shared event log: TypeKro's NATS installation (the official
 * chart with JetStream on file storage, and its one cluster-wide NACK
 * controller) in operator mode, every pod on the stable nodes. With more than one server, the
 * servers spread one per zone and one per node, so losing a zone keeps a
 * JetStream quorum. Each server's volume is deleted with the cluster: the
 * disposable tier holds no event-log state that a recreate restores.
 */
export const natsEventLogComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(NatsEventLogSpec, input.spec, input.resourceId);
    const placement = { tolerations: spec.tolerations, nodeSelector: spec.nodeSelector };
    const spread = spec.replicas > 1
      ? {
          topologySpreadConstraints: {
            'topology.kubernetes.io/zone': { maxSkew: 1, whenUnsatisfiable: 'DoNotSchedule' },
            'kubernetes.io/hostname': { maxSkew: 1, whenUnsatisfiable: 'DoNotSchedule' },
          },
        }
      : {};
    const installation = makeNatsBootstrap({
      controller: {
        version: spec.controllerChartVersion,
        values: { ...placement, resources: spec.controllerResources },
      },
    });
    return kubernetesComposition({
      name: 'archimancy-platform-event-log',
      apiVersion: 'platform.archimancy.com/v1alpha1',
      kind: 'PlatformEventLog',
      spec: type({ name: 'string' }),
      status: type({ ready: 'boolean' }),
    }, () => {
      const nats = installation({
        name: spec.service,
        namespace: spec.namespace,
        namespaceOwnership: spec.ownsNamespace ? 'owned' : 'external',
        version: spec.chartVersion,
        nackVersion: spec.controllerChartVersion,
        replicas: spec.replicas,
        storageSize: spec.storage.size,
        storageClassName: spec.storage.storageClass,
        pvcRetentionPolicy: 'delete',
        // Operator (JWT) mode: the servers accept only users the issued accounts sign.
        operatorConfig: input.output(spec.operatorConfig),
        values: {
          // The NATS toolbox pod is for interactive debugging; the platform runs none.
          natsBox: { enabled: false },
          container: { merge: { resources: spec.serverResources } },
          podTemplate: { merge: { spec: placement }, ...spread },
        },
      });
      return { ready: nats.status.ready };
    })
      .factory('direct', { namespace: spec.namespace, plan: input.plan })
      .toAlchemyResources({ name: input.resourceId.replace(/[^a-z0-9-]+/gu, '-') });
  },
};
