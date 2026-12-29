// typecast-file-boundary: TypeKro's generic Helm factory types values as a
// chart value tree and its custom resource takes the binding as-is; the plan's
// JSON spec is validated by the ArkType schema below before it reaches them.
import { type } from 'arktype';
import { helmRelease, helmRepository, helmReleaseConditionSummary } from 'typekro/helm';
import { customResource, namespace } from 'typekro/kubernetes';
import type { ApplicationTypeKroPlatformComposition } from './aws-platform-compositions.js';
import { renderPlatformComposition } from './aws-platform-render.js';

const fluxNamespace = 'flux-system';
const chartRepository = 'https://aws.github.io/eks-charts';
const toleration = type({ key: 'string', operator: "'Equal' | 'Exists'", 'value?': 'string', effect: "'NoSchedule' | 'PreferNoSchedule' | 'NoExecute'" });

const AwsLoadBalancerControllerSpec = type({
  namespace: 'string',
  serviceAccount: 'string',
  chartVersion: 'string',
  region: 'string',
  tolerations: toleration.array(),
  nodeSelector: 'Record<string, string>',
  clusterName: 'string',
  vpcId: 'string',
  /** Enables creation of the `alb` IngressClass resource when ALB Ingress reconciliation is opted in. */
  'albIngress?': 'boolean',
  /** The primary TargetGroupBinding the controller runs: pods behind a Service into a target group Alchemy owns. */
  binding: {
    name: 'string',
    namespace: 'string',
    serviceName: 'string',
    servicePort: 'number.integer > 0',
    targetGroupArn: 'string',
  },
  /** Optional additional TargetGroupBindings when a platform manages multiple gateway NLB listeners/target groups. */
  'additionalBindings?': type({
    name: 'string',
    namespace: 'string',
    serviceName: 'string',
    servicePort: 'number.integer > 0',
    targetGroupArn: 'string',
  }).array(),
});

const TargetGroupBindingSpec = type({ '[string]': 'unknown' });

/**
 * The official AWS Load Balancer Controller chart, with a single
 * TargetGroupBinding for a target group the platform's Alchemy graph created.
 * The controller creates no load balancer by default: its Pod Identity role may
 * only register and deregister targets in that group and describe, and the
 * Service mutator webhook is off, so it re-registers the pods as they churn.
 * When `albIngress` is `true`, the chart also creates the `alb` IngressClass
 * resource. Placed on the stable nodes (the chart's images are multi-arch).
 */
export const awsLoadBalancerControllerComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const parsed = AwsLoadBalancerControllerSpec(input.spec);
    if (parsed instanceof type.errors) throw new Error(`Platform composition ${input.resourceId} spec is invalid: ${parsed.summary}`);
    const spec = parsed;
    return renderPlatformComposition(input, 'archimancy-platform-aws-load-balancer-controller', 'PlatformAwsLoadBalancerController', spec.namespace, () => {
      const controllerNamespace = namespace({ id: 'awsLoadBalancerControllerNamespace', metadata: { name: spec.namespace } });
      const repository = helmRepository({ id: 'awsLoadBalancerControllerHelmRepository', name: 'eks-charts', namespace: fluxNamespace, url: chartRepository });
      const release = helmRelease({
        id: 'awsLoadBalancerControllerHelmRelease',
        name: 'aws-load-balancer-controller',
        namespace: spec.namespace,
        chart: { repository: chartRepository, name: 'aws-load-balancer-controller', version: spec.chartVersion },
        sourceRef: { name: 'eks-charts', namespace: fluxNamespace },
        values: {
          clusterName: input.output(spec.clusterName),
          region: spec.region,
          vpcId: input.output(spec.vpcId),
          serviceAccount: { create: true, name: spec.serviceAccount },
          tolerations: spec.tolerations,
          nodeSelector: spec.nodeSelector,
          // Only TargetGroupBindings unless albIngress explicitly enables IngressClass creation.
          enableServiceMutatorWebhook: false,
          createIngressClassResource: spec.albIngress === true,
          enableShield: false,
          enableWaf: false,
          enableWafv2: false,
          resources: { requests: { cpu: '10m', memory: '64Mi' }, limits: { memory: '256Mi' } },
        } as never,
      });
      release.dependsOn(controllerNamespace);
      release.dependsOn(repository);
      // The bindings need the chart's CRD, so they wait for the release.
      customResource({ apiVersion: 'elbv2.k8s.aws/v1beta1', kind: 'TargetGroupBinding', spec: TargetGroupBindingSpec }, {
        id: 'targetGroupBinding',
        metadata: { name: spec.binding.name, namespace: spec.binding.namespace },
        spec: {
          serviceRef: { name: spec.binding.serviceName, port: spec.binding.servicePort },
          targetGroupARN: input.output(spec.binding.targetGroupArn),
          targetType: 'ip',
        },
      }).dependsOn(release);
      for (const [index, extra] of (spec.additionalBindings ?? []).entries()) {
        customResource({ apiVersion: 'elbv2.k8s.aws/v1beta1', kind: 'TargetGroupBinding', spec: TargetGroupBindingSpec }, {
          id: `targetGroupBinding${index}`,
          metadata: { name: extra.name, namespace: extra.namespace },
          spec: {
            serviceRef: { name: extra.serviceName, port: extra.servicePort },
            targetGroupARN: input.output(extra.targetGroupArn),
            targetType: 'ip',
          },
        }).dependsOn(release);
      }
      return helmReleaseConditionSummary(release as never);
    });
  },
};
