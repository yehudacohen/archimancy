// typecast-file-boundary: the offline test reads Alchemy's compiled stack records and TypeKro's encoded execution records.
import type { ApplicationAwsDeploymentPlan } from '@archimancy/deployment-contract';
import { applicationTypeKroPlatformCompositions } from '@archimancy/deployment-typekro';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { compileApplicationAwsPlatformPlan } from '../../deployment-compiler/src/aws-platform-plan.js';
import { neutralInClusterPlatformSpec } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import { compileStack, type DeclaredResource, removeStackRoots, rendered } from './fixtures/offline-typekro-stack.js';

vi.mock('alchemy/AlchemyContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists this factory before ordinary imports; load Layer here to avoid an uninitialized namespace.
  const layer = await import('effect/Layer');
  return { ...actual, AlchemyContextLive: layer.succeed(actual.AlchemyContext, { dotAlchemy: 'inert-platform-plan', dev: false, adopt: false }) };
});
vi.mock('alchemy/Util/ConfigProvider', () => ({
  loadConfigProvider: () => { throw new Error('Ambient configuration must not be loaded'); },
}));

afterEach(removeStackRoots);

let plan: ApplicationAwsDeploymentPlan;
let declared: readonly DeclaredResource[];
const byId = (id: string) => {
  const found = declared.find(({ LogicalId }) => LogicalId === id);
  if (!found) throw new Error(`stack declares no ${id}`);
  return found;
};

beforeAll(async () => {
  const base = neutralInClusterPlatformSpec();
  if (!base.inCluster) throw new Error('fixture in-cluster block missing');
  plan = compileApplicationAwsPlatformPlan({
    ...base,
    inCluster: {
      ...base.inCluster,
      envoyGateway: {
        version: 'v1.10.0',
        internalClusterService: { name: 'envoy-example-internal', targetPort: 10443 },
        loadBalancers: [{ gateway: 'internal', scheme: 'internal', type: 'network' }],
        loadBalancerController: { chartVersion: '3.7.0' },
      },
    },
  });
  declared = await compileStack(plan, applicationTypeKroPlatformCompositions);
}, 60_000);

describe('a gateway load balancer in the Alchemy graph', () => {
  test('Alchemy owns an internal network load balancer with its security group, a TCP listener and an ip target group', () => {
    expect(byId('gateway.internal.lb').Type).toBe('AWS.ELBv2.LoadBalancer');
    expect(byId('gateway.internal.lb').Props).toMatchObject({ type: 'network', scheme: 'internal' });
    expect(byId('gateway.internal.lb.target-group').Type).toBe('AWS.ELBv2.TargetGroup');
    expect(byId('gateway.internal.lb.target-group').Props).toMatchObject({ protocol: 'TCP', port: 10443, targetType: 'ip' });
    expect(byId('gateway.internal.lb.listener').Type).toBe('AWS.ELBv2.Listener');
    expect(byId('gateway.internal.lb.listener').Props).toMatchObject({ protocol: 'TCP', port: 443 });
    expect(byId('gateway.internal.lb.security-group').Props).toMatchObject({
      ingress: [{ ipProtocol: 'tcp', fromPort: 443, toPort: 443, cidrIpv4: plan.resources.find(({ id }) => id === 'foundation.network')?.configuration.cidrBlock }],
      egress: [{ ipProtocol: 'tcp', fromPort: 10443, toPort: 10443 }],
    });
    expect(byId('gateway.internal.lb.cluster-ingress').Props).toMatchObject({ type: 'ingress', ipProtocol: 'tcp', fromPort: 10443, toPort: 10443 });
  });

  test('the controller composition renders the chart and one TargetGroupBinding on the Envoy Service, and nothing else', () => {
    const resources = declared.filter(({ LogicalId }) => LogicalId.startsWith('incluster.gateway.internal.lb-controller.'));
    expect(resources.map((resource) => rendered(resource).kind).sort()).toEqual(['HelmRelease', 'HelmRepository', 'Namespace', 'TargetGroupBinding']);
    const release = rendered(resources.find((resource) => rendered(resource).kind === 'HelmRelease') as DeclaredResource);
    expect(release.spec.chart.spec).toMatchObject({ chart: 'aws-load-balancer-controller', version: '3.7.0', sourceRef: { name: 'eks-charts', namespace: 'flux-system' } });
    expect(release.spec.values).toMatchObject({
      serviceAccount: { create: true, name: 'aws-load-balancer-controller' }, enableServiceMutatorWebhook: false,
      nodeSelector: { 'kubernetes.io/os': 'linux', 'archimancy.com/capacity-class': 'stable' },
    });
    expect(rendered(resources.find((resource) => rendered(resource).kind === 'HelmRepository') as DeclaredResource).spec).toMatchObject({ url: 'https://aws.github.io/eks-charts' });
    const binding = rendered(resources.find((resource) => rendered(resource).kind === 'TargetGroupBinding') as DeclaredResource);
    expect(binding.metadata).toMatchObject({ namespace: 'platform-gateway' });
    expect(binding.spec).toMatchObject({ serviceRef: { name: 'envoy-example-internal', port: 443 }, targetType: 'ip' });
  });

  test('lowers cross-zone NLB attributes and inline additional ingress security group IDs into Alchemy', async () => {
    const base = neutralInClusterPlatformSpec();
    if (!base.inCluster) throw new Error('fixture in-cluster block missing');
    const customRoleArn = 'arn:aws:iam::123456789012:role/example-workload-agent';
    const customPlan = compileApplicationAwsPlatformPlan({
      ...base,
      cluster: {
        ...base.cluster,
        podIdentityAssociations: [{
          namespace: 'guestbook-staging',
          serviceAccount: 'worker-runtime',
          roleArn: customRoleArn,
          adoptExisting: true,
        }],
      },
      inCluster: {
        ...base.inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          internalClusterService: { name: 'envoy-example-internal', targetPort: 10443 },
          loadBalancers: [{
            gateway: 'internal',
            scheme: 'internal',
            type: 'network',
            crossZoneLoadBalancing: true,
            additionalIngressSecurityGroupIds: ['sg-0123456789abcdef0'],
          }],
          loadBalancerController: { chartVersion: '3.7.0' },
        },
      },
    });
    const customDeclared = await compileStack(customPlan, applicationTypeKroPlatformCompositions);
    const customById = (id: string) => {
      const found = customDeclared.find(({ LogicalId }) => LogicalId === id);
      if (!found) throw new Error(`stack declares no ${id}`);
      return found;
    };
    expect(customById('gateway.internal.lb').Props).toMatchObject({
      type: 'network',
      scheme: 'internal',
      attributes: { 'load_balancing.cross_zone.enabled': 'true' },
    });
    expect(customById('gateway.internal.lb.security-group').Props).toMatchObject({
      ingress: [
        { ipProtocol: 'tcp', fromPort: 443, toPort: 443, cidrIpv4: base.network.cidrBlock },
        {
          ipProtocol: 'tcp',
          fromPort: 443,
          toPort: 443,
          referencedGroupId: 'sg-0123456789abcdef0',
          description: 'Additional gateway listener ingress',
        },
      ],
    });
    const customPodIdentity = customDeclared.find(({ LogicalId }) => LogicalId.startsWith('cluster.pod-identity.'));
    expect(customPodIdentity).toBeDefined();
    expect(customPodIdentity?.Type).toBe('AWS.EKS.PodIdentityAssociation');
    expect(customPodIdentity?.Props).toMatchObject({
      namespace: 'guestbook-staging',
      serviceAccount: 'worker-runtime',
      roleArn: customRoleArn,
    });
  }, 60_000);
});
