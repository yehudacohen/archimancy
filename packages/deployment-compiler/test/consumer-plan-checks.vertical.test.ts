import { applicationKubernetesApiClientLabel, applicationKubernetesApiClientLabelValue, type ApplicationAwsPlatformOutputs } from '@archimancy/deployment-contract';
import { describe, expect, it } from 'vitest';
import { type ApplicationConsumerPlanObject, checkApplicationConsumerPlan, parseApplicationKubernetesQuantity } from '../src/consumer-plan-checks.js';
import { neutralPlatformOutputs } from './fixtures/aws-platform-spec.js';

const namespace = 'neutral-staging';
const facts = (cluster: Partial<ApplicationAwsPlatformOutputs['cluster']> | 'without-service-range' = {}): ApplicationAwsPlatformOutputs => {
  const base = neutralPlatformOutputs();
  const published = { ...base.cluster, serviceCidr: '172.20.0.0/16', controlPlaneCidrs: ['10.16.128.0/20', '10.16.144.0/20'] };
  if (cluster === 'without-service-range') { const { serviceCidr: _unpublished, ...rest } = published; return { ...base, cluster: rest }; }
  return { ...base, cluster: { ...published, ...cluster } };
};
const quota = (hard: Record<string, unknown>): ApplicationConsumerPlanObject => ({ kind: 'ResourceQuota', metadata: { name: 'tenant', namespace }, spec: { hard } });
const limits: ApplicationConsumerPlanObject = { kind: 'LimitRange', metadata: { name: 'tenant', namespace },
  spec: { limits: [{ type: 'Container', defaultRequest: { cpu: '50m', memory: '64Mi' }, default: { cpu: '500m', memory: '512Mi' } }] } };
const deployment = (name: string, options: { replicas?: number; memory?: string; strategy?: unknown; labels?: Record<string, string>;
  serviceAccountName?: string; pod?: Record<string, unknown> } = {}): ApplicationConsumerPlanObject => ({
  kind: 'Deployment', metadata: { name, namespace },
  spec: { replicas: options.replicas ?? 1, ...(options.strategy ? { strategy: options.strategy } : {}),
    template: { metadata: { labels: { app: name, ...options.labels } }, spec: {
      ...(options.serviceAccountName ? { serviceAccountName: options.serviceAccountName } : {}),
      containers: [{ name: 'main', resources: options.memory ? { requests: { cpu: '100m', memory: options.memory } } : {} }],
      ...options.pod } } },
});
const findings = (objects: readonly ApplicationConsumerPlanObject[], cluster?: Partial<ApplicationAwsPlatformOutputs['cluster']> | 'without-service-range') =>
  checkApplicationConsumerPlan({ namespace, objects, facts: facts(cluster) });

describe('consumer plan quota', () => {
  it('reads Kubernetes quantities', () => {
    expect(parseApplicationKubernetesQuantity('250m')).toBe(0.25);
    expect(parseApplicationKubernetesQuantity('1Gi')).toBe(2 ** 30);
    expect(parseApplicationKubernetesQuantity('2')).toBe(2);
    expect(parseApplicationKubernetesQuantity('nonsense')).toBeUndefined();
  });

  it('refuses a namespace quota smaller than the rollout peak, counting surge, Jobs and LimitRange defaults (the 8Gi tenant)', () => {
    // A tenant quota of 8Gi, a rollout that surges a 25% default and a setup Job: 3 x 2Gi + 1 surge x 2Gi + 1Gi + 64Mi.
    const objects = [quota({ 'requests.memory': '8Gi', 'requests.cpu': '4', pods: 96 }), limits,
      deployment('api', { replicas: 3, memory: '2Gi' }),
      { kind: 'Job', metadata: { name: 'database-roles', namespace }, spec: { template: { spec: { containers: [{ name: 'psql', resources: { requests: { memory: '1Gi', cpu: '100m' } } }] } } } },
      deployment('defaulted')];
    const [finding, ...rest] = findings(objects);
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({ check: 'quota', code: 'CONSUMER_PLAN_QUOTA_EXCEEDED', object: 'ResourceQuota/tenant' });
    expect(finding?.message).toContain('allows requests.memory 8192Mi; the rollout peak needs 9344Mi');
    expect(finding?.message).toContain('Deployment/api 8192Mi');
    // Recreate (no surge) and a larger quota both fit.
    expect(findings([quota({ 'requests.memory': '16Gi' }), limits, deployment('api', { replicas: 3, memory: '2Gi' })])).toEqual([]);
    expect(findings([quota({ 'requests.memory': '6Gi' }), deployment('api', { replicas: 3, memory: '2Gi', strategy: { type: 'Recreate' } })])).toEqual([]);
  });

  it('counts a pod as the larger of its containers and its largest init container, and an explicit zero surge', () => {
    const pod = { initContainers: [{ name: 'migrate', resources: { requests: { memory: '3Gi', cpu: '100m' } } }] };
    const objects = [quota({ 'requests.memory': '2Gi' }), deployment('api', { memory: '1Gi', pod, strategy: { rollingUpdate: { maxSurge: 0 } } })];
    expect(findings(objects)[0]?.message).toContain('needs 3072Mi');
  });

  it('refuses a container a tracked resource cannot be defaulted for, and counts pods at the peak', () => {
    expect(findings([quota({ 'requests.memory': '8Gi' }), deployment('bare')])).toEqual([
      expect.objectContaining({ code: 'CONSUMER_PLAN_QUOTA_VALUE_MISSING', object: 'Deployment/bare' })]);
    expect(findings([quota({ pods: 3 }), limits, deployment('api', { replicas: 3 })])).toEqual([
      expect.objectContaining({ code: 'CONSUMER_PLAN_QUOTA_PODS_EXCEEDED' })]);
  });
});

describe('consumer plan Kubernetes API reachability', () => {
  const client = deployment('gateway', { labels: { [applicationKubernetesApiClientLabel]: applicationKubernetesApiClientLabelValue }, memory: '64Mi' });
  const policy = (name: string, egress: unknown, podSelector: unknown = {}): ApplicationConsumerPlanObject =>
    ({ kind: 'NetworkPolicy', metadata: { name, namespace }, spec: { podSelector, policyTypes: ['Egress'], egress } });
  const deny = policy('default-deny', []);
  const apiPolicy = (cidrs: readonly string[]) => policy('allow-kubernetes-api', [{ to: cidrs.map(cidr => ({ ipBlock: { cidr } })), ports: [{ protocol: 'TCP', port: 443 }] }],
    { matchLabels: { [applicationKubernetesApiClientLabel]: applicationKubernetesApiClientLabelValue } });

  it('refuses egress that reaches only the control-plane ranges (VPC CNI evaluates policy before the Service DNAT)', () => {
    expect(findings([deny, apiPolicy(['10.16.128.0/20', '10.16.144.0/20']), client])).toEqual([
      expect.objectContaining({ check: 'kubernetes-api-reachability', code: 'CONSUMER_PLAN_KUBERNETES_API_EGRESS_BLOCKED', object: 'Deployment/gateway',
        message: expect.stringContaining('the kubernetes Service in 172.20.0.0/16') })]);
    expect(findings([deny, apiPolicy(['10.16.128.0/20', '10.16.144.0/20', '172.20.0.0/16']), client])).toEqual([]);
    expect(findings([deny, apiPolicy(['172.20.0.1/32', '10.16.128.0/19']), client])).toEqual([]);
  });

  it('refuses as not provable when the platform publishes no Service range (before serviceCidr was an output)', () => {
    expect(findings([deny, apiPolicy(['10.16.128.0/20', '10.16.144.0/20']), client], 'without-service-range')).toEqual([
      expect.objectContaining({ code: 'CONSUMER_PLAN_KUBERNETES_API_NOT_PROVABLE', message: expect.stringContaining('lack cluster.serviceCidr') })]);
  });

  it('treats a token-mounting pod bound to a granting role as a client, and an empty role as no grant', () => {
    const account = { kind: 'ServiceAccount', metadata: { name: 'reader', namespace } };
    const reader = deployment('reader', { serviceAccountName: 'reader', memory: '64Mi' });
    // typecast: Role rules and RoleBinding subjects sit beside spec in Kubernetes; the check reads them untyped.
    const bind = (rules: unknown[]): ApplicationConsumerPlanObject[] => [
      { kind: 'Role', metadata: { name: 'reader', namespace }, rules } as ApplicationConsumerPlanObject, // typecast: as above.
      { kind: 'RoleBinding', metadata: { name: 'reader', namespace }, roleRef: { kind: 'Role', name: 'reader' },
        subjects: [{ kind: 'ServiceAccount', name: 'reader', namespace }] } as ApplicationConsumerPlanObject]; // typecast: as above.
    expect(findings([deny, account, reader, ...bind([{ apiGroups: [''], resources: ['configmaps'], verbs: ['get'] }])])).toEqual([
      expect.objectContaining({ code: 'CONSUMER_PLAN_KUBERNETES_API_EGRESS_BLOCKED', object: 'Deployment/reader' })]);
    expect(findings([deny, account, reader, ...bind([])])).toEqual([]);
    expect(findings([deny, account, deployment('reader', { serviceAccountName: 'reader', memory: '64Mi', pod: { automountServiceAccountToken: false } }),
      ...bind([{ verbs: ['get'] }])])).toEqual([]);
  });

  it('honours except blocks, ports and unselected pods', () => {
    expect(findings([deny, policy('internet', [{ to: [{ ipBlock: { cidr: '0.0.0.0/0', except: ['172.16.0.0/12', '10.0.0.0/8'] } }], ports: [{ protocol: 'TCP', port: 443 }] }]), client]))
      .toEqual([expect.objectContaining({ code: 'CONSUMER_PLAN_KUBERNETES_API_EGRESS_BLOCKED' })]);
    expect(findings([deny, policy('wrong-port', [{ to: [{ ipBlock: { cidr: '0.0.0.0/0' } }], ports: [{ protocol: 'TCP', port: 80 }] }]), client]))
      .toEqual([expect.objectContaining({ code: 'CONSUMER_PLAN_KUBERNETES_API_EGRESS_BLOCKED' })]);
    expect(findings([policy('others', [], { matchLabels: { app: 'other' } }), client])).toEqual([]);
  });
});

describe('consumer plan placement', () => {
  it('refuses stable-capacity selectors without the toleration or with another value, missing accounts and foreign namespaces', () => {
    const stable = facts().capacity.stableTaint;
    const selector = (value: string) => ({ nodeSelector: { [stable.key]: value } });
    expect(findings([deployment('a', { memory: '64Mi', pod: selector(stable.value) })])).toEqual([
      expect.objectContaining({ check: 'placement', code: 'CONSUMER_PLAN_STABLE_TAINT_NOT_TOLERATED', object: 'Deployment/a' })]);
    expect(findings([deployment('a', { memory: '64Mi', pod: { ...selector(stable.value),
      tolerations: [{ key: stable.key, operator: 'Equal', value: stable.value, effect: 'NoSchedule' }] } })])).toEqual([]);
    expect(findings([deployment('a', { memory: '64Mi', pod: selector('elsewhere') })])).toEqual([
      expect.objectContaining({ code: 'CONSUMER_PLAN_NODE_CLASS_UNKNOWN' })]);
    expect(findings([deployment('a', { memory: '64Mi', serviceAccountName: 'absent' })])).toEqual([
      expect.objectContaining({ code: 'CONSUMER_PLAN_SERVICE_ACCOUNT_MISSING' })]);
    expect(findings([{ kind: 'ConfigMap', metadata: { name: 'x', namespace: 'kube-system' } }])).toEqual([
      expect.objectContaining({ code: 'CONSUMER_PLAN_OBJECT_OUTSIDE_TENANT' })]);
  });
});
