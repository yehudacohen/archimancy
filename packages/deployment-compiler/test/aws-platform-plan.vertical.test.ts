// typecast-file-boundary: the test reads plan configuration JSON as the shapes the compiler writes.
import {
  type ApplicationAwsDeploymentPlan,
  normalizeApplicationAwsDeploymentPlan,
  readApplicationAwsPlatformOutputs,
  serializeApplicationAwsPlatformOutputs,
  validateApplicationAwsDeploymentPlan,
  validateApplicationAwsPlatformOutputs,
} from '@archimancy/deployment-contract';
import { applicationPostgresProvisionerRoleName, applicationPostgresRoleNames } from '@archimancy/deployment-contract';
import { describe, expect, test } from 'vitest';
import { applicationAwsPlatformFinalBackup, applicationAwsPlatformStateLocation, assertApplicationAwsPlatformApplyApproved } from '../src/aws-platform-apply.js';
import {
  applicationAwsPlatformEventLogIssuedAt,
  applicationAwsPlatformEventLogStagingLimits,
  applicationAwsPlatformSharedRetainedSecrets,
  compileApplicationAwsPlatformPlan,
} from '../src/aws-platform-plan.js';
import {
  estimateApplicationAwsPlatformMonthlyCost,
  renderApplicationAwsPlatformPlanSummary,
} from '../src/aws-platform-summary.js';
import { applicationRetainedSecretInventory } from '../src/generated-secret-retention.js';
import { postgresClusterSpec } from '../src/providers.js';
import { neutralInClusterPlatformSpec, neutralPlatformSpec, resolveFixtureOutputs } from './fixtures/aws-platform-spec.js';

function tierIds(plan: ApplicationAwsDeploymentPlan, tier: 'retained' | 'disposable'): string[] {
  return plan.resources.filter(({ lifecycle }) => lifecycle.tier === tier).map(({ id }) => id).sort();
}

function kinds(plan: ApplicationAwsDeploymentPlan, tier: 'retained' | 'disposable'): string[] {
  return [...new Set(plan.resources.filter(({ lifecycle }) => lifecycle.tier === tier).map(({ service, resourceType }) => `${service}/${resourceType}`))].sort();
}

describe('AWS platform plan tiers', () => {
  test('lowers the EKS access policy scope in the shape AWS returns', () => {
    const spec = neutralPlatformSpec();
    const administrator = 'arn:aws:iam::123456789012:role/platform-admin';
    const principalArn = 'arn:aws:iam::123456789012:role/staging-deployer';
    const policyArn = 'arn:aws:eks::aws:cluster-access-policy/AmazonEKSAdminPolicy';
    const entry = { principalArn, policyArn, namespaces: ['beta-staging', 'alpha-staging'], adoptExisting: true };
    const cluster = { ...spec.cluster, administratorPrincipalArns: [administrator], accessEntries: [entry] };
    const { resources } = compileApplicationAwsPlatformPlan({ ...spec, cluster });
    const config = (principal: string) => resources.find(resource => resource.configuration.principalArn === principal)?.configuration;
    expect(config(principalArn)).toMatchObject({
      accessPolicies: [{ policyArn, accessScope: { type: 'namespace', namespaces: ['alpha-staging', 'beta-staging'] } }],
      adoptExisting: true,
    });
    expect(config(administrator)?.adoptExisting).toBeUndefined();
    expect(config(administrator)?.accessPolicies).toEqual([{
      policyArn: 'arn:aws:eks::aws:cluster-access-policy/AmazonEKSClusterAdminPolicy',
      accessScope: { type: 'cluster', namespaces: [] },
    }]);
    expect(() => compileApplicationAwsPlatformPlan({
      ...spec, cluster: { ...cluster, accessEntries: [{ ...entry, namespaces: [] }] },
    })).toThrow(/requires at least one namespace/u);
  });

  test('refuses an unpinned CloudWatch add-on and injected gateway matching expressions', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('Expected platform controllers in the fixture');
    const plan = (version: string, paths: string[]) => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        envoyGateway: { version: 'v1.10.0' },
        cloudWatch: { version, gatewayAccessLogs: [{ host: 'alpha.staging.example.test', signal: 'pages', paths }] },
      },
    });
    expect(() => plan('latest', ['/'])).toThrow(/pinned EKS add-on/u);
    expect(() => plan('v6.2.0-eksbuild.1', ['/page?token=value'])).toThrow(/literal paths/u);
  });

  test('puts durable state and stable identities in the retained tier only', () => {
    const plan = compileApplicationAwsPlatformPlan(neutralPlatformSpec());
    expect(validateApplicationAwsDeploymentPlan(plan).filter(({ severity }) => severity === 'error')).toEqual([]);
    expect(tierIds(plan, 'retained')).toEqual([
      'retained.anchor-network',
      'retained.bucket.backups',
      'retained.bucket.objects-alpha',
      'retained.encryption-key',
      'retained.repository.alpha.web',
      'retained.zone.prod.public',
      'retained.zone.staging.private',
      'retained.zone.staging.public',
    ]);
    expect(kinds(plan, 'retained')).toEqual(['ec2/vpc', 'ecr/repository', 'kms/key', 'route53/hosted-zone', 's3/bucket']);
    for (const resource of plan.resources) {
      expect(resource.lifecycle.deletion).toBe(resource.lifecycle.tier === 'retained' ? 'retain' : 'delete');
    }
    // The anchor VPC is resource-free: nothing but the private zone references it.
    expect(plan.edges.filter(({ from }) => from === 'retained.anchor-network').map(({ to }) => to)).toEqual(['retained.zone.staging.private']);
    // Retained ECR repositories carry an active-tag-preserving lifecyclePolicy and IMMUTABLE_WITH_EXCLUSION for live-*.
    const repo = plan.resources.find(({ id }) => id === 'retained.repository.alpha.web');
    expect(repo?.configuration.keepLastImages).toBeUndefined();
    expect(repo?.configuration.imageTagMutability).toBe('IMMUTABLE_WITH_EXCLUSION');
    expect(repo?.configuration.imageTagMutabilityExclusionFilters).toEqual([
      { filterType: 'WILDCARD', filter: 'live-*' },
    ]);
    expect(repo?.configuration.lifecyclePolicy).toEqual({
      untaggedExpirationDays: 2,
      protectedTagPrefixes: ['live-'],
      protectedMaxImages: 1000,
      anyImageExpirationDays: 14,
    });
  });

  test('puts the running platform in the disposable tier', () => {
    const plan = compileApplicationAwsPlatformPlan(neutralPlatformSpec());
    expect(kinds(plan, 'disposable')).toEqual([
      'autoscaling/group',
      'autoscaling/launch-template',
      'ec2/internet-gateway',
      'ec2/network-interface',
      'ec2/route',
      'ec2/route-table',
      'ec2/route-table-association',
      'ec2/security-group',
      'ec2/security-group-rule',
      'ec2/subnet',
      'ec2/vpc',
      'ec2/vpc-endpoint',
      'eks/access-entry',
      'eks/addon',
      'eks/cluster',
      'eks/nodegroup',
      'eks/pod-identity-association',
      'eventbridge/rule',
      'iam/instance-profile',
      'iam/role',
      'route53/zone-vpc-association',
      'sqs/queue',
      'ssm/parameter',
      'ssm/parameter-document',
    ]);
    const disposable = tierIds(plan, 'disposable');
    expect(disposable).toEqual(expect.arrayContaining([
      'cluster',
      'cluster.nodegroup.stable',
      'addon.aws-ebs-csi-driver',
      'addon.vpc-cni',
      'addon.eks-pod-identity-agent',
      'karpenter.controller-role',
      'karpenter.pod-identity',
      'karpenter.node-role',
      'karpenter.node-access-entry',
      'karpenter.interruption-queue',
      'karpenter.rule.spot-interruption',
      'karpenter.rule.rebalance',
      'karpenter.rule.instance-state-change',
      'karpenter.rule.scheduled-change',
      'foundation.nat.group',
      'foundation.nat.interface',
      'dns.zone.staging.private.workload-association',
    ]));
    const group = plan.resources.find(({ id }) => id === 'foundation.nat.group');
    expect(group?.configuration).toMatchObject({ minSize: 1, maxSize: 1, desiredCapacity: 1 });
    expect(plan.resources.find(({ id }) => id === 'addon.vpc-cni')?.configuration.configurationValues).toEqual({
      enableNetworkPolicy: 'true', env: { ENABLE_PREFIX_DELEGATION: 'true', WARM_PREFIX_TARGET: '1' },
    });
    // The node group is created after the CNI, so EKS sizes its pod limit for prefix delegation.
    expect(plan.edges).toEqual(expect.arrayContaining([{ from: 'addon.vpc-cni', to: 'cluster.nodegroup.stable', relationship: 'requiresReady' }]));
    expect(plan.resources.find(({ id }) => id === 'cluster.nodegroup.stable')?.configuration.taints).toEqual([
      { key: 'archimancy.com/capacity-class', value: 'stable', effect: 'NO_SCHEDULE' },
    ]);
    // Private subnets and the node security group carry the Karpenter discovery tag.
    const discovery = plan.resources.filter(({ configuration }) =>
      (configuration.tags as Record<string, string> | undefined)?.['karpenter.sh/discovery'] === 'example-platform-cluster');
    expect(discovery.map(({ id }) => id).sort()).toEqual([
      'cluster.node-security-group',
      'foundation.subnet.private.1',
      'foundation.subnet.private.2',
      'foundation.subnet.private.3',
    ]);
  });

  test('no separate rule resource targets a security group the plan declares, whose reconcile would revoke it', () => {
    const plan = compileApplicationAwsPlatformPlan(neutralPlatformSpec());
    const groups = new Set(plan.resources.filter(({ resourceType }) => resourceType === 'security-group').map(({ id }) => id));
    const rules = plan.resources.filter(({ resourceType }) => resourceType === 'security-group-rule');
    expect(rules.map(({ id }) => id)).toEqual(['cluster.security-group.from-nodes']);
    expect(rules.filter(({ configuration }) => groups.has(String(configuration.groupResourceId)))).toEqual([]);
    // The node group's rules are inline: the VPC range in, everything out.
    const nodes = plan.resources.find(({ id }) => id === 'cluster.node-security-group')?.configuration;
    expect({ ingress: nodes?.ingressRules, egress: nodes?.egressRules, selfIngress: nodes?.selfIngress }).toEqual({
      ingress: [{ protocol: '-1', cidr: neutralPlatformSpec().network.cidrBlock }],
      egress: [{ protocol: '-1', cidr: '0.0.0.0/0' }],
      selfIngress: undefined,
    });
  });

  test('retained resources never depend on disposable ones', () => {
    const plan = compileApplicationAwsPlatformPlan(neutralPlatformSpec());
    const tier = new Map(plan.resources.map(({ id, lifecycle }) => [id, lifecycle.tier]));
    expect(plan.edges.filter(({ from, to }) => tier.get(to) === 'retained' && tier.get(from) === 'disposable')).toEqual([]);
    // Disposable resources do read the retained tier, for example the private zone association.
    expect(plan.edges).toEqual(expect.arrayContaining([
      { from: 'retained.zone.staging.private', to: 'dns.zone.staging.private.workload-association', relationship: 'requiresReady' },
    ]));
  });

  test('the contract refuses a tier that contradicts deletion, and a retained resource on a disposable one', () => {
    const plan = compileApplicationAwsPlatformPlan(neutralPlatformSpec());
    const mutated = normalizeApplicationAwsDeploymentPlan({
      ...plan,
      resources: plan.resources.map((resource) => resource.id === 'retained.bucket.backups'
        ? { ...resource, lifecycle: { ...resource.lifecycle, deletion: 'delete' as const } }
        : resource),
      edges: [...plan.edges, { from: 'cluster', to: 'retained.encryption-key', relationship: 'requiresReady' as const }],
    });
    const codes = validateApplicationAwsDeploymentPlan(mutated).filter(({ code }) => code === 'AWS_LIFECYCLE_TIER_INVALID');
    expect(codes.map(({ subjectId }) => subjectId).sort()).toEqual(['retained.bucket.backups', 'retained.encryption-key']);
  });
});

describe('AWS platform plan protects the parent DNS zone', () => {
  test('no IAM statement can write the parent zone', () => {
    const plan = compileApplicationAwsPlatformPlan(neutralPlatformSpec());
    expect(plan.protectedDnsNames).toEqual(['example.test']);
    const zones = new Set(plan.resources.filter(({ service, resourceType }) => service === 'route53' && resourceType === 'hosted-zone').map(({ id }) => id));
    expect(plan.resources.some(({ configuration }) => configuration.zoneName === 'example.test')).toBe(false);
    const writes = plan.resources.filter(({ service }) => service === 'iam').flatMap(({ id, configuration }) =>
      ((configuration.statements ?? []) as { actions: string[]; resources: string[] }[])
        .filter(({ actions }) => actions.some((action) => /^route53:(?!Get|List)/u.test(action) || action === '*'))
        .map(({ resources }) => ({ id, resources })));
    expect(writes.map(({ id }) => id).sort()).toEqual(['dns.cert-manager.role', 'dns.external-dns.role']);
    for (const { resources } of writes) {
      for (const target of resources) {
        const zone = /^output:\/\/(.+)\/hostedZoneArn$/u.exec(target)?.[1];
        expect(zone && zones.has(zone)).toBe(true);
      }
    }
    // cert-manager may write only challenge TXT records, in the public env zones.
    const certManager = plan.resources.find(({ id }) => id === 'dns.cert-manager.role');
    expect(certManager?.configuration.statements).toEqual(expect.arrayContaining([expect.objectContaining({
      resources: ['output://retained.zone.prod.public/hostedZoneArn', 'output://retained.zone.staging.public/hostedZoneArn'],
      conditions: {
        'ForAllValues:StringEquals': { 'route53:ChangeResourceRecordSetsRecordTypes': ['TXT'] },
        'ForAllValues:StringLike': { 'route53:ChangeResourceRecordSetsNormalizedRecordNames': ['_acme-challenge.*'] },
      },
    })]));
  });

  test('the contract refuses wildcard, literal and protected-zone Route 53 writes', () => {
    const plan = compileApplicationAwsPlatformPlan(neutralPlatformSpec());
    const role = plan.resources.find(({ id }) => id === 'dns.external-dns.role');
    if (!role) throw new Error('fixture role missing');
    const withStatements = (statements: unknown[]) => normalizeApplicationAwsDeploymentPlan({
      ...plan,
      resources: plan.resources.map((resource) => resource.id === role.id
        ? { ...resource, configuration: { ...resource.configuration, statements: statements as never } }
        : resource),
    });
    const refused = (candidate: ApplicationAwsDeploymentPlan) =>
      validateApplicationAwsDeploymentPlan(candidate).filter(({ code }) => code === 'AWS_PROTECTED_DNS_WRITE');
    expect(refused(withStatements([{ effect: 'Allow', actions: ['route53:ChangeResourceRecordSets'], resources: ['*'] }]))).toHaveLength(1);
    expect(refused(withStatements([{ effect: 'Allow', actions: ['route53:*'], resources: ['arn:aws:route53:::hostedzone/ZPARENT'] }]))).toHaveLength(1);
    expect(refused(withStatements([{ effect: 'Allow', actions: ['*'], resources: ['*'] }]))).toHaveLength(1);
    expect(refused(withStatements([{ effect: 'Allow', actions: ['route53:ListHostedZones'], resources: ['*'] }]))).toHaveLength(0);

    const parentZone = plan.resources.find(({ id }) => id === 'retained.zone.prod.public');
    if (!parentZone) throw new Error('fixture zone missing');
    const declaresParent = normalizeApplicationAwsDeploymentPlan({
      ...plan,
      resources: plan.resources.map((resource) => resource.id === parentZone.id
        ? { ...resource, configuration: { ...resource.configuration, zoneName: 'example.test.' } }
        : resource),
    });
    // Declaring the parent removes it from the writable zones, so the roles that name it are refused too.
    expect(refused(declaresParent).map(({ subjectId }) => subjectId)).toEqual(expect.arrayContaining(['retained.zone.prod.public', 'dns.external-dns.role', 'dns.cert-manager.role']));
  });

  test('the compiler refuses an invalid parent and duplicated environments', () => {
    expect(() => compileApplicationAwsPlatformPlan(neutralPlatformSpec({ parentDomain: 'localhost' }))).toThrow(/Parent domain/u);
    expect(() => compileApplicationAwsPlatformPlan(neutralPlatformSpec({
      environments: [{ name: 'prod', dns: 'public' }, { name: 'prod', dns: 'split-horizon' }],
    }))).toThrow(/declared twice/u);
  });
});

describe('AWS platform published outputs', () => {

  test('publishes one versioned document as parts behind a pointer parameter', () => {
    const plan = compileApplicationAwsPlatformPlan(neutralPlatformSpec());
    const pointer = plan.resources.find(({ id }) => id === 'platform.outputs');
    expect(pointer).toMatchObject({ service: 'ssm', resourceType: 'parameter', physicalName: '/archimancy/example-platform/outputs', lifecycle: { tier: 'disposable' },
      configuration: { value: 'output://platform.outputs-document/pointer' } });
    const outputs = plan.resources.find(({ id }) => id === 'platform.outputs-document');
    expect(outputs).toMatchObject({ service: 'ssm', resourceType: 'parameter-document', physicalName: '/archimancy/example-platform/outputs/parts', lifecycle: { tier: 'disposable' } });
    const document = readApplicationAwsPlatformOutputs(JSON.stringify(resolveFixtureOutputs(outputs?.configuration.document)));
    expect(document.cluster).toMatchObject({ name: 'example-platform-cluster', authentication: 'eks-token', serviceCidr: '172.20.0.0/16' });
    expect(document.zones.map(({ name, visibility, purpose }) => `${name}/${visibility}/${purpose}`)).toEqual([
      'prod.example.test/public/records-and-challenges',
      'staging.example.test/public/challenges-only',
      'staging.example.test/private/records',
    ]);
    expect(document.zones.find(({ visibility }) => visibility === 'private')?.nameServers).toBeUndefined();
    expect(document.gateways).toEqual([
      { name: 'internal', namespace: 'platform-gateway', environments: ['staging'] },
      { name: 'public', namespace: 'platform-gateway', environments: ['prod'] },
    ]);
    expect(Object.keys(document.services).sort()).toEqual(['eventLog', 'identity', 'postgres', 'workflowEngine']);
    // No event log in this platform: no accounts are published.
    expect(document.services.eventLog.accounts).toBeUndefined();
    expect(document.capacity.karpenter).toMatchObject({ discoveryTag: 'example-platform-cluster', zones: ['us-east-1a', 'us-east-1b', 'us-east-1c'] });
    // Every output reference names a resource in the plan, so Alchemy orders the parameter after them.
    expect(plan.edges.filter(({ to }) => to === 'platform.outputs-document').map(({ from }) => from)).toEqual(expect.arrayContaining(['cluster', 'retained.zone.prod.public', 'karpenter.interruption-queue']));
    expect(plan.edges.filter(({ to }) => to === 'platform.outputs')).toEqual([{ from: 'platform.outputs-document', to: 'platform.outputs', relationship: 'requiresOutput', output: 'pointer' }]);
    expect(serializeApplicationAwsPlatformOutputs(document)).toBe(JSON.stringify(document));
  });

  test('the reader refuses secret values, unknown versions and a zone at the parent', () => {
    const plan = compileApplicationAwsPlatformPlan(neutralPlatformSpec());
    const document = resolveFixtureOutputs(plan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document) as Record<string, unknown>;
    expect(() => readApplicationAwsPlatformOutputs(JSON.stringify({ ...document, apiVersion: 'archimancy.awsPlatformOutputs/v2' }))).toThrow(/unsupported/u);
    expect(() => readApplicationAwsPlatformOutputs(JSON.stringify({ ...document, services: { ...(document.services as object), postgres: { namespace: 'platform-postgres', service: 'platform-rw', port: 5432, password: 'x' } } }))).toThrow(/never secret values/u);
    const zones = document.zones as Record<string, unknown>[];
    expect(validateApplicationAwsPlatformOutputs({ ...document, zones: [...zones, { ...zones[0], environment: '', name: 'example.test' }] })).toEqual(expect.arrayContaining(['zone example.test must not be the parent domain']));
    expect(validateApplicationAwsPlatformOutputs({ ...document, gateways: [{ name: 'internal', namespace: 'platform-gateway', environments: ['prod'] }, { name: 'public', namespace: 'platform-gateway', environments: ['prod'] }] }))
      .toEqual(['environment prod cannot be admitted by both gateways']);
  });
});

describe('AWS platform retained generated secrets', () => {
  test('the inventory names every key that encrypts restored data', () => {
    expect(applicationRetainedSecretInventory.map(({ owner, id, store }) => `${owner}/${id}:${store}`)).toEqual([
      // Tink keysets and the seeded administrator: generated once by the workflow engine setup Job.
      'workflow-engine/keysets:platform-setup',
      'workflow-engine/admin:platform-setup',
      'identity/kratos-cipher:retained-secret',
      'identity/kratos-cookie:retained-secret',
      'identity/hydra-system:retained-secret',
      'identity/hydra-cookie:retained-secret',
      // The event log's operator and account seeds: generated once during apply, never overwritten.
      'event-log/operator-keys:platform-setup',
      // The runtime-secret vault keeps its sealing keys in Postgres, so they return with the backup.
      'runtime-secrets/sealing-keys:restored-database',
    ]);
    expect(applicationRetainedSecretInventory.every(({ retention }) => retention === 'retained')).toBe(true);
  });

  test('shared installation keys become retained Secrets Manager entries, generated once', () => {
    // Every shared installation key now has a format Secrets Manager cannot generate.
    expect(applicationAwsPlatformSharedRetainedSecrets).toEqual([]);
    const plan = compileApplicationAwsPlatformPlan(neutralPlatformSpec({ retainedSecrets: [{ id: 'example-key', owner: 'event-log' }] }));
    const secrets = plan.resources.filter(({ resourceType }) => resourceType === 'retained-generated-secret');
    expect(secrets.map(({ id, physicalName, lifecycle }) => [id, physicalName, lifecycle.tier, lifecycle.deletion])).toEqual([
      ['retained.secret.example-key', '/example-platform/retained/event-log/example-key', 'retained', 'retain'],
    ]);
    // The replaced random event-log signing key is refused: its seeds are generated during apply.
    expect(() => compileApplicationAwsPlatformPlan(neutralPlatformSpec({ retainedSecrets: [{ id: 'operator-signing-key', owner: 'event-log' }] }))).toThrow(/remove it from retainedSecrets/u);
    for (const secret of secrets) {
      // Generated by Secrets Manager: the plan carries no value, only the generator and the retained key.
      expect(secret.configuration).toEqual({ owner: expect.any(String), passwordLength: 64, urlSafe: true, encryptionKeyResourceId: 'retained.encryption-key' });
      expect(plan.edges).toContainEqual({ from: 'retained.encryption-key', to: secret.id, relationship: 'requiresReady' });
    }
    // Recreating only the disposable tier leaves every retained secret untouched.
    const tier = new Map(plan.resources.map(({ id, lifecycle }) => [id, lifecycle.tier]));
    expect(plan.edges.filter(({ to }) => to.startsWith('retained.secret.')).every(({ from }) => tier.get(from) === 'retained')).toBe(true);
  });
});

describe('AWS managed policies', () => {
  test('every managed policy the platform attaches is one AWS publishes, at its published path', () => {
    const plan = compileApplicationAwsPlatformPlan(neutralInClusterPlatformSpec());
    const attached = [...new Set(plan.resources.flatMap(({ configuration }) => Array.isArray(configuration.managedPolicyArns) ? configuration.managedPolicyArns as string[] : []))].sort();
    // From `aws iam list-policies --scope AWS` (Nov 20 2026). The EBS CSI V2 policy has no service-role/ path, unlike V1.
    expect(attached).toEqual([
      'arn:aws:iam::aws:policy/AmazonEBSCSIDriverPolicyV2',
      'arn:aws:iam::aws:policy/AmazonEC2ContainerRegistryReadOnly',
      'arn:aws:iam::aws:policy/AmazonEKSClusterPolicy',
      'arn:aws:iam::aws:policy/AmazonEKSWorkerNodePolicy',
      'arn:aws:iam::aws:policy/AmazonEKS_CNI_Policy',
      'arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore',
    ]);
  });
});

describe('AWS platform in-cluster tier', () => {
  const addons = ['addon.aws-ebs-csi-driver', 'addon.coredns', 'addon.eks-pod-identity-agent', 'addon.kube-proxy', 'addon.vpc-cni'];
  const composition = (plan: ApplicationAwsDeploymentPlan, id: string) => {
    const resource = plan.resources.find((candidate) => candidate.id === id);
    if (!resource) throw new Error(`composition ${id} missing`);
    return resource;
  };
  const upstream = (plan: ApplicationAwsDeploymentPlan, id: string) => plan.edges.filter(({ to }) => to === id).map(({ from }) => from);

  test('renders disposable compositions against the cluster connection, after the add-ons, Flux and their association', () => {
    const plan = compileApplicationAwsPlatformPlan(neutralInClusterPlatformSpec());
    const compositions = plan.resources.filter(({ service }) => service === 'typekro');
    expect(compositions.map(({ id, configuration }) => [id, configuration.composition])).toEqual([
      ['incluster.cert-manager', 'cert-manager-dns01'],
      ['incluster.external-dns', 'external-dns-route53'],
      ['incluster.flux', 'flux-install'],
      ['incluster.metrics-server', 'metrics-server'],
      ['incluster.storage-class', 'default-storage-class'],
    ]);
    expect(composition(plan, 'incluster.storage-class').configuration.spec).toEqual({ name: 'gp3' });
    for (const resource of compositions) {
      expect(resource.lifecycle).toMatchObject({ tier: 'disposable', deletion: 'delete' });
      expect(resource.configuration.connection).toBe('output://cluster/connection');
      expect(plan.edges).toContainEqual({ from: 'cluster', to: resource.id, relationship: 'requiresOutput', output: 'connection' });
    }
    expect(upstream(plan, 'incluster.cert-manager')).toEqual(expect.arrayContaining([...addons, 'incluster.flux', 'dns.cert-manager.pod-identity']));
    expect(upstream(plan, 'incluster.external-dns')).toEqual(expect.arrayContaining([...addons, 'incluster.flux', 'dns.external-dns.pod-identity']));
    // Without the in-cluster block the plan stops at the AWS side.
    expect(compileApplicationAwsPlatformPlan(neutralPlatformSpec()).resources.some(({ service }) => service === 'typekro')).toBe(false);
  });

  test('cert-manager has one DNS-01 issuer per environment public zone, and its role writes only challenge TXT records there', () => {
    const plan = compileApplicationAwsPlatformPlan(neutralInClusterPlatformSpec());
    const spec = composition(plan, 'incluster.cert-manager').configuration.spec as Record<string, unknown>;
    expect(spec.issuers).toEqual([
      { name: 'letsencrypt-prod', zoneName: 'prod.example.test', hostedZoneId: 'output://retained.zone.prod.public/hostedZoneId' },
      { name: 'letsencrypt-staging', zoneName: 'staging.example.test', hostedZoneId: 'output://retained.zone.staging.public/hostedZoneId' },
    ]);
    expect(spec).toMatchObject({
      recursiveNameservers: ['1.1.1.1:53', '8.8.8.8:53'],
      serviceAccount: 'cert-manager',
      namespace: 'cert-manager',
      nodeSelector: { 'kubernetes.io/os': 'linux', 'archimancy.com/capacity-class': 'stable' },
    });
    expect(upstream(plan, 'incluster.cert-manager')).toEqual(expect.arrayContaining(['retained.zone.prod.public', 'retained.zone.staging.public']));
    const role = composition(plan, 'dns.cert-manager.role').configuration.statements as Record<string, unknown>[];
    const writes = role.filter(({ actions }) => (actions as string[]).includes('route53:ChangeResourceRecordSets'));
    expect(writes).toEqual([expect.objectContaining({
      resources: ['output://retained.zone.prod.public/hostedZoneArn', 'output://retained.zone.staging.public/hostedZoneArn'],
      conditions: {
        'ForAllValues:StringEquals': { 'route53:ChangeResourceRecordSetsRecordTypes': ['TXT'] },
        'ForAllValues:StringLike': { 'route53:ChangeResourceRecordSetsNormalizedRecordNames': ['_acme-challenge.*'] },
      },
    })]);
  });

  test('external-dns is limited to the environment record zones', () => {
    const plan = compileApplicationAwsPlatformPlan(neutralInClusterPlatformSpec());
    const spec = composition(plan, 'incluster.external-dns').configuration.spec as Record<string, unknown>;
    // prod is public; staging records live in its private zone, never in its challenge-only public zone.
    expect(spec.zones).toEqual([
      { name: 'prod.example.test', hostedZoneId: 'output://retained.zone.prod.public/hostedZoneId' },
      { name: 'staging.example.test', hostedZoneId: 'output://retained.zone.staging.private/hostedZoneId' },
    ]);
    expect(spec).toMatchObject({ policy: 'sync', recordTypes: ['A', 'AAAA', 'CNAME', 'TXT'], nodeSelector: { 'kubernetes.io/os': 'linux', 'archimancy.com/capacity-class': 'stable' } });
    const role = composition(plan, 'dns.external-dns.role').configuration.statements as Record<string, unknown>[];
    const zoneArns = role.filter(({ actions }) => (actions as string[]).some((action) => action !== 'route53:ListHostedZones')).flatMap(({ resources }) => resources as string[]);
    expect([...new Set(zoneArns)].sort()).toEqual(['output://retained.zone.prod.public/hostedZoneArn', 'output://retained.zone.staging.private/hostedZoneArn']);
  });

  test('Flux comes first, pinned, after the add-ons only, and on the stable nodes', () => {
    const plan = compileApplicationAwsPlatformPlan(neutralInClusterPlatformSpec());
    const flux = composition(plan, 'incluster.flux');
    expect(flux.configuration.spec).toEqual({
      namespace: 'flux-system',
      version: 'v2.10.0',
      components: ['helm-controller', 'source-controller'],
      tolerations: [{ key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' }],
      nodeSelector: { 'kubernetes.io/os': 'linux', 'archimancy.com/capacity-class': 'stable' },
    });
    expect(upstream(plan, 'incluster.flux').sort()).toEqual(['cluster', ...addons].sort());
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    for (const version of ['latest', '2.7.5', 'v2.7']) {
      expect(() => compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, flux: { version } } })).toThrow(/pinned release/u);
    }
    const select = (components: string[]) => compileApplicationAwsPlatformPlan({
      ...base, inCluster: { ...inCluster, flux: { ...inCluster.flux, components } },
    });
    expect(composition(select(['source-controller', 'kustomize-controller', 'helm-controller']), 'incluster.flux').configuration.spec)
      .toMatchObject({ components: ['helm-controller', 'kustomize-controller', 'source-controller'] });
    expect(() => select(['source-controller'])).toThrow(/include helm-controller and source-controller/u);
  });

  test('External Secrets: the controller role only assumes reader roles; each platform reader reads its own retained secrets', () => {
    const base = neutralInClusterPlatformSpec();
    const plan = compileApplicationAwsPlatformPlan(base);
    expect(composition(plan, 'secrets.external-secrets.role').configuration.statements).toEqual([{
      effect: 'Allow',
      actions: ['sts:AssumeRole', 'sts:TagSession'],
      resources: ['arn:aws:iam::123456789012:role/example-platform-tenant-*', 'arn:aws:iam::123456789012:role/example-platform-secrets-workflow-engine'],
    }]);
    expect(composition(plan, 'secrets.external-secrets.pod-identity').configuration).toMatchObject({ namespace: 'external-secrets', serviceAccount: 'external-secrets', roleResourceId: 'secrets.external-secrets.role' });
    const reader = composition(plan, 'secrets.reader.workflow-engine');
    expect(reader.physicalName).toBe('example-platform-secrets-workflow-engine');
    expect(reader.configuration).toEqual({
      assumePrincipalArns: ['output://secrets.external-secrets.role/roleArn'],
      assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
      assumeConditions: {
        StringEquals: {
          'aws:PrincipalTag/eks-cluster-arn': 'arn:aws:eks:us-east-1:123456789012:cluster/example-platform-cluster',
          'aws:PrincipalTag/kubernetes-namespace': 'external-secrets',
          'aws:PrincipalTag/kubernetes-service-account': 'external-secrets',
        },
      },
      statements: [
        { effect: 'Allow', actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'], resources: ['output://retained.secret.workflow-encryption-keyset/secretArn'] },
        { effect: 'Allow', actions: ['kms:Decrypt'], resources: ['output://retained.encryption-key/keyArn'], conditions: { StringEquals: { 'kms:ViaService': 'secretsmanager.us-east-1.amazonaws.com' } } },
      ],
    });
    // The reader's trust names the controller role, so it is created after it.
    expect(upstream(plan, 'secrets.reader.workflow-engine')).toEqual(expect.arrayContaining(['secrets.external-secrets.role']));
    // Only reader roles and the tenant setup Job (product database secrets) read Secrets Manager.
    const readers = plan.resources
      .filter(({ resourceType }) => resourceType === 'role')
      .filter(({ configuration }) => JSON.stringify(configuration.statements ?? []).includes('secretsmanager:'))
      .map(({ id }) => id);
    expect(readers).toEqual(['secrets.reader.workflow-engine']);
    expect(plan.resources.some(({ id }) => id.startsWith('incluster.external-secrets') || id === 'incluster.platform-secret-stores')).toBe(false);

    if (!base.inCluster) throw new Error('fixture in-cluster block missing');
    const withStore = compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...base.inCluster, externalSecrets: { chartVersion: '2.15.0' } } });
    expect(composition(withStore, 'incluster.external-secrets').configuration.spec).toEqual({
      namespace: 'external-secrets',
      serviceAccount: 'external-secrets',
      chartVersion: '2.15.0',
      tolerations: [{ key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' }],
      nodeSelector: { 'kubernetes.io/os': 'linux', 'archimancy.com/capacity-class': 'stable' },
    });
    // The SecretStore role policy is in place before the controller is installed.
    expect(composition(withStore, 'incluster.external-secrets-confinement').configuration.spec).toEqual({
      accountId: '123456789012',
      tenantRolePrefix: 'example-platform-tenant-',
      productLabel: 'archimancy.com/product',
      environmentLabel: 'archimancy.com/environment',
      environments: ['prod', 'staging'],
      platformNamespaces: [{ namespace: 'platform-hatchet', roleName: 'example-platform-secrets-workflow-engine' }],
    });
    expect(upstream(withStore, 'incluster.external-secrets')).toEqual(expect.arrayContaining([
      ...addons, 'incluster.flux', 'secrets.external-secrets.pod-identity', 'incluster.external-secrets-confinement',
    ]));
    expect(upstream(withStore, 'incluster.external-secrets-confinement')).not.toContain('incluster.external-secrets');
    // The platform's own store, in the workflow engine's namespace, assumes its reader.
    expect(composition(withStore, 'incluster.platform-secret-stores').configuration.spec).toEqual({
      region: 'us-east-1',
      stores: [{ namespace: 'platform-hatchet', storeName: 'retained', roleArn: 'output://secrets.reader.workflow-engine/roleArn' }],
    });
    expect(upstream(withStore, 'incluster.platform-secret-stores')).toEqual(expect.arrayContaining(['incluster.external-secrets', 'secrets.reader.workflow-engine']));
  });

  test('a retained secret whose owner has no platform namespace is refused', () => {
    const base = neutralInClusterPlatformSpec();
    expect(() => compileApplicationAwsPlatformPlan({ ...base, retainedSecrets: [{ id: 'kratos-cipher', owner: 'identity' }] }))
      .toThrow(/Retained secret owner identity has no platform namespace that reads it/u);
  });

  test('no composition names the parent zone, and the contract refuses one that does', () => {
    const plan = compileApplicationAwsPlatformPlan(neutralInClusterPlatformSpec());
    const leaves = (value: unknown): string[] => typeof value === 'string' ? [value]
      : Array.isArray(value) ? value.flatMap(leaves)
        : value && typeof value === 'object' ? Object.values(value).flatMap(leaves) : [];
    for (const resource of plan.resources.filter(({ service }) => service === 'typekro')) {
      expect(leaves(resource.configuration).filter((value) => value.replace(/\.$/u, '') === 'example.test')).toEqual([]);
    }
    const namesParent = normalizeApplicationAwsDeploymentPlan({
      ...plan,
      resources: plan.resources.map((resource) => resource.id === 'incluster.external-dns'
        ? { ...resource, configuration: { ...resource.configuration, spec: { ...(resource.configuration.spec as object), zones: [{ name: 'example.test.', hostedZoneId: 'output://retained.zone.prod.public/hostedZoneId' }] } } }
        : resource),
    });
    expect(validateApplicationAwsDeploymentPlan(namesParent).filter(({ code }) => code === 'AWS_PROTECTED_DNS_WRITE').map(({ subjectId }) => subjectId)).toEqual(['incluster.external-dns']);
    const retained = normalizeApplicationAwsDeploymentPlan({
      ...plan,
      resources: plan.resources.map((resource) => resource.id === 'incluster.cert-manager'
        ? { ...resource, lifecycle: { ...resource.lifecycle, tier: 'retained' as const, deletion: 'retain' as const } }
        : resource),
    });
    expect(validateApplicationAwsDeploymentPlan(retained).map(({ code, subjectId }) => `${code}:${subjectId}`)).toContain('AWS_LIFECYCLE_TIER_INVALID:incluster.cert-manager');
  });

  test('the Karpenter spot pool is wired from the published outputs and refuses an unpinned AMI', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    const plan = compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, karpenterSpotPool: { amiAlias: 'al2023@v20261112' } } });
    const pool = composition(plan, 'incluster.karpenter-spot-pool');
    expect(pool.configuration.composition).toBe('karpenter-spot-pool');
    const document = composition(plan, 'platform.outputs-document').configuration.document as { capacity: { stableTaint: { key: string }; karpenter: Record<string, unknown> } };
    const published = document.capacity.karpenter;
    expect(pool.configuration.spec).toEqual({
      name: 'karpenter',
      namespace: 'kube-system',
      clusterName: 'output://cluster/clusterName',
      interruptionQueue: published.interruptionQueueName,
      nodeRole: published.nodeRoleName,
      discoveryTag: published.discoveryTag,
      zones: published.zones,
      stableTaintKey: document.capacity.stableTaint.key,
      amiAlias: 'al2023@v20261112',
      replicas: 2,
      resources: { requests: { cpu: '200m', memory: '512Mi' }, limits: { memory: '1Gi' } },
    });
    const single = { ...base.cluster, stableNodeGroup: { ...base.cluster.stableNodeGroup, minSize: 1, desiredSize: 1 } };
    const onOneNode = compileApplicationAwsPlatformPlan({ ...base, cluster: single, inCluster: { ...inCluster, karpenterSpotPool: { amiAlias: 'al2023@v20261112' } } });
    expect(composition(onOneNode, 'incluster.karpenter-spot-pool').configuration.spec).toMatchObject({ replicas: 1 });
    expect(upstream(plan, pool.id)).toEqual(expect.arrayContaining([...addons, 'incluster.flux', 'karpenter.pod-identity', 'karpenter.node-role', 'karpenter.interruption-queue']));
    expect(() => compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, karpenterSpotPool: { amiAlias: 'al2023@latest' } } })).toThrow(/must be pinned/u);
    const widened = compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, karpenterSpotPool: { amiAlias: 'al2023@v20261112', instanceSizes: ['large', 'xlarge', '4xlarge'], cpuLimit: '64' } } });
    expect(composition(widened, 'incluster.karpenter-spot-pool').configuration.spec).toMatchObject({ spotInstanceSizes: ['large', 'xlarge', '4xlarge'], spotCpuLimit: '64' });
    expect(composition(onOneNode, 'incluster.karpenter-spot-pool').configuration.spec).not.toHaveProperty('spotCpuLimit');
    // A second, tainted spot pool on the same EC2NodeClass, with its own types and limit and no minimum type count.
    const gate = { name: 'gate', instanceFamilies: ['r6g', 'r7g'], instanceSizes: ['xlarge', '2xlarge'], cpuLimit: '8', taint: { key: 'example.com/gate', value: 'true' } };
    const withGate = compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, karpenterSpotPool: { amiAlias: 'al2023@v20261112' }, karpenterPools: [gate] } });
    const gatePool = composition(withGate, 'incluster.karpenter-pool.gate');
    expect(gatePool.configuration.composition).toBe('karpenter-pool');
    expect(gatePool.configuration.spec).toEqual({
      name: 'gate', nodeClass: 'karpenter', zones: published.zones, instanceFamilies: ['r6g', 'r7g'], instanceSizes: ['xlarge', '2xlarge'], cpuLimit: '8',
      taint: { key: 'example.com/gate', value: 'true', effect: 'NoSchedule' }, consolidateAfter: '1m',
    });
    expect(upstream(withGate, gatePool.id)).toContain('incluster.karpenter-spot-pool');
    expect(() => compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, karpenterSpotPool: { amiAlias: 'al2023@v20261112' }, karpenterPools: [gate, gate] } })).toThrow(/declared twice/u);
    expect(() => compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, karpenterSpotPool: { amiAlias: 'al2023@v20261112' }, karpenterPools: [{ ...gate, cpuLimit: '8.5' }] } })).toThrow(/whole number/u);
    // Capacity types pass through only when declared (the composition defaults to spot), and must be distinct known values.
    const host = { ...gate, name: 'host', capacityTypes: ['on-demand'] as const };
    const withHost = compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, karpenterSpotPool: { amiAlias: 'al2023@v20261112' }, karpenterPools: [gate, host] } });
    expect(composition(withHost, 'incluster.karpenter-pool.host').configuration.spec).toMatchObject({ name: 'host', capacityTypes: ['on-demand'] });
    expect(composition(withHost, 'incluster.karpenter-pool.gate').configuration.spec).not.toHaveProperty('capacityTypes');
    for (const capacityTypes of [[], ['spot', 'spot'], ['reserved']]) {
      expect(() => compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, karpenterSpotPool: { amiAlias: 'al2023@v20261112' }, karpenterPools: [{ ...gate, capacityTypes: capacityTypes as never }] } })).toThrow(/capacityTypes/u);
    }
    // Launching from the controller's own launch templates, which its NodeClass validation does by dry run.
    const controllerRole = composition(plan, 'karpenter.controller-role').configuration.statements as Record<string, unknown>[];
    expect(controllerRole).toContainEqual({
      effect: 'Allow', actions: ['ec2:RunInstances', 'ec2:CreateFleet'], resources: ['arn:aws:ec2:us-east-1:123456789012:launch-template/*'],
      conditions: { StringEquals: { 'aws:ResourceTag/kubernetes.io/cluster/example-platform-cluster': 'owned' }, StringLike: { 'aws:ResourceTag/karpenter.sh/nodepool': '*' } },
    });
    expect(controllerRole.some(({ actions }) => (actions as string[]).includes('ec2:DescribeInstanceStatus'))).toBe(true);
  });

  test('the compiler refuses unpinned chart versions', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    expect(() => compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, externalDns: { chartVersion: 'latest' } } })).toThrow(/exact version/u);
  });

  test('Envoy Gateway is pinned, waits for Flux and cert-manager, and serves each environment from one Gateway', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    const withGateway = (environments = base.environments) => compileApplicationAwsPlatformPlan({ ...base, environments, inCluster: { ...inCluster, envoyGateway: { version: 'v1.10.0' } } });
    const gateway = withGateway().resources.find(({ id }) => id === 'incluster.envoy-gateway');
    expect(gateway?.configuration).toMatchObject({ composition: 'envoy-gateway', connection: 'output://cluster/connection' });
    expect(gateway?.configuration.afterResourceIds).toEqual(expect.arrayContaining(['incluster.flux', 'incluster.cert-manager']));
    const spec = gateway?.configuration.spec as { namespace: string; gateways: { name: string; listener: { name: string }; certificates: { dnsName: string; issuer: string; secretName: string }[] }[] };
    expect(spec.namespace).toBe('platform-gateway');
    expect(spec.gateways.map(({ name, listener, certificates }) => ({ name, listener: listener.name, certificates }))).toEqual([
      { name: 'internal', listener: 'https', certificates: [{ environment: 'staging', dnsName: '*.staging.example.test', issuer: 'letsencrypt-staging', secretName: 'wildcard-staging' }] },
      { name: 'public', listener: 'http', certificates: [] },
    ]);
    // A platform with no split-horizon environment has no internal Gateway.
    const publicOnly = withGateway([{ name: 'prod', dns: 'public' }]).resources.find(({ id }) => id === 'incluster.envoy-gateway')?.configuration.spec as typeof spec;
    expect(publicOnly.gateways.map(({ name }) => name)).toEqual(['public']);
    expect(() => compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, envoyGateway: { version: 'latest' } } })).toThrow(/pinned release such as v1\.10\.0/u);

    // Opt-in TLS Passthrough listeners attach only to their targeted Gateway, default allowedNamespaces cleanly,
    // and reject reserved/duplicate names & ports or unforwarded internal NLB ports.
    const withTls = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          tlsPassthroughListeners: [
            { name: 'public-broker-tls', port: 8443, hostname: 'broker.example.com' },
            { gateway: 'internal', name: 'internal-broker-tls', port: 8443, hostname: 'internal-broker.example.test' },
          ],
        },
      },
    });
    const tlsSpec = withTls.resources.find(({ id }) => id === 'incluster.envoy-gateway')?.configuration.spec as {
      gateways: { name: string; tlsPassthroughListeners?: unknown[] }[];
    };
    const internalGw = tlsSpec.gateways.find(({ name }) => name === 'internal');
    const publicGw = tlsSpec.gateways.find(({ name }) => name === 'public');
    expect(publicGw?.tlsPassthroughListeners).toEqual([
      { name: 'public-broker-tls', port: 8443, hostname: 'broker.example.com', allowedNamespaces: 'All' },
    ]);
    expect(internalGw?.tlsPassthroughListeners).toEqual([
      { name: 'internal-broker-tls', port: 8443, hostname: 'internal-broker.example.test', allowedNamespaces: 'Selector' },
    ]);
    for (const bad of [
      [{ name: 'https', port: 8443 }],
      [{ name: 'broker-tls', port: 443 }],
      [{ name: 'broker-a', port: 8443 }, { name: 'broker-b', port: 8443 }],
      [{ name: 'broker-tls', port: 8443, hostname: 'localhost' }],
      // typecast: intentionally passes an invalid gateway value to assert runtime rejection.
      [{ gateway: 'edge' as 'public', name: 'broker-tls', port: 8443 }],
    ]) {
      expect(() => compileApplicationAwsPlatformPlan({
        ...base,
        inCluster: { ...inCluster, envoyGateway: { version: 'v1.10.0', tlsPassthroughListeners: bad } },
      })).toThrow('ENVOY_TLS_LISTENER_INVALID');
    }
    // Refuses targeting a gateway with no matching environments.
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          tlsPassthroughListeners: [{ gateway: 'public', name: 'broker-tls', port: 8443 }],
        },
      },
    })).toThrow(/no public environments/u);
    // Refuses non-443 passthrough listeners on gateway "internal" when a platform-managed internal NLB is attached.
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          internalClusterService: { name: 'envoy-example-internal', targetPort: 10443 },
          loadBalancers: [{ gateway: 'internal', scheme: 'internal', type: 'network' }],
          loadBalancerController: { chartVersion: '3.7.0' },
          tlsPassthroughListeners: [{ gateway: 'internal', name: 'internal-broker-tls', port: 8443 }],
        },
      },
    })).toThrow(/internal NLB only forwards port 443/u);
  });

  describe('a load balancer in front of the internal Gateway', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    type Gateway = NonNullable<NonNullable<ReturnType<typeof neutralInClusterPlatformSpec>['inCluster']>['envoyGateway']>;
    const internalLoadBalancer = { gateway: 'internal', scheme: 'internal', type: 'network' } as const;
    const envoyGateway: Required<Pick<Gateway, 'version' | 'internalClusterService' | 'loadBalancers' | 'loadBalancerController'>> & Partial<Gateway> = {
      version: 'v1.10.0',
      internalClusterService: { name: 'envoy-example-internal', targetPort: 10443 },
      loadBalancers: [internalLoadBalancer],
      loadBalancerController: { chartVersion: '3.7.0' },
      tlsPassthroughListeners: [],
    };
    const compile = (overrides: { [Key in keyof Gateway]?: Gateway[Key] | undefined } = {}) =>
      compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, envoyGateway: { ...envoyGateway, ...overrides } as Gateway } });
    const resource = (plan: ApplicationAwsDeploymentPlan, id: string) => {
      const found = plan.resources.find((candidate) => candidate.id === id);
      if (!found) throw new Error(`plan has no ${id}`);
      return found;
    };

    test('declares an internal network load balancer with its security group, a TCP listener and an ip target group', () => {
      const plan = compile();
      expect(resource(plan, 'gateway.internal.lb').configuration).toMatchObject({
        scheme: 'internal',
        securityGroupResourceIds: ['gateway.internal.lb.security-group'],
        subnetResourceIds: ['foundation.subnet.private.1', 'foundation.subnet.private.2', 'foundation.subnet.private.3'],
      });
      expect(resource(plan, 'gateway.internal.lb').resourceType).toBe('network-load-balancer');
      expect(resource(plan, 'gateway.internal.lb.target-group').configuration).toMatchObject({ protocol: 'TCP', port: 10443, targetType: 'ip' });
      expect(resource(plan, 'gateway.internal.lb.listener').configuration).toMatchObject({
        protocol: 'TCP', port: 443, loadBalancerResourceId: 'gateway.internal.lb', targetGroupResourceId: 'gateway.internal.lb.target-group',
      });
      // The load balancer's own group takes the VPC in on 443 and sends only to the Envoy port; the cluster group takes only that group in.
      const cidr = base.network.cidrBlock;
      expect(resource(plan, 'gateway.internal.lb.security-group').configuration).toMatchObject({
        ingressRules: [{ protocol: 'tcp', port: 443, cidr }], egressRules: [{ protocol: 'tcp', port: 10443, cidr }],
      });
      expect(resource(plan, 'gateway.internal.lb.cluster-ingress').configuration).toMatchObject({
        groupOutputReference: 'output://cluster/clusterSecurityGroupId',
        referencedSecurityGroupResourceId: 'gateway.internal.lb.security-group', protocol: 'tcp', port: 10443,
      });
      expect(plan.resources.filter(({ service }) => service === 'elastic-load-balancing').every(({ lifecycle }) => lifecycle.tier === 'disposable')).toBe(true);
    });

    test('the controller runs only a TargetGroupBinding, and its role registers targets in that group alone', () => {
      const plan = compile();
      const role = resource(plan, 'gateway.internal.lb.controller-role').configuration.statements as { effect: string; actions: string[]; resources: string[] }[];
      const writes = role.filter(({ actions }) => actions.some((action) => /Register|Deregister|Create|Delete|Modify|Set|Add|Remove|Authorize|Revoke/u.test(action)));
      expect(writes).toEqual([{ effect: 'Allow', actions: ['elasticloadbalancing:RegisterTargets', 'elasticloadbalancing:DeregisterTargets'], resources: ['output://gateway.internal.lb.target-group/targetGroupArn'] }]);
      expect(role.filter((statement) => !writes.includes(statement)).flatMap(({ actions }) => actions).every((action) => /^(?:elasticloadbalancing|ec2):Describe/u.test(action))).toBe(true);
      expect(resource(plan, 'gateway.internal.lb.controller-pod-identity').configuration).toMatchObject({
        namespace: 'aws-load-balancer-controller', serviceAccount: 'aws-load-balancer-controller', roleResourceId: 'gateway.internal.lb.controller-role',
        afterResourceId: 'addon.eks-pod-identity-agent',
      });
      const controller = resource(plan, 'incluster.gateway.internal.lb-controller').configuration;
      expect(controller).toMatchObject({ composition: 'aws-load-balancer-controller', connection: 'output://cluster/connection' });
      expect(controller.afterResourceIds).toEqual(expect.arrayContaining(['incluster.flux', 'incluster.envoy-gateway', 'gateway.internal.lb.controller-pod-identity']));
      expect(controller.spec).toMatchObject({
        chartVersion: '3.7.0', vpcId: 'output://foundation.network/vpcId', clusterName: 'output://cluster/clusterName',
        binding: { namespace: 'platform-gateway', serviceName: 'envoy-example-internal', servicePort: 443, targetGroupArn: 'output://gateway.internal.lb.target-group/targetGroupArn' },
      });
    });

    test('no load balancer exists unless one is declared, and the outputs document is unchanged by it', () => {
      const without = compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, envoyGateway: { version: 'v1.10.0', internalClusterService: envoyGateway.internalClusterService } } });
      expect(without.resources.filter(({ service }) => service === 'elastic-load-balancing')).toEqual([]);
      expect(without.resources.some(({ id }) => id.startsWith('gateway.'))).toBe(false);
      expect(resource(compile(), 'platform.outputs-document').configuration).toEqual(resource(without, 'platform.outputs-document').configuration);
    });

    test('refuses an internet-facing load balancer, any other gateway or type, and missing prerequisites', () => {
      expect(() => compile({ loadBalancers: [{ gateway: 'internal', scheme: 'internet-facing', type: 'network' }] })).toThrow(/public-launch approval/u);
      expect(() => compile({ loadBalancers: [{ gateway: 'public', scheme: 'internal', type: 'network' }] })).toThrow(/only the internal Gateway/u);
      expect(() => compile({ loadBalancers: [{ gateway: 'internal', scheme: 'internal', type: 'application' as 'network' }] })).toThrow(/use network/u);
      expect(() => compile({ loadBalancers: [internalLoadBalancer, internalLoadBalancer] })).toThrow(/more than one/u);
      expect(() => compile({ internalClusterService: undefined })).toThrow(/internalClusterService/u);
      expect(() => compile({ loadBalancerController: undefined })).toThrow(/loadBalancerController/u);
      expect(() => compile({ loadBalancerController: { chartVersion: 'latest' } })).toThrow(/exact version/u);
      expect(() => compile({
        loadBalancers: [{
          gateway: 'internal',
          scheme: 'internal',
          type: 'network',
          additionalIngressSecurityGroupIds: ['not-a-sg'],
        }],
      })).toThrow(/valid AWS security group ID/u);
    });

    test('grants scoped ALB/Ingress IAM permissions and publishes explicit albIngressEnabled boolean', () => {
      const disabledPlan = compile({ loadBalancerController: { chartVersion: '3.7.0', albIngress: false } });
      // typecast: plan resource configuration statements are inspected as structured JSON entries.
      const disabledStatements = resource(disabledPlan, 'gateway.internal.lb.controller-role').configuration.statements as { actions: string[] }[];
      expect(disabledStatements.flatMap(({ actions }) => actions)).not.toContain('elasticloadbalancing:CreateLoadBalancer');
      expect(disabledStatements.flatMap(({ actions }) => actions)).not.toContain('acm:DescribeCertificate');
      // typecast: outputs document shape is asserted structurally.
      const disabledCluster = (resource(disabledPlan, 'platform.outputs-document').configuration.document as { cluster: Record<string, unknown> }).cluster;
      expect(disabledCluster.albIngressEnabled).toBe(false);
      expect(resource(disabledPlan, 'incluster.gateway.internal.lb-controller').configuration.spec).not.toHaveProperty('albIngress');

      const omittedPlan = compile({ loadBalancerController: { chartVersion: '3.7.0' } });
      // typecast: outputs document shape is asserted structurally.
      const omittedCluster = (resource(omittedPlan, 'platform.outputs-document').configuration.document as { cluster: Record<string, unknown> }).cluster;
      expect(omittedCluster.albIngressEnabled).toBe(false);
      expect(resource(omittedPlan, 'incluster.gateway.internal.lb-controller').configuration.spec).not.toHaveProperty('albIngress');

      const enabledPlan = compile({ loadBalancerController: { chartVersion: '3.7.0', albIngress: true } });
      // typecast: plan resource configuration statements are inspected as structured JSON entries.
      const enabledStatements = resource(enabledPlan, 'gateway.internal.lb.controller-role').configuration.statements as { actions: string[]; resources: string[]; conditions?: Record<string, unknown> }[];
      const allActions = new Set(enabledStatements.flatMap(({ actions }) => actions));
      for (const action of [
        'iam:CreateServiceLinkedRole',
        'ec2:CreateSecurityGroup',
        'ec2:AuthorizeSecurityGroupIngress',
        'ec2:DeleteSecurityGroup',
        'acm:DescribeCertificate',
        'acm:ListCertificates',
        'elasticloadbalancing:CreateLoadBalancer',
        'elasticloadbalancing:CreateTargetGroup',
        'elasticloadbalancing:CreateListener',
        'elasticloadbalancing:CreateRule',
        'elasticloadbalancing:DeleteLoadBalancer',
        'elasticloadbalancing:DeleteTargetGroup',
        'elasticloadbalancing:AddTags',
      ]) {
        expect(allActions.has(action)).toBe(true);
      }
      const createLbStatement = enabledStatements.find(({ actions }) => actions.includes('elasticloadbalancing:CreateLoadBalancer'));
      expect(createLbStatement?.conditions).toEqual({ Null: { 'aws:RequestTag/elbv2.k8s.aws/cluster': 'false' } });
      const deleteSgStatement = enabledStatements.find(({ actions }) => actions.includes('ec2:DeleteSecurityGroup'));
      expect(deleteSgStatement?.conditions).toEqual({ Null: { 'aws:ResourceTag/elbv2.k8s.aws/cluster': 'false' } });
      expect(deleteSgStatement?.resources).toEqual(['arn:aws:ec2:us-east-1:123456789012:security-group/*']);
      const listenerStatement = enabledStatements.find(({ actions }) => actions.includes('elasticloadbalancing:CreateListener'));
      expect(listenerStatement?.resources).toEqual(['arn:aws:elasticloadbalancing:us-east-1:123456789012:*']);
      const createActionAddTags = enabledStatements.find((statement) =>
        statement.actions.includes('elasticloadbalancing:AddTags')
        && statement.conditions !== undefined
        && 'StringEquals' in statement.conditions);
      expect(createActionAddTags?.conditions).toEqual({
        StringEquals: {
          'elasticloadbalancing:CreateAction': [
            'CreateTargetGroup',
            'CreateLoadBalancer',
            'CreateListener',
            'CreateRule',
          ],
        },
      });
      // typecast: outputs document shape is asserted structurally.
      const enabledCluster = (resource(enabledPlan, 'platform.outputs-document').configuration.document as { cluster: Record<string, unknown> }).cluster;
      expect(enabledCluster.albIngressEnabled).toBe(true);
      expect(resource(enabledPlan, 'incluster.gateway.internal.lb-controller').configuration.spec).toMatchObject({ albIngress: true });

      expect(() => compile({ loadBalancerController: { chartVersion: '3.7.0', albIngress: true }, loadBalancers: [] })).toThrow(/albIngress requires a gateway loadBalancer/u);
      // typecast: intentionally passes a non-boolean to assert runtime rejection.
      expect(() => compile({ loadBalancerController: { chartVersion: '3.7.0', albIngress: 'yes' as unknown as boolean } })).toThrow(/must be a boolean/u);
    });

    test('compiles cross-zone load balancing and inline additional ingress security groups on the gateway NLB', () => {
      const plan = compile({
        loadBalancers: [{
          gateway: 'internal',
          scheme: 'internal',
          type: 'network',
          crossZoneLoadBalancing: true,
          additionalIngressSecurityGroupIds: ['sg-bbbbbbbbbbbbbbbbb', 'sg-aaaaaaaaaaaaaaaaa', 'sg-bbbbbbbbbbbbbbbbb'],
        }],
      });
      expect(resource(plan, 'gateway.internal.lb').configuration).toMatchObject({
        scheme: 'internal',
        attributes: { 'load_balancing.cross_zone.enabled': 'true' },
      });
      expect(resource(plan, 'gateway.internal.lb.security-group').configuration).toMatchObject({
        ingressRules: [
          { protocol: 'tcp', port: 443, cidr: base.network.cidrBlock },
          { protocol: 'tcp', port: 443, sourceSecurityGroupId: 'sg-aaaaaaaaaaaaaaaaa', description: 'Additional gateway listener ingress' },
          { protocol: 'tcp', port: 443, sourceSecurityGroupId: 'sg-bbbbbbbbbbbbbbbbb', description: 'Additional gateway listener ingress' },
        ],
      });
    });
  });

  test('the event log installs NATS at the published service, on the stable nodes, three servers when three stable nodes exist', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    const eventLog = {
      chartVersion: '2.14.0',
      controllerChartVersion: '0.34.0',
      accounts: [
        { project: 'orders', limits: applicationAwsPlatformEventLogStagingLimits },
        { project: 'billing', subjectPrefix: 'billing.events', limits: { ...applicationAwsPlatformEventLogStagingLimits, streams: 8 } },
      ],
    };
    const compile = (overrides: Partial<typeof base> = {}, inClusterOverrides: Partial<typeof inCluster> = {}) =>
      compileApplicationAwsPlatformPlan({ ...base, ...overrides, inCluster: { ...inCluster, eventLog, ...inClusterOverrides } });
    const plan = compile();
    const resource = plan.resources.find(({ id }) => id === 'incluster.event-log');
    expect(resource?.lifecycle.tier).toBe('disposable');
    expect(resource?.configuration).toMatchObject({ composition: 'nats-event-log', connection: 'output://cluster/connection' });
    expect(resource?.configuration.afterResourceIds).toEqual(expect.arrayContaining(['incluster.flux', 'incluster.storage-class']));
    const spec = resource?.configuration.spec as Record<string, unknown>;
    expect(spec).toMatchObject({
      namespace: 'platform-nats', service: 'nats', ownsNamespace: true, chartVersion: '2.14.0', controllerChartVersion: '0.34.0', replicas: 3,
      storage: { size: '5Gi', storageClass: 'gp3' },
      nodeSelector: { 'kubernetes.io/os': 'linux', 'archimancy.com/capacity-class': 'stable' },
    });
    // The published outputs name exactly the Service the composition installs.
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(resolveFixtureOutputs(plan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document)));
    expect(outputs.services.eventLog).toMatchObject({ namespace: spec.namespace, service: spec.service, port: 4222 });
    expect(outputs.services.eventLog.accounts).toEqual([
      { project: 'orders', subjectPrefix: 'orders' },
      { project: 'billing', subjectPrefix: 'billing.events' },
    ]);
    // Two stable nodes cannot hold a three-server quorum spread one per node: one server.
    const small = compile({ cluster: { ...base.cluster, stableNodeGroup: { ...base.cluster.stableNodeGroup, minSize: 2, desiredSize: 2 } } })
      .resources.find(({ id }) => id === 'incluster.event-log');
    expect((small?.configuration.spec as Record<string, unknown>).replicas).toBe(1);
    expect(() => compile({}, { eventLog: { ...eventLog, chartVersion: 'latest' } })).toThrow(/exact version/u);
    expect(() => compile({}, { eventLog: { ...eventLog, storageSize: '1Ti' } })).toThrow(/must be in Gi/u);
  });

  test('the event log runs in operator mode: one account per project, seeds generated once into retained secrets, required limits', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    const limits = applicationAwsPlatformEventLogStagingLimits;
    expect(limits).toEqual({ fileStorage: '2Gi', memoryStorage: '256Mi', streams: 32, consumers: 256, connections: 128 });
    const eventLog = { chartVersion: '2.14.0', controllerChartVersion: '0.34.0', accounts: [{ project: 'orders', limits }] };
    const compile = (accounts: unknown) => compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, eventLog: { ...eventLog, accounts } as typeof eventLog } });
    const plan = compile(eventLog.accounts);
    const operator = plan.resources.find(({ id }) => id === 'retained.event-log.operator');
    expect(operator).toMatchObject({
      service: 'secrets-manager',
      resourceType: 'nats-operator-accounts',
      lifecycle: { tier: 'retained', deletion: 'retain' },
      outputs: [{ name: 'serverConfig', sensitivity: 'public', persistence: 'state' }],
    });
    // Secret names only: no seed or JWT is in the plan.
    expect(operator?.configuration).toEqual({
      encryptionKeyResourceId: 'retained.encryption-key',
      operator: { name: 'example-platform', secretName: '/example-platform/retained/event-log/operator' },
      systemAccount: { secretName: '/example-platform/retained/event-log/system-account' },
      accounts: [{ name: 'orders', subjectPrefix: 'orders', limits, secretName: '/example-platform/retained/event-log/accounts/orders' }],
      issuedAt: applicationAwsPlatformEventLogIssuedAt,
    });
    expect(plan.edges).toContainEqual({ from: 'retained.encryption-key', to: 'retained.event-log.operator', relationship: 'requiresReady' });
    // The NATS installation takes the issued public configuration and waits for it.
    const installation = plan.resources.find(({ id }) => id === 'incluster.event-log');
    expect((installation?.configuration.spec as Record<string, unknown>).operatorConfig).toBe('output://retained.event-log.operator/serverConfig');
    expect(plan.edges.some(({ from, to }) => from === 'retained.event-log.operator' && to === 'incluster.event-log')).toBe(true);
    // Operator mode needs no secret reader for the event log namespace: the installation owns it.
    expect(plan.resources.some(({ id }) => id === 'secrets.reader.event-log')).toBe(false);
    expect((installation?.configuration.spec as Record<string, unknown>).ownsNamespace).toBe(true);
    // An empty list is operator mode with the system account only.
    expect(compile([]).resources.find(({ id }) => id === 'retained.event-log.operator')?.configuration.accounts).toEqual([]);
    expect(() => compile(undefined)).toThrow(/accounts are required/u);
    expect(() => compile([{ project: 'orders', limits }, { project: 'orders', limits }])).toThrow(/declared twice/u);
    expect(() => compile([{ project: 'Orders', limits }])).toThrow(/DNS label/u);
    expect(() => compile([{ project: 'sys', limits }])).toThrow(/other than sys/u);
    expect(() => compile([{ project: 'orders', subjectPrefix: 'orders.>', limits }])).toThrow(/without wildcards/u);
    expect(() => compile([{ project: 'orders' }])).toThrow(/needs limits/u);
    expect(() => compile([{ project: 'orders', limits: { ...limits, fileStorage: '2GB' } }])).toThrow(/fileStorage 2GB must be a quantity/u);
    expect(() => compile([{ project: 'orders', limits: { ...limits, streams: 0 } }])).toThrow(/streams must be a whole number of at least 1/u);
    const { connections: _connections, ...withoutConnections } = limits;
    expect(() => compile([{ project: 'orders', limits: withoutConnections }])).toThrow(/connections must be/u);
  });

  test('issued wildcard certificates are kept in the retained tier: an empty secret per internal environment and a keeper role for the gateway', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    const plan = compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, externalSecrets: { chartVersion: '2.15.0' }, envoyGateway: { version: 'v1.10.0' } } });
    const byId = new Map(plan.resources.map((resource) => [resource.id, resource]));
    // Only the split-horizon environment's wildcard is issued (the public Gateway serves HTTP).
    const saved = plan.resources.filter(({ resourceType }) => resourceType === 'retained-certificate');
    expect(saved.map(({ id, physicalName, lifecycle }) => ({ id, physicalName, tier: lifecycle.tier, deletion: lifecycle.deletion }))).toEqual([
      { id: 'retained.certificate.staging', physicalName: '/example-platform/retained/certificates/wildcard-staging', tier: 'retained', deletion: 'retain' },
    ]);
    expect(saved[0]?.configuration).toEqual({ encryptionKeyResourceId: 'retained.encryption-key', tags: { 'managed-by': 'external-secrets' } });
    // The keeper reads and writes only the saved certificates, assumed only by the controller's session.
    const keeper = byId.get('secrets.certificates');
    expect(keeper?.configuration).toMatchObject({
      assumePrincipalArns: ['output://secrets.external-secrets.role/roleArn'],
      statements: [
        {
          actions: [
            'secretsmanager:GetSecretValue',
            'secretsmanager:DescribeSecret',
            'secretsmanager:PutSecretValue',
            'secretsmanager:DeleteResourcePolicy',
          ],
          resources: ['output://retained.certificate.staging/secretArn'],
        },
        { actions: ['kms:Decrypt', 'kms:GenerateDataKey'], resources: ['output://retained.encryption-key/keyArn'], conditions: { StringEquals: { 'kms:ViaService': 'secretsmanager.us-east-1.amazonaws.com' } } },
      ],
    });
    const controllerResources = (byId.get('secrets.external-secrets.role')?.configuration.statements as { resources: string[] }[])[0]?.resources;
    expect(controllerResources).toContain('arn:aws:iam::123456789012:role/example-platform-secrets-certificates');
    const confinement = byId.get('incluster.external-secrets-confinement')?.configuration.spec as { platformNamespaces: { namespace: string; roleName: string }[] };
    expect(confinement.platformNamespaces).toContainEqual({ namespace: 'platform-gateway', roleName: 'example-platform-secrets-certificates' });
    // The gateway restores and saves through its own store, once the External Secrets controller runs.
    const gateway = byId.get('incluster.envoy-gateway');
    expect(gateway?.configuration.afterResourceIds).toEqual(expect.arrayContaining(['incluster.external-secrets']));
    expect((gateway?.configuration.spec as Record<string, unknown>).certificateRetention).toEqual({
      region: 'us-east-1',
      storeName: 'retained',
      roleArn: 'output://secrets.certificates/roleArn',
      remoteKeys: { staging: '/example-platform/retained/certificates/wildcard-staging' },
    });
    // Without External Secrets there is nothing to save with: no secret, no keeper, no retention.
    const without = compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, envoyGateway: { version: 'v1.10.0' } } });
    expect(without.resources.filter(({ id }) => id.startsWith('retained.certificate.') || id === 'secrets.certificates')).toEqual([]);
    expect((without.resources.find(({ id }) => id === 'incluster.envoy-gateway')?.configuration.spec as Record<string, unknown>).certificateRetention).toBeUndefined();
  });

  test('the workflow engine: keys generated once by a setup Job, Hatchet on its own database, read only through its namespace\'s store', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    const postgres = { chartVersion: '0.29.2', imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.41.1', storageSize: '20Gi' };
    const workflowEngine = { chartVersion: '0.13.3', serverVersion: 'v0.94.10', keysetImage: 'ghcr.io/hatchet-dev/hatchet/hatchet-lite:v0.94.10', adminEmail: 'workflows@example.test' };
    const full = { ...inCluster, postgres, externalSecrets: { chartVersion: '2.15.0' }, workflowEngine };
    const plan = compileApplicationAwsPlatformPlan({ ...base, retainedSecrets: [], inCluster: full });
    const byId = new Map(plan.resources.map((resource) => [resource.id, resource]));
    // The setup role creates and describes only the engine's generated secrets, encrypting with the retained key; it never puts a value.
    expect(byId.get('workflow-engine.setup.role')?.configuration.statements).toEqual([
      { effect: 'Allow', actions: ['secretsmanager:DescribeSecret', 'secretsmanager:CreateSecret', 'secretsmanager:TagResource'], resources: ['arn:aws:secretsmanager:us-east-1:123456789012:secret:/example-platform/retained/workflow-engine/*'] },
      { effect: 'Allow', actions: ['kms:GenerateDataKey', 'kms:Decrypt'], resources: ['output://retained.encryption-key/keyArn'], conditions: { StringEquals: { 'kms:ViaService': 'secretsmanager.us-east-1.amazonaws.com' } } },
      { effect: 'Allow', actions: ['secretsmanager:GetRandomPassword'], resources: ['*'] },
    ]);
    expect(byId.get('workflow-engine.setup.pod-identity')?.configuration).toMatchObject({ namespace: 'platform-hatchet', serviceAccount: 'workflow-engine-setup' });
    // The engine's reader exists without any retained secret, and reads the generated secrets and the engine database's connection.
    expect((byId.get('secrets.reader.workflow-engine')?.configuration.statements as { resources: string[] }[])[0]?.resources).toEqual([
      'arn:aws:secretsmanager:us-east-1:123456789012:secret:/example-platform/retained/workflow-engine/*',
      'arn:aws:secretsmanager:us-east-1:123456789012:secret:/example-platform/platform/postgres/workflow-engine-??????',
    ]);
    // The engine's database is created by the platform's database setup, with an owner role of its own.
    const tenants = byId.get('incluster.postgres-tenants')?.configuration.spec as { databases: Record<string, unknown>[] };
    expect(tenants.databases).toEqual([expect.objectContaining({ database: 'workflow_engine', installationRole: 'workflow_engine', secretName: '/example-platform/platform/postgres/workflow-engine' })]);
    expect((byId.get('postgres.tenant-setup.role')?.configuration.statements as { resources: string[] }[])[0]?.resources)
      .toEqual(['arn:aws:secretsmanager:us-east-1:123456789012:secret:/example-platform/platform/postgres/workflow-engine-??????']);
    const setup = byId.get('incluster.workflow-engine-setup');
    expect(setup?.configuration.afterResourceIds).toEqual(expect.arrayContaining(['incluster.platform-secret-stores', 'workflow-engine.setup.pod-identity', 'incluster.postgres-tenants']));
    expect(setup?.configuration.spec).toMatchObject({
      namespace: 'platform-hatchet',
      secrets: { keysets: '/example-platform/retained/workflow-engine/keysets', admin: '/example-platform/retained/workflow-engine/admin', database: '/example-platform/platform/postgres/workflow-engine' },
      targets: { database: 'workflow-engine-database', server: 'workflow-engine-server' },
    });
    const engine = byId.get('incluster.workflow-engine');
    expect(engine?.configuration.afterResourceIds).toEqual(expect.arrayContaining(['incluster.flux', 'incluster.workflow-engine-setup']));
    expect(engine?.configuration.spec).toMatchObject({ namespace: 'platform-hatchet', chartVersion: '0.13.3', serverVersion: 'v0.94.10' });
    // The published outputs name the Services the chart creates.
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(resolveFixtureOutputs(byId.get('platform.outputs-document')?.configuration.document)));
    expect(outputs.services.workflowEngine).toMatchObject({ namespace: 'platform-hatchet', service: 'hatchet-engine', port: 7070, api: { namespace: 'platform-hatchet', service: 'hatchet-api', port: 8080 } });
    // It needs the shared Postgres and External Secrets, and refuses the random secrets its keys replace.
    const { postgres: _postgres, ...withoutPostgres } = full;
    const { externalSecrets: _externalSecrets, ...withoutExternalSecrets } = full;
    expect(() => compileApplicationAwsPlatformPlan({ ...base, inCluster: withoutPostgres })).toThrow(/needs inCluster\.postgres/u);
    expect(() => compileApplicationAwsPlatformPlan({ ...base, inCluster: withoutExternalSecrets })).toThrow(/needs inCluster\.externalSecrets/u);
    for (const id of ['encryption-keyset', 'jwt-keyset', 'keysets']) {
      expect(() => compileApplicationAwsPlatformPlan({ ...base, retainedSecrets: [{ id, owner: 'workflow-engine' }], inCluster: full })).toThrow(/generated by the platform's workflow-engine setup Job/u);
    }
  });

  test('creates and publishes only the declared product environments on the shared workflow engine', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    const full = {
      ...inCluster,
      postgres: { chartVersion: '0.29.2', imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.41.1', storageSize: '20Gi' },
      externalSecrets: { chartVersion: '2.15.0' },
      workflowEngine: { chartVersion: '0.13.3', serverVersion: 'v0.94.10', keysetImage: 'ghcr.io/hatchet-dev/hatchet/hatchet-lite:v0.94.10', adminEmail: 'workflows@example.test',
        tenants: [{ product: 'entries', environment: 'staging' }, { product: 'ledger', environment: 'staging' }] },
    };
    const plan = compileApplicationAwsPlatformPlan({ ...base, retainedSecrets: [], inCluster: full });
    expect(plan.edges).toContainEqual({ from: 'incluster.workflow-engine', to: 'incluster.workflow-engine-tenants', relationship: 'requiresReady' });
    const setup = plan.resources.find(resource => resource.id === 'incluster.workflow-engine-tenants')?.configuration.spec;
    expect(setup).toMatchObject({ tenants: [
      { slug: 'entries-staging', credentialsPath: '/entries/staging/workflow-engine' },
      { slug: 'ledger-staging', credentialsPath: '/ledger/staging/workflow-engine' },
    ] });
    const outputs = plan.resources.find(resource => resource.id === 'platform.outputs-document')?.configuration.document;
    expect(outputs).toMatchObject({ services: { workflowEngine: { tenants: [
      { product: 'entries', environment: 'staging', credentialsPath: '/entries/staging/workflow-engine' },
      { product: 'ledger', environment: 'staging', credentialsPath: '/ledger/staging/workflow-engine' },
    ] } } });
  });

  test('stable nodes must hold the Rivet engine, a PostgreSQL instance and the cluster controllers on one node', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    const postgres = { chartVersion: '0.29.2', imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.41.1', storageSize: '20Gi' };
    const compile = (instanceType: string, rivet: Record<string, unknown> = {}) => compileApplicationAwsPlatformPlan({
      ...base,
      cluster: { ...base.cluster, stableNodeGroup: { ...base.cluster.stableNodeGroup, instanceTypes: [instanceType] } },
      inCluster: { ...inCluster, externalSecrets: { chartVersion: '2.15.0' }, postgres, rivet: { replicas: 1, ...rivet } },
    });
    // One vCPU cannot hold an engine that uses most of a core next to a database
    // instance, even when the engine's request understates its use.
    expect(() => compile('m7g.medium', { resources: { requests: { cpu: '250m', memory: '1Gi' }, limits: { memory: '2816Mi' } } }))
      .toThrow(/Stable node instance type m7g\.medium cannot hold the Rivet engine, a PostgreSQL instance and the cluster controllers on one node/u);
    expect(() => compile('m7g.medium')).toThrow(/Choose a larger stable instance type/u);
    expect(() => compile('m7g.large')).not.toThrow();
    // A type the plan cannot size is not refused.
    expect(() => compile('x9z.large')).not.toThrow();
  });

  test('Postgres instances request CPU and memory by default instead of running best-effort', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    const postgres = { chartVersion: '0.29.2', imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.41.1', storageSize: '20Gi' };
    const resources = (override: Record<string, unknown> = {}) => compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, postgres: { ...postgres, ...override } } })
      .resources.find(({ id }) => id === 'incluster.postgres')?.configuration.spec as { readonly resources?: unknown } | undefined;
    expect(resources()?.resources).toEqual({ requests: { cpu: '250m', memory: '1Gi' }, limits: { memory: '2Gi' } });
    expect(resources({ resources: { requests: { cpu: '500m' }, limits: { memory: '3Gi' } } })?.resources)
      .toEqual({ requests: { cpu: '500m', memory: '1Gi' }, limits: { memory: '3Gi' } });
    expect(() => resources({ resources: { requests: { memory: '4Gi' } } })).toThrow(/Postgres resources\.requests\.memory \(4Gi\) cannot exceed resources\.limits\.memory \(2Gi\)/u);
  });

  test('Postgres: CloudNativePG declares each product environment\'s roles and databases; the setup Job holds no secret', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    const postgres = {
      chartVersion: '0.29.2',
      imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
      awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.41.1',
      storageSize: '20Gi',
      databases: [{ product: 'alpha', environment: 'staging', id: 'main' }, { product: 'alpha', environment: 'staging', id: 'rights' },
        { product: 'beta-app', environment: 'prod', id: 'events', application: 'beta' }],
    };
    const compile = (override: Partial<typeof postgres> & Record<string, unknown> = {}, cluster: Record<string, unknown> = { externalSecrets: { chartVersion: '2.15.0' } }) =>
      compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, ...cluster, postgres: { ...postgres, ...override } } });
    const plan = compile();
    const alpha = { ...applicationPostgresRoleNames('alpha', 'staging'), provisionerRole: applicationPostgresProvisionerRoleName('alpha', 'staging') };
    const beta = { ...applicationPostgresRoleNames('beta', 'prod'), provisionerRole: applicationPostgresProvisionerRoleName('beta', 'prod') };
    // One runtime and one provisioner credential per product environment, generated once under the retained key.
    const credentials = plan.resources.filter(({ id }) => id.startsWith('retained.postgres.'));
    expect(credentials.map(({ id, physicalName, lifecycle, configuration }) => ({ id, physicalName, tier: lifecycle.tier, username: configuration.username }))).toEqual([
      { id: 'retained.postgres.alpha.staging.provisioner', physicalName: '/alpha/staging/postgres/roles/provisioner', tier: 'retained', username: alpha.provisionerRole },
      { id: 'retained.postgres.alpha.staging.runtime', physicalName: '/alpha/staging/postgres/roles/runtime', tier: 'retained', username: alpha.runtimeRole },
      { id: 'retained.postgres.beta-app.prod.provisioner', physicalName: '/beta-app/prod/postgres/roles/provisioner', tier: 'retained', username: beta.provisionerRole },
      { id: 'retained.postgres.beta-app.prod.runtime', physicalName: '/beta-app/prod/postgres/roles/runtime', tier: 'retained', username: beta.runtimeRole },
    ]);
    // The shared cluster's managed roles and Database resources.
    const cnpg = plan.resources.find(({ id }) => id === 'incluster.postgres')?.configuration.spec as {
      roles: readonly Record<string, unknown>[]; databases: readonly unknown[]; roleSecrets: readonly unknown[]; storeName: string };
    const roleSecret = (role: string) => `role-${role.replaceAll('_', '-')}`;
    expect(cnpg.roles.slice(0, 3)).toEqual([
      { name: alpha.ownerRole, login: false, inherit: false },
      { name: alpha.runtimeRole, login: true, inherit: false, passwordSecret: roleSecret(alpha.runtimeRole) },
      { name: alpha.provisionerRole, login: true, inherit: true, createrole: true, inRoles: [alpha.ownerRole, alpha.runtimeRole], connectionLimit: 4, passwordSecret: roleSecret(alpha.provisionerRole) },
    ]);
    expect(cnpg.roles).toHaveLength(6);
    expect(cnpg.databases).toEqual([
      { name: 'alpha_staging_main', owner: alpha.runtimeRole },
      { name: 'alpha_staging_rights', owner: alpha.runtimeRole },
      { name: 'beta_app_prod_events', owner: beta.runtimeRole },
    ]);
    expect(cnpg.roleSecrets).toContainEqual({ name: roleSecret(beta.provisionerRole), remoteKey: '/beta-app/prod/postgres/roles/provisioner' });
    expect(cnpg.storeName).toBe('retained');
    // The platform-postgres store's reader reads exactly those credentials.
    const reader = plan.resources.find(({ id }) => id === 'secrets.reader.postgres');
    expect((reader?.configuration.statements as readonly { resources: readonly string[] }[])[0]?.resources)
      .toEqual(expect.arrayContaining(credentials.map(({ id }) => `output://${id}/secretArn`)));
    // The setup Jobs hold no secret and need no AWS role: CloudNativePG made the roles and databases.
    expect(plan.resources.some(({ id }) => id === 'postgres.tenant-setup.role')).toBe(false);
    const tenants = plan.resources.find(({ id }) => id === 'incluster.postgres-tenants');
    expect(tenants?.configuration.afterResourceIds).toContain('incluster.postgres');
    expect(tenants?.configuration.afterResourceIds).not.toContain('postgres.tenant-setup.pod-identity');
    expect((tenants?.configuration.spec as { databases: unknown[] }).databases).toEqual([
      { product: 'alpha', environment: 'staging', id: 'main', application: 'alpha', database: 'alpha_staging_main', connectionLimit: -1 },
      { product: 'alpha', environment: 'staging', id: 'rights', application: 'alpha', database: 'alpha_staging_rights', connectionLimit: -1 },
      { product: 'beta-app', environment: 'prod', id: 'events', application: 'beta', database: 'beta_app_prod_events', connectionLimit: -1 },
    ]);
    // Without databases there is no credential, setup role or Job.
    expect(compile({ databases: [] }).resources.map(({ id }) => id).filter((id) => id.includes('tenant') || id.startsWith('retained.postgres'))).toEqual([]);
    expect(() => compile({ databases: [{ product: 'alpha', environment: 'qa', id: 'main' }] })).toThrow(/unknown environment qa/u);
    expect(() => compile({ databases: [{ product: 'alpha', environment: 'staging', id: 'main' }, { product: 'alpha', environment: 'staging', id: 'main' }] })).toThrow(/declared twice/u);
    expect(() => compile({ databases: [{ product: 'alpha', environment: 'staging', id: 'roles' }] })).toThrow(/reserved/u);
    expect(() => compile({ databases: [{ product: 'alpha', environment: 'staging', id: 'main' }, { product: 'alpha', environment: 'staging', id: 'b', application: 'other' }] })).toThrow(/two application names/u);
    const dedicated = {
      product: 'alpha', environment: 'staging', id: 'identity', installation: true,
    } as const;
    const withInstallation = compile({ databases: [...postgres.databases, dedicated] });
    const installation = withInstallation.resources.find(({ id }) => id === 'incluster.postgres-tenants');
    expect(installation?.configuration.afterResourceIds).toContain('postgres.tenant-setup.pod-identity');
    expect(installation?.configuration.spec).toMatchObject({ databases: expect.arrayContaining([{
      product: 'alpha', environment: 'staging', id: 'identity', application: 'alpha', database: 'alpha_staging_identity',
      installationRole: expect.stringMatching(/^archimancy_i_[a-f0-9]{24}$/u), connectionLimit: 16,
      secretName: '/alpha/staging/postgres/installations/identity',
    }]) });
    expect(withInstallation.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document).toMatchObject({
      services: { postgres: { installations: [{
        product: 'alpha', environment: 'staging', id: 'identity', credentialsPath: '/alpha/staging/postgres/installations/identity',
      }] } },
    });
    expect(() => compile({}, {})).toThrow(/need inCluster.externalSecrets/u);
    expect(() => compile({ imageName: 'ghcr.io/cloudnative-pg/postgresql:latest' })).toThrow(/pinned tag or digest/u);
    expect(() => compile({ awsCliImage: 'public.ecr.aws/aws-cli/aws-cli' })).toThrow(/pinned tag or digest/u);
    // Products get the server, its cluster name, the pinned psql image their setup Jobs run and the
    // server's CA certificate, never an administrator secret or the CA's key.
    const outputs = plan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document as { services: { postgres: object } };
    expect(outputs.services.postgres).toEqual({ namespace: 'platform-postgres', service: 'platform-rw', port: 5432, primaryAvailabilityZone: 'us-east-1a', cluster: 'platform',
      readService: 'platform-r', readOnlyService: 'platform-ro', instances: 2,
      clientImage: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', caCertificate: 'output://incluster.postgres-ca/certificate',
      pooler: { service: 'platform-pooler-rw', port: 5432, connectionsPerDatabase: 24 } });
    // The platform reads only the public ca.crt of the operator's CA Secret, after the cluster is ready.
    expect(plan.resources.find(({ id }) => id === 'incluster.postgres-ca')).toMatchObject({
      service: 'eks', resourceType: 'public-certificate',
      configuration: { afterResourceId: 'incluster.postgres', namespace: 'platform-postgres', secretName: 'platform-ca', key: 'ca.crt' },
    });
  });

  test('Postgres database generation: a reset changes only that database, and is opt-in and never lowered', async () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    const postgres = {
      chartVersion: '0.29.2',
      imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
      awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.41.1',
      storageSize: '20Gi',
    };
    const main = { product: 'alpha', environment: 'staging', id: 'main' };
    const rights = { product: 'alpha', environment: 'staging', id: 'rights' };
    const compile = (databases: readonly Record<string, unknown>[]) => compileApplicationAwsPlatformPlan({
      ...base, inCluster: { ...inCluster, externalSecrets: { chartVersion: '2.15.0' }, postgres: { ...postgres, databases } },
    } as never);
    const spec = (plan: ReturnType<typeof compile>, id: string) => plan.resources.find((resource) => resource.id === id)?.configuration.spec as { databases: Record<string, unknown>[] };
    const baseline = compile([main, rights]);
    // Apply 1 (generation above previousGeneration): the database's earlier generation is dropped and no setup Job runs.
    const reset = compile([{ ...main, generation: 1, allowDataReset: true }, rights]);
    expect(spec(reset, 'incluster.postgres').databases[0]).toEqual({ name: 'alpha_staging_main', owner: expect.any(String), generation: 1, dropGeneration: 0 });
    expect(spec(reset, 'incluster.postgres-tenants').databases[0]).toMatchObject({ database: 'alpha_staging_main', generation: 1, dropping: true });
    // Apply 2 (previousGeneration raised): the new generation is created and its setup Job runs.
    const created = compile([{ ...main, generation: 1, previousGeneration: 1 }, rights]);
    expect(spec(created, 'incluster.postgres').databases[0]).toEqual({ name: 'alpha_staging_main', owner: expect.any(String), generation: 1 });
    expect(spec(created, 'incluster.postgres-tenants').databases[0]).toMatchObject({ database: 'alpha_staging_main', generation: 1 });
    expect(spec(created, 'incluster.postgres-tenants').databases[0]).not.toHaveProperty('dropping');
    // The other tenant's database entry and Job input are byte-identical throughout.
    for (const changed of [reset, created]) {
      expect(spec(changed, 'incluster.postgres').databases[1]).toEqual(spec(baseline, 'incluster.postgres').databases[1]);
      expect(spec(changed, 'incluster.postgres-tenants').databases[1]).toEqual(spec(baseline, 'incluster.postgres-tenants').databases[1]);
    }
    expect(spec(baseline, 'incluster.postgres').databases[0]).not.toHaveProperty('generation');
    expect(JSON.stringify(compile([main, rights]))).toBe(JSON.stringify(baseline));
    // The reset is recorded in the platform outputs while it runs; a settled generation records only itself.
    const outputs = (plan: ReturnType<typeof compile>) => (plan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document as { services: { postgres: Record<string, unknown> } }).services.postgres;
    expect(outputs(reset).databaseResets).toEqual([{ ...main, generation: 1, resetFromGeneration: 0 }]);
    expect(outputs(created).databaseResets).toEqual([{ ...main, generation: 1 }]);
    expect(outputs(baseline)).not.toHaveProperty('databaseResets');
    expect(outputs(compile([{ ...main, generation: 2, previousGeneration: 2 }, rights])).databaseResets).toEqual([{ ...main, generation: 2 }]);
    expect(() => compile([{ ...main, generation: 1 }, rights])).toThrow(/allowDataReset: true/u);
    expect(() => compile([{ ...main, generation: 3, previousGeneration: 2 }, rights])).toThrow(/allowDataReset: true/u);
    expect(() => compile([{ ...main, generation: 1, previousGeneration: 2, allowDataReset: true }, rights])).toThrow(/never decreases/u);
    expect(() => compile([{ ...main, generation: -1 }, rights])).toThrow(/non-negative integer/u);
    expect(() => compile([{ ...main, generation: 1.5, allowDataReset: true }, rights])).toThrow(/non-negative integer/u);
    expect(() => compile([{ ...main, installation: true, generation: 1, allowDataReset: true }, rights])).toThrow(/installation/u);
  });

  test('Postgres backups: a Pod Identity role scoped to the cluster\'s prefix, and restore from an earlier generation', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    const backup = { bucket: 'backups', schedule: '0 0 3 * * *', retention: '30d', generation: 1 };
    const compile = (override: Record<string, unknown> = {}, buckets = base.buckets) => compileApplicationAwsPlatformPlan({
      ...base,
      buckets,
      inCluster: { ...inCluster, postgres: { chartVersion: '0.29.2', imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.41.1', storageSize: '20Gi', backup: { ...backup, ...override } } },
    });
    const plan = compile();
    const bucket = 'example-platform-backups-123456789012';
    expect(plan.resources.find(({ id }) => id === 'retained.bucket.backups')?.physicalName).toBe(bucket);
    const role = plan.resources.find(({ id }) => id === 'postgres.backup.role');
    expect(role?.lifecycle.tier).toBe('disposable');
    expect(role?.configuration.statements).toEqual([
      { effect: 'Allow', actions: ['s3:PutObject', 's3:GetObject', 's3:DeleteObject'], resources: [`arn:aws:s3:::${bucket}/postgres/platform/*`] },
      { effect: 'Allow', actions: ['s3:ListBucket'], resources: ['output://retained.bucket.backups/bucketArn'], conditions: { StringLikeIfExists: { 's3:prefix': ['postgres/platform', 'postgres/platform/*'] } } },
      {
        effect: 'Allow',
        actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
        resources: ['output://retained.encryption-key/keyArn'],
        conditions: { StringEquals: { 'kms:ViaService': 's3.us-east-1.amazonaws.com', 'kms:EncryptionContext:aws:s3:arn': `arn:aws:s3:::${bucket}` } },
      },
    ]);
    // That prefix only: every S3 object resource is under it, and nothing else in the plan grants S3 or the backups bucket.
    const s3Grants = plan.resources.filter(({ service }) => service === 'iam').flatMap(({ id, configuration }) =>
      ((configuration.statements ?? []) as { actions: string[]; resources: string[] }[]).filter(({ actions }) => actions.some((action) => action.startsWith('s3:'))).map((statement) => ({ id, statement })));
    expect(new Set(s3Grants.map(({ id }) => id))).toEqual(new Set(['postgres.backup.role']));
    for (const { statement } of s3Grants) {
      for (const resource of statement.resources) expect(resource === 'output://retained.bucket.backups/bucketArn' || resource.startsWith(`arn:aws:s3:::${bucket}/postgres/platform/`)).toBe(true);
    }
    expect(plan.resources.find(({ id }) => id === 'postgres.backup.pod-identity')?.configuration).toEqual({
      clusterResourceId: 'cluster', namespace: 'platform-postgres', serviceAccount: 'platform', roleResourceId: 'postgres.backup.role', afterResourceId: 'addon.eks-pod-identity-agent',
    });
    const cnpg = plan.resources.find(({ id }) => id === 'incluster.postgres');
    expect(cnpg?.configuration.afterResourceIds).toEqual(expect.arrayContaining(['incluster.flux', 'postgres.backup.pod-identity']));
    const objectStore = { destinationPath: `s3://${bucket}/postgres/platform`, endpointURL: 'https://s3.us-east-1.amazonaws.com', schedule: '0 0 3 * * *', retention: '30d' };
    expect((cnpg?.configuration.spec as { backup: object }).backup).toEqual({ ...objectStore, serverName: 'platform-g1' });
    // A recreate with restore reads the earlier generation and archives to a new server name in the same store.
    const source = { generation: 3, restoreFromGeneration: 2, restoreFromBackupId: '20261119T083010' };
    const restored = compile(source).resources.find(({ id }) => id === 'incluster.postgres');
    expect((restored?.configuration.spec as { backup: object }).backup).toEqual({ ...objectStore, serverName: 'platform-g3', restoreFromServerName: 'platform-g2', restoreFromBackupId: source.restoreFromBackupId });
    expect(() => compile({ ...source, excludedBackups: [{ generation: 2, backupId: source.restoreFromBackupId }] })).toThrow(/excluded by the platform profile/u);
    expect(() => compile({ generation: 3, restoreFromBackupId: source.restoreFromBackupId })).toThrow(/paired with restoreFromGeneration/u);
    // Volume snapshots add the EKS snapshot-controller add-on (it brings the CRDs) before the cluster, and a second schedule.
    expect(plan.resources.some(({ id }) => id === 'addon.snapshot-controller')).toBe(false);
    const pruning = { keep: 7 };
    const snapshotted = compile({ volumeSnapshots: { schedule: '0 0 1 * * *', ...pruning } });
    expect(snapshotted.resources.find(({ id }) => id === 'addon.snapshot-controller')?.configuration).toMatchObject({ addonName: 'snapshot-controller', afterResourceId: 'cluster.nodegroup.stable' });
    const snapshottedCnpg = snapshotted.resources.find(({ id }) => id === 'incluster.postgres');
    expect(snapshottedCnpg?.configuration.afterResourceIds).toContain('addon.snapshot-controller');
    expect((snapshottedCnpg?.configuration.spec as { backup: object }).backup).toMatchObject({ volumeSnapshots: { className: 'platform-ebs', schedule: '0 0 1 * * *', ...pruning } });
    expect(() => compile({ volumeSnapshots: { schedule: '0 1 * * *', ...pruning } })).toThrow(/six-field cron/u);
    expect(() => compile({ volumeSnapshots: { schedule: '0 0 3 * * *', ...pruning } })).toThrow(/must not share a schedule/u);
    expect(() => compile({ volumeSnapshots: { schedule: '0 0 1 * * *', ...pruning, keep: 1 } })).toThrow(/at least 2/u);
    expect(() => compile({ volumeSnapshots: { schedule: '0 0 1 * * *' } })).toThrow(/at least 2/u);
    // Without backup there is no backup role.
    expect(compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, postgres: { chartVersion: '0.29.2', imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.41.1', storageSize: '20Gi' } } })
      .resources.filter(({ id }) => id.startsWith('postgres.backup'))).toEqual([]);
    expect(() => compile({ restoreFromGeneration: 1 })).toThrow(/earlier generation than 1/u);
    expect(() => compile({ generation: 2, restoreFromGeneration: 3 })).toThrow(/earlier generation than 2/u);
    expect(() => compile({ generation: 0 })).toThrow(/positive integer/u);
    expect(() => compile({ bucket: 'objects-alpha' })).toThrow(/purpose objects, not backups/u);
    expect(() => compile({ bucket: 'missing' })).toThrow(/not a declared retained bucket/u);
    expect(() => compile({ schedule: '0 3 * * *' })).toThrow(/six-field cron/u);
    expect(() => compile({ retention: 'forever' })).toThrow(/retention forever/u);
    // Optional Barman compression is omitted when unset (preserving byte-identical defaults), forwarded when set, and rejects invalid algorithms.
    const defaultBackupSpec = (cnpg?.configuration.spec as { backup: Record<string, unknown> }).backup;
    expect('dataCompression' in defaultBackupSpec).toBe(false);
    expect('walCompression' in defaultBackupSpec).toBe(false);
    const zstdPlan = compile({ dataCompression: 'zstd', walCompression: 'zstd' });
    const zstdCnpg = zstdPlan.resources.find(({ id }) => id === 'incluster.postgres');
    expect((zstdCnpg?.configuration.spec as { backup: object }).backup).toEqual({
      ...objectStore,
      serverName: 'platform-g1',
      dataCompression: 'zstd',
      walCompression: 'zstd',
    });
    const mixedPlan = compile({ dataCompression: 'zstd', walCompression: 'gzip' });
    const mixedCnpg = mixedPlan.resources.find(({ id }) => id === 'incluster.postgres');
    expect((mixedCnpg?.configuration.spec as { backup: object }).backup).toEqual({
      ...objectStore,
      serverName: 'platform-g1',
      dataCompression: 'zstd',
      walCompression: 'gzip',
    });
    expect(() => compile({ dataCompression: 'lz4' as 'gzip' })).toThrow(/dataCompression "lz4" must be 'gzip' or 'zstd'/u);
    expect(() => compile({ walCompression: 'snappy' as 'gzip' })).toThrow(/walCompression "snappy" must be 'gzip' or 'zstd'/u);
  });

  test('postgresClusterSpec defaults Barman compression to gzip, projects zstd, and rejects invalid values', () => {
    const baseProvider = (extraBackup: Record<string, unknown> = {}) => ({
      storage: { size: '10Gi' },
      backup: {
        retentionPolicy: '30d',
        destination: {
          kind: 's3',
          destinationPath: 's3://example-backups/postgres',
          credentialsSecret: { name: 'pg-backup-creds' },
        },
        ...extraBackup,
      },
    });
    const defaultSpec = postgresClusterSpec(baseProvider(), 'app') as {
      backup: { barmanObjectStore: { data: object; wal: object } };
    };
    expect(defaultSpec.backup.barmanObjectStore.data).toEqual({ compression: 'gzip', jobs: 2, immediateCheckpoint: true });
    expect(defaultSpec.backup.barmanObjectStore.wal).toEqual({ compression: 'gzip', maxParallel: 2 });
    const zstdSpec = postgresClusterSpec(baseProvider({ dataCompression: 'zstd', walCompression: 'zstd' }), 'app') as {
      backup: { barmanObjectStore: { data: object; wal: object } };
    };
    expect(zstdSpec.backup.barmanObjectStore.data).toEqual({ compression: 'zstd', jobs: 2, immediateCheckpoint: true });
    expect(zstdSpec.backup.barmanObjectStore.wal).toEqual({ compression: 'zstd', maxParallel: 2 });
    expect(() => postgresClusterSpec(baseProvider({ dataCompression: 'bzip2' }), 'app')).toThrow(/dataCompression "bzip2" must be 'gzip' or 'zstd'/u);
    expect(() => postgresClusterSpec(baseProvider({ walCompression: 'invalid' }), 'app')).toThrow(/walCompression "invalid" must be 'gzip' or 'zstd'/u);
  });

  test('a backups bucket expires noncurrent versions after 30 days by default; other buckets only when set', () => {
    const base = neutralPlatformSpec();
    const bucketConfig = (plan: ApplicationAwsDeploymentPlan, id: string) => plan.resources.find((resource) => resource.id === `retained.bucket.${id}`)?.configuration;
    const plan = compileApplicationAwsPlatformPlan(base);
    expect(bucketConfig(plan, 'backups')).toMatchObject({ versioning: true, noncurrentVersionExpirationDays: 30 });
    expect(bucketConfig(plan, 'objects-alpha')).not.toHaveProperty('noncurrentVersionExpirationDays');
    const set = compileApplicationAwsPlatformPlan({ ...base, buckets: [{ id: 'backups', purpose: 'backups', noncurrentVersionExpirationDays: 7 }, { id: 'objects-alpha', purpose: 'objects', noncurrentVersionExpirationDays: 90 }] });
    expect(bucketConfig(set, 'backups')?.noncurrentVersionExpirationDays).toBe(7);
    expect(bucketConfig(set, 'objects-alpha')?.noncurrentVersionExpirationDays).toBe(90);
    for (const days of [0, 1.5, -3]) {
      expect(() => compileApplicationAwsPlatformPlan({ ...base, buckets: [{ id: 'backups', purpose: 'backups', noncurrentVersionExpirationDays: days }] })).toThrow(/positive whole number of days/u);
    }
  });

  test('apply settings: approval is required, state is outside the plan, and destroy backs Postgres up first', () => {
    const base = neutralInClusterPlatformSpec();
    const plan = compileApplicationAwsPlatformPlan(base);
    expect(applicationAwsPlatformStateLocation(plan)).toEqual({ bucket: 'example-platform-alchemy-state-123456789012-us-east-1-an', prefix: 'archimancy' });
    expect(plan.resources.some(({ physicalName }) => physicalName.includes('alchemy-state'))).toBe(false);
    expect(() => assertApplicationAwsPlatformApplyApproved(base, 'aws-platform', 'deploy')).toThrow(/^PLATFORM_APPLY_NOT_ENABLED: deploy is not enabled for profile aws-platform/u);
    // Only the literal true approves; approval does not change the plan.
    expect(() => assertApplicationAwsPlatformApplyApproved({ ...base, approvedFirstApply: 'yes' as never }, 'aws-platform', 'deploy')).toThrow(/PLATFORM_APPLY_NOT_ENABLED/u);
    expect(() => assertApplicationAwsPlatformApplyApproved({ ...base, approvedFirstApply: true }, 'aws-platform', 'deploy')).not.toThrow();
    expect(compileApplicationAwsPlatformPlan({ ...base, approvedFirstApply: true }).digest).toBe(plan.digest);
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    const postgres = { chartVersion: '0.29.2', imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.41.1', storageSize: '20Gi' };
    const withPostgres = (backup?: { bucket: string; schedule: string; retention: string; generation: number; restoreFromGeneration?: number }) => {
      const spec = { ...base, inCluster: { ...inCluster, postgres: { ...postgres, ...(backup ? { backup } : {}) } } };
      return applicationAwsPlatformFinalBackup(compileApplicationAwsPlatformPlan(spec), spec);
    };
    expect(applicationAwsPlatformFinalBackup(plan, base)).toEqual({ kind: 'none' });
    expect(withPostgres()).toEqual({ kind: 'unconfigured' });
    expect(withPostgres({ bucket: 'backups', schedule: '0 0 3 * * *', retention: '30d', generation: 2, restoreFromGeneration: 1 })).toEqual({
      kind: 'backup', namespace: 'platform-postgres', cluster: 'platform', destination: 's3://example-platform-backups-123456789012/postgres/platform/platform-g2',
    });
  });

  test('inCluster.rivet is strictly additive alongside NATS JetStream, retains its admin token, and publishes services.rivet', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('Expected inCluster fixture');
    const withoutRivet = compileApplicationAwsPlatformPlan(base);
    const withoutOutputs = readApplicationAwsPlatformOutputs(JSON.stringify(resolveFixtureOutputs(
      withoutRivet.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document,
    )));
    expect(withoutOutputs.services.rivet).toBeUndefined();

    const withRivetSpec = {
      ...base,
      inCluster: {
        ...inCluster,
        externalSecrets: { chartVersion: '0.18.0' },
        eventLog: {
          chartVersion: '2.14.0',
          controllerChartVersion: '0.34.0',
          accounts: [{ project: 'guestbook', environments: ['staging'], limits: applicationAwsPlatformEventLogStagingLimits }],
        },
        rivet: {
          replicas: 1,
          storageSize: '10Gi',
          tenants: [
            { product: 'guestbook', environment: 'staging' },
            { product: 'catalog', environment: 'staging', namespace: 'catalog-events', pools: ['actors', 'events'] },
          ],
        },
      },
    };
    const plan = compileApplicationAwsPlatformPlan(withRivetSpec);
    expect(validateApplicationAwsDeploymentPlan(plan).filter(({ severity }) => severity === 'error')).toEqual([]);

    // Retained admin token secret + platform-rivet External Secrets reader + SecretStore confinement.
    const adminSecret = plan.resources.find(({ id }) => id === 'retained.rivet.admin');
    expect(adminSecret).toMatchObject({
      service: 'secrets-manager',
      resourceType: 'retained-generated-secret',
      physicalName: '/example-platform/retained/rivet/admin',
      lifecycle: { tier: 'retained', deletion: 'retain' },
      configuration: { owner: 'rivet', generatedKey: 'token', passwordLength: 48, urlSafe: true, encryptionKeyResourceId: 'retained.encryption-key' },
    });
    const readerRole = plan.resources.find(({ id }) => id === 'secrets.reader.rivet');
    expect(readerRole?.configuration.statements).toEqual(expect.arrayContaining([
      {
        effect: 'Allow',
        actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
        resources: ['output://retained.rivet.admin/secretArn'],
      },
    ]));
    const confinement = plan.resources.find(({ id }) => id === 'incluster.external-secrets-confinement')?.configuration.spec as {
      platformNamespaces: Array<{ namespace: string; roleName: string }>;
    };
    expect(confinement.platformNamespaces).toEqual(expect.arrayContaining([
      expect.objectContaining({ namespace: 'platform-rivet' }),
    ]));

    // Both NATS JetStream and Rivet coexist additively.
    expect(plan.resources.find(({ id }) => id === 'incluster.event-log')).toBeDefined();
    const rivetComposition = plan.resources.find(({ id }) => id === 'incluster.rivet');
    expect(rivetComposition).toMatchObject({
      service: 'typekro',
      resourceType: 'composition',
      configuration: {
        composition: 'rivet-control-plane',
        afterResourceIds: expect.arrayContaining(['incluster.storage-class', 'incluster.platform-secret-stores', 'retained.rivet.admin']),
        spec: {
          namespace: 'platform-rivet',
          service: 'rivet',
          replicas: 1,
          terminationGracePeriodSeconds: 660,
          storage: { size: '10Gi', storageClass: 'gp3' },
          storeName: 'retained',
          tokenSecretName: 'rivet-token',
          credentialsPath: '/example-platform/retained/rivet/admin',
          namespacePools: [
            { namespace: 'default', pools: ['actors', 'events'] },
            { namespace: 'catalog-events', pools: ['actors', 'events'] },
            { namespace: 'guestbook-staging', pools: ['actors', 'events'] },
          ],
          resources: {
            requests: { cpu: '1', memory: '3Gi' },
            limits: { cpu: '3', memory: '4Gi' },
          },
        },
      },
    });

    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(resolveFixtureOutputs(
      plan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document,
    )));
    expect(outputs.services.eventLog.tenants).toHaveLength(1);
    expect(outputs.services.rivet).toEqual({
      namespace: 'platform-rivet',
      service: 'rivet',
      port: 6420,
      pools: ['actors', 'events'],
      credentialsPath: '/example-platform/retained/rivet/admin',
      tenants: [
        {
          product: 'catalog',
          environment: 'staging',
          namespace: 'catalog-events',
          pools: ['actors', 'events'],
          credentialsPath: '/example-platform/retained/rivet/admin',
        },
        {
          product: 'guestbook',
          environment: 'staging',
          namespace: 'guestbook-staging',
          pools: ['actors', 'events'],
          credentialsPath: '/example-platform/retained/rivet/admin',
        },
      ],
    });

    // Rejects missing externalSecrets, reserved default namespace, duplicate tenant namespaces, and unpinned image.
    const { externalSecrets: _omittedExternalSecrets, ...inClusterWithoutExternalSecrets } = inCluster;
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: { ...inClusterWithoutExternalSecrets, rivet: { replicas: 1 } },
    })).toThrow(/needs inCluster\.externalSecrets/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...withRivetSpec,
      inCluster: { ...withRivetSpec.inCluster, rivet: { replicas: 1, tenants: [{ product: 'guestbook', environment: 'staging', namespace: 'default' }] } },
    })).toThrow(/reserved namespace default/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...withRivetSpec,
      inCluster: { ...withRivetSpec.inCluster, rivet: { replicas: 1, image: 'docker.io/rivetdev/engine:latest' } },
    })).toThrow(/pinned tag or digest/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...withRivetSpec,
      inCluster: { ...withRivetSpec.inCluster, rivet: { replicas: 1, storageSize: '500Mi' } },
    })).toThrow(/must be in Gi/u);
    expect(plan.resources.find(({ id }) => id === 'rivet.object-storage.role')).toBeUndefined();
    expect(plan.resources.find(({ id }) => id === 'rivet.object-storage.pod-identity')).toBeUndefined();
  });

  test('inCluster.rivet.resources forwards validated CPU/memory overrides and rejects invalid or inverted quantities', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('Expected inCluster fixture');
    const baseInCluster = { ...inCluster, externalSecrets: { chartVersion: '0.18.0' } };

    const customPlan = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...baseInCluster,
        rivet: {
          replicas: 1,
          resources: {
            requests: { cpu: '500m', memory: '1Gi' },
            limits: { cpu: '2', memory: '4Gi' },
          },
        },
      },
    });
    expect(customPlan.resources.find(({ id }) => id === 'incluster.rivet')).toMatchObject({
      configuration: {
        spec: {
          resources: {
            requests: { cpu: '500m', memory: '1Gi' },
            limits: { cpu: '2', memory: '4Gi' },
          },
        },
      },
    });

    const partialPlan = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...baseInCluster,
        rivet: {
          replicas: 1,
          resources: {
            limits: { memory: '4Gi' },
          },
        },
      },
    });
    expect(partialPlan.resources.find(({ id }) => id === 'incluster.rivet')).toMatchObject({
      configuration: {
        spec: {
          resources: {
            requests: { cpu: '1', memory: '3Gi' },
            limits: { cpu: '3', memory: '4Gi' },
          },
        },
      },
    });

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: { ...baseInCluster, rivet: { replicas: 1, resources: { requests: { cpu: '512Mi' } } } },
    })).toThrow(/positive Kubernetes CPU quantity/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: { ...baseInCluster, rivet: { replicas: 1, resources: { requests: { cpu: '0m' } } } },
    })).toThrow(/positive Kubernetes CPU quantity/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: { ...baseInCluster, rivet: { replicas: 1, resources: { limits: { memory: '200m' } } } },
    })).toThrow(/positive Kubernetes memory quantity/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: { ...baseInCluster, rivet: { replicas: 1, resources: { requests: { memory: '4Gi' }, limits: { memory: '2Gi' } } } },
    })).toThrow(/cannot exceed resources\.limits\.memory/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: { ...baseInCluster, rivet: { replicas: 1, resources: { requests: { cpu: '1500m' }, limits: { cpu: '1' } } } },
    })).toThrow(/cannot exceed resources\.limits\.cpu/u);
  });

  test('inCluster.postgres enables pg_stat_statements declaratively by default and supports single-AZ staging pinning when instances === 1', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('Expected inCluster fixture');
    const postgres = {
      chartVersion: '0.29.2',
      imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
      awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.41.1',
      storageSize: '20Gi',
    };

    const defaultPlan = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: { ...inCluster, postgres },
    });
    expect(defaultPlan.resources.find(({ id }) => id === 'incluster.postgres')).toMatchObject({
      configuration: {
        spec: {
          pgStatStatements: true,
        },
      },
    });

    const primaryZone = base.availabilityZones[0];
    if (!primaryZone) throw new Error('Expected at least one availability zone.');
    const singleZonePlan = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        postgres: {
          ...postgres,
          instances: 1,
          availabilityZone: primaryZone,
        },
      },
    });
    expect(singleZonePlan.resources.find(({ id }) => id === 'incluster.postgres')).toMatchObject({
      configuration: {
        spec: {
          instances: 1,
          availabilityZone: primaryZone,
          pgStatStatements: true,
        },
      },
    });

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        postgres: {
          ...postgres,
          instances: 2,
          availabilityZone: primaryZone,
        },
      },
    })).toThrow(/only permitted when instances === 1/u);

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        postgres: {
          ...postgres,
          instances: 1,
          availabilityZone: 'us-west-2z',
        },
      },
    })).toThrow(/must be one of the platform availabilityZones/u);
  });

  test('inCluster.rivet defaults to three instances on shared S3 and can own a three-zone Karpenter pool off the stable nodes', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('Expected inCluster fixture');
    const objectStorage = { kind: 's3' as const, bucket: 'backups', prefix: 'rivet' };
    const pool = {
      name: 'engine', instanceFamilies: ['m7g', 'r7g'], instanceSizes: ['large', 'xlarge'], cpuLimit: '12',
      availabilityZones: ['us-east-1a', 'us-east-1b', 'us-east-1c'], taint: { key: 'example.com/engine', value: 'true' },
      expireAfter: '720h', disruptionBudgetNodes: '1', terminationGracePeriod: '30m',
    };
    const compile = (rivet: Record<string, unknown>, extra: Record<string, unknown> = {}) => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        externalSecrets: { chartVersion: '0.18.0' },
        karpenterSpotPool: { amiAlias: 'al2023@v20261112' },
        karpenterPools: [pool],
        rivet,
        ...extra,
      },
    });
    // Rivet's file-system object store belongs to one process: more than one instance needs the bucket.
    expect(() => compile({})).toThrow(/Rivet with 3 replicas needs objectStorage/u);
    expect(() => compile({ replicas: 2 })).toThrow(/Rivet with 2 replicas needs objectStorage/u);

    const plan = compile({ objectStorage, placement: { karpenterPool: 'engine' } });
    expect(validateApplicationAwsDeploymentPlan(plan).filter(({ severity }) => severity === 'error')).toEqual([]);
    const spec = plan.resources.find(({ id }) => id === 'incluster.rivet')?.configuration.spec as Record<string, unknown>;
    expect(spec).toMatchObject({
      replicas: 3,
      objectStorage: { kind: 's3', prefix: 'rivet', serviceAccountName: 'rivet' },
      nodeSelector: { 'kubernetes.io/os': 'linux', 'karpenter.sh/nodepool': 'engine' },
      tolerations: [{ key: 'example.com/engine', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
      resources: { requests: { cpu: '1', memory: '3Gi' }, limits: { cpu: '3', memory: '4Gi' } },
    });
    expect(spec.avoidPostgresPrimary).toBeUndefined();
    expect(spec.preferredAvailabilityZone).toBeUndefined();

    // An engine on its own pool never counts against the stable nodes, so one-vCPU stable nodes still plan.
    const small = { ...base.cluster.stableNodeGroup, instanceTypes: ['m7g.medium'] };
    const postgres = { chartVersion: '0.29.2', imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.41.1', storageSize: '20Gi' };
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      cluster: { ...base.cluster, stableNodeGroup: small },
      inCluster: { ...inCluster, externalSecrets: { chartVersion: '0.18.0' }, karpenterSpotPool: { amiAlias: 'al2023@v20261112' }, karpenterPools: [pool], postgres,
        rivet: { objectStorage, placement: { karpenterPool: 'engine' }, resources: { requests: { cpu: '2', memory: '6Gi' }, limits: { memory: '7Gi' } } } },
    })).not.toThrow();

    expect(() => compile({ objectStorage, placement: { karpenterPool: 'missing' } }))
      .toThrow(/Karpenter pool "missing", which is not declared in inCluster\.karpenterPools/u);

    // The pool's lifetime, budget and drain bound reach its NodePool.
    expect(plan.resources.find(({ id }) => id === 'incluster.karpenter-pool.engine')?.configuration.spec)
      .toMatchObject({ expireAfter: '720h', disruptionBudgetNodes: '1', terminationGracePeriod: '30m' });
    // Expiry drains past PodDisruptionBudgets unless the pool bounds its drains, so the engine's pool must, for at
    // least the engine's own termination grace.
    const withPool = (engine: typeof pool | Omit<typeof pool, 'terminationGracePeriod'>) => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster, externalSecrets: { chartVersion: '0.18.0' }, karpenterSpotPool: { amiAlias: 'al2023@v20261112' },
        karpenterPools: [engine], rivet: { objectStorage, placement: { karpenterPool: 'engine' } },
      },
    });
    const { terminationGracePeriod: _bound, ...unbounded } = pool;
    expect(() => withPool(unbounded)).toThrow(/terminationGracePeriod of at least the engine's 660s termination grace/u);
    expect(() => withPool({ ...pool, terminationGracePeriod: '10m' })).toThrow(/at least the engine's 660s/u);
    expect(() => withPool({ ...pool, terminationGracePeriod: '11m' })).not.toThrow();
    expect(() => withPool({ ...pool, terminationGracePeriod: 'soon' })).toThrow(/terminationGracePeriod must be a duration/u);
    expect(() => withPool({ ...pool, expireAfter: '30d' })).toThrow(/expireAfter must be a duration/u);
    expect(() => withPool({ ...pool, disruptionBudgetNodes: '0' })).toThrow(/disruptionBudgetNodes/u);
    expect(() => withPool({ ...pool, expireAfter: 'Never', disruptionBudgetNodes: '34%' })).not.toThrow();
  });

  test('inCluster.rivet.placement "prefer-stable" keeps stable tolerations, prefers stable nodes, and omits hard nodeSelector', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('Expected inCluster fixture');
    const taint = base.cluster.stableNodeGroup.taint;
    const compileWithPlacement = (placement: 'stable' | 'prefer-stable') => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        externalSecrets: { chartVersion: '0.18.0' },
        rivet: {
          replicas: 3,
          objectStorage: { kind: 's3' as const, bucket: 'backups', prefix: 'rivet' },
          placement,
        },
      },
    });

    const preferredPlan = compileWithPlacement('prefer-stable');
    expect(validateApplicationAwsDeploymentPlan(preferredPlan).filter(({ severity }) => severity === 'error')).toEqual([]);
    const preferredSpec = preferredPlan.resources.find(({ id }) => id === 'incluster.rivet')?.configuration.spec;
    expect(preferredSpec).toMatchObject({
      replicas: 3,
      nodeSelector: { 'kubernetes.io/os': 'linux' },
      preferredNodeSelector: { [taint.key]: taint.value },
      tolerations: [{ key: taint.key, operator: 'Equal', value: taint.value, effect: 'NoSchedule' }],
    });
    expect((preferredSpec as { nodeSelector?: Record<string, string> })?.nodeSelector?.[taint.key]).toBeUndefined();

    const hardStablePlan = compileWithPlacement('stable');
    const hardStableSpec = hardStablePlan.resources.find(({ id }) => id === 'incluster.rivet')?.configuration.spec;
    expect(hardStableSpec).toMatchObject({
      replicas: 3,
      nodeSelector: { 'kubernetes.io/os': 'linux', [taint.key]: taint.value },
      tolerations: [{ key: taint.key, operator: 'Equal', value: taint.value, effect: 'NoSchedule' }],
    });
    expect((hardStableSpec as { preferredNodeSelector?: Record<string, string> })?.preferredNodeSelector).toBeUndefined();
  });

  test('inCluster.rivet.objectStorage opt-in wires retained S3 bucket via EKS Pod Identity with prefix-scoped IAM + KMS and zero static keys', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('Expected inCluster fixture');
    const s3Kind: 's3' = 's3';
    const withRivetS3Spec = {
      ...base,
      inCluster: {
        ...inCluster,
        externalSecrets: { chartVersion: '0.18.0' },
        rivet: {
          storageSize: '10Gi',
          pools: ['actors', 'events', 'workflows'],
          objectStorage: { kind: s3Kind, bucket: 'backups', prefix: 'rivet/control-plane' },
          tenants: [{ product: 'guestbook', environment: 'staging' }],
        },
      },
    };
    const plan = compileApplicationAwsPlatformPlan(withRivetS3Spec);
    expect(validateApplicationAwsDeploymentPlan(plan).filter(({ severity }) => severity === 'error')).toEqual([]);

    const role = plan.resources.find(({ id }) => id === 'rivet.object-storage.role');
    expect(role).toMatchObject({
      service: 'iam',
      resourceType: 'role',
      lifecycle: { tier: 'disposable' },
      configuration: {
        assumeService: 'pods.eks.amazonaws.com',
        assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
        statements: [
          {
            effect: 'Allow',
            actions: ['s3:PutObject', 's3:GetObject', 's3:DeleteObject', 's3:AbortMultipartUpload', 's3:ListMultipartUploadParts'],
            resources: ['arn:aws:s3:::example-platform-backups-123456789012/rivet/control-plane/*'],
          },
          {
            effect: 'Allow',
            actions: ['s3:ListBucket'],
            resources: ['output://retained.bucket.backups/bucketArn'],
            conditions: { StringLikeIfExists: { 's3:prefix': ['rivet/control-plane', 'rivet/control-plane/*'] } },
          },
          {
            effect: 'Allow',
            actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
            resources: ['output://retained.encryption-key/keyArn'],
            conditions: {
              StringEquals: {
                'kms:ViaService': 's3.us-east-1.amazonaws.com',
                'kms:EncryptionContext:aws:s3:arn': 'arn:aws:s3:::example-platform-backups-123456789012',
              },
            },
          },
        ],
      },
    });

    const association = plan.resources.find(({ id }) => id === 'rivet.object-storage.pod-identity');
    expect(association).toMatchObject({
      service: 'eks',
      resourceType: 'pod-identity-association',
      lifecycle: { tier: 'disposable' },
      configuration: {
        clusterResourceId: 'cluster',
        namespace: 'platform-rivet',
        serviceAccount: 'rivet',
        roleResourceId: 'rivet.object-storage.role',
        afterResourceId: 'addon.eks-pod-identity-agent',
      },
    });

    const rivetComposition = plan.resources.find(({ id }) => id === 'incluster.rivet');
    expect(rivetComposition).toMatchObject({
      configuration: {
        composition: 'rivet-control-plane',
        afterResourceIds: expect.arrayContaining(['rivet.object-storage.pod-identity']),
        spec: {
          objectStorage: {
            kind: 's3',
            bucket: 'example-platform-backups-123456789012',
            region: 'us-east-1',
            prefix: 'rivet/control-plane',
            serviceAccountName: 'rivet',
          },
        },
      },
    });

    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(resolveFixtureOutputs(
      plan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document,
    )));
    expect(outputs.services.rivet?.objectStorage).toEqual({
      kind: 's3',
      bucket: 'example-platform-backups-123456789012',
      region: 'us-east-1',
      prefix: 'rivet/control-plane',
    });

    // Rejects undeclared buckets, traversal prefixes, and static AWS credential fields.
    expect(() => compileApplicationAwsPlatformPlan({
      ...withRivetS3Spec,
      inCluster: { ...withRivetS3Spec.inCluster, rivet: { objectStorage: { kind: 's3', bucket: 'missing-bucket' } } },
    })).toThrow(/not declared in retained buckets/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...withRivetS3Spec,
      inCluster: { ...withRivetS3Spec.inCluster, rivet: { objectStorage: { kind: 's3', bucket: 'backups', prefix: '/leading' } } },
    })).toThrow(/relative S3 key prefix/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...withRivetS3Spec,
      inCluster: {
        ...withRivetS3Spec.inCluster,
        rivet: {
          objectStorage: Object.assign({ kind: s3Kind, bucket: 'backups' }, { accessKeyId: 'AKIAIOSFODNN7EXAMPLE' }),
        },
      },
    })).toThrow(/forbids static credential field/u);
  });

  test('supports declarative cluster.podIdentityAssociations and single-AZ/spot-only node pool pinning while keeping the VPC multi-AZ', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('Expected inCluster fixture');
    const roleArn = 'arn:aws:iam::123456789012:role/example-workload-agent';
    const plan = compileApplicationAwsPlatformPlan({
      ...base,
      cluster: {
        ...base.cluster,
        stableNodeGroup: {
          ...base.cluster.stableNodeGroup,
          minSize: 2,
          desiredSize: 2,
          maxSize: 2,
          availabilityZones: ['us-east-1a'],
        },
        podIdentityAssociations: [{
          namespace: 'guestbook-staging',
          serviceAccount: 'worker-runtime',
          roleArn,
          adoptExisting: true,
        }],
      },
      inCluster: {
        ...inCluster,
        karpenterSpotPool: {
          amiAlias: 'al2023@v20261112',
          chartVersion: '1.15.2',
          availabilityZones: ['us-east-1a'],
          capacityTypes: ['spot'],
        },
        karpenterPools: [{
          name: 'batch',
          instanceFamilies: ['m7g'],
          instanceSizes: ['xlarge'],
          cpuLimit: '8',
          availabilityZones: ['us-east-1a'],
        }],
      },
    });
    expect(validateApplicationAwsDeploymentPlan(plan).filter(({ severity }) => severity === 'error')).toEqual([]);

    // VPC remains multi-AZ across all 3 private subnets, while the stable nodegroup is pinned to us-east-1a.
    const eksCluster = plan.resources.find(({ id }) => id === 'cluster');
    expect(eksCluster?.configuration.subnetResourceIds).toEqual([
      'foundation.subnet.private.1',
      'foundation.subnet.private.2',
      'foundation.subnet.private.3',
    ]);
    const stableNodegroup = plan.resources.find(({ id }) => id === 'cluster.nodegroup.stable');
    expect(stableNodegroup?.configuration.subnetResourceIds).toEqual(['foundation.subnet.private.1']);

    // Karpenter spot pool & custom pool receive pinned AZ subset + spot-only capacityTypes.
    const spotPool = plan.resources.find(({ id }) => id === 'incluster.karpenter-spot-pool');
    expect(spotPool?.configuration.spec).toMatchObject({
      zones: ['us-east-1a'],
      capacityTypes: ['spot'],
    });
    const customPool = plan.resources.find(({ id }) => id === 'incluster.karpenter-pool.batch');
    expect(customPool?.configuration.spec).toMatchObject({
      zones: ['us-east-1a'],
    });

    // Cluster Pod Identity association is emitted after addon.eks-pod-identity-agent with literal roleArn + adoptExisting.
    const podId = plan.resources.find(({ id }) => id.startsWith('cluster.pod-identity.'));
    expect(podId).toMatchObject({
      service: 'eks',
      resourceType: 'pod-identity-association',
      lifecycle: { tier: 'disposable' },
      configuration: {
        clusterResourceId: 'cluster',
        namespace: 'guestbook-staging',
        serviceAccount: 'worker-runtime',
        roleArn,
        afterResourceId: 'addon.eks-pod-identity-agent',
        adoptExisting: true,
      },
    });

    // Refuses duplicate (namespace, serviceAccount), invalid roleArn, and unknown AZs.
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      cluster: {
        ...base.cluster,
        podIdentityAssociations: [
          { namespace: 'guestbook-staging', serviceAccount: 'worker-runtime', roleArn },
          { namespace: 'guestbook-staging', serviceAccount: 'worker-runtime', roleArn },
        ],
      },
    })).toThrow(/Duplicate EKS Pod Identity association/u);

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      cluster: {
        ...base.cluster,
        podIdentityAssociations: [
          { namespace: 'guestbook-staging', serviceAccount: 'worker-runtime', roleArn: 'not-an-arn' },
        ],
      },
    })).toThrow(/must be an IAM role ARN/u);

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      cluster: {
        ...base.cluster,
        stableNodeGroup: { ...base.cluster.stableNodeGroup, availabilityZones: ['us-west-2z'] },
      },
    })).toThrow(/must be one of the platform availabilityZones/u);
  });

  test('provisions platform-managed EKS Pod Identity IAM roles with least-privilege inline policies and validates role declarations', () => {
    const base = neutralPlatformSpec();
    const plan = compileApplicationAwsPlatformPlan({
      ...base,
      cluster: {
        ...base.cluster,
        podIdentityAssociations: [{
          namespace: 'guestbook-staging',
          serviceAccount: 'agent-runtime',
          role: {
            nameSuffix: 'guestbook-agent',
            statements: [{
              effect: 'Allow',
              actions: ['sts:GetWebIdentityToken'],
              resources: ['*'],
              conditions: {
                'ForAllValues:StringEquals': {
                  'sts:IdentityTokenAudience': ['https://api.example.invalid'],
                },
                Null: { 'sts:IdentityTokenAudience': 'false' },
                NumericLessThanEquals: { 'sts:DurationSeconds': 900 },
              },
            }],
          },
        }, {
          namespace: 'guestbook-staging',
          serviceAccount: 'identity-only-runtime',
          role: {
            nameSuffix: 'guestbook-identity-only',
          },
        }, {
          namespace: 'guestbook-staging',
          serviceAccount: 'metrics-runtime',
          role: {
            nameSuffix: 'guestbook-metrics',
            managedPolicyArns: ['arn:aws:iam::aws:policy/CloudWatchReadOnlyAccess'],
          },
          adoptExisting: true,
        }],
      },
    });
    expect(validateApplicationAwsDeploymentPlan(plan).filter(({ severity }) => severity === 'error')).toEqual([]);

    const agentRole = plan.resources.find(
      ({ service, resourceType, physicalName }) => service === 'iam' && resourceType === 'role' && physicalName === `${base.name}-guestbook-agent`,
    );
    expect(agentRole).toBeDefined();
    expect(agentRole?.id).toMatch(/^cluster\.pod-identity\.[a-f0-9]{10}\.role$/u);
    expect(agentRole?.lifecycle.tier).toBe('disposable');
    expect(agentRole?.configuration).toEqual({
      assumeService: 'pods.eks.amazonaws.com',
      assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
      statements: [{
        effect: 'Allow',
        actions: ['sts:GetWebIdentityToken'],
        resources: ['*'],
        conditions: {
          'ForAllValues:StringEquals': {
            'sts:IdentityTokenAudience': ['https://api.example.invalid'],
          },
          Null: { 'sts:IdentityTokenAudience': 'false' },
          NumericLessThanEquals: { 'sts:DurationSeconds': 900 },
        },
      }],
    });

    const agentAssoc = plan.resources.find(
      ({ service, resourceType, configuration }) => service === 'eks'
        && resourceType === 'pod-identity-association'
        && configuration.serviceAccount === 'agent-runtime',
    );
    expect(agentAssoc).toMatchObject({
      service: 'eks',
      resourceType: 'pod-identity-association',
      lifecycle: { tier: 'disposable' },
      configuration: {
        clusterResourceId: 'cluster',
        namespace: 'guestbook-staging',
        serviceAccount: 'agent-runtime',
        roleResourceId: agentRole?.id,
        afterResourceId: 'addon.eks-pod-identity-agent',
      },
    });
    expect(agentAssoc?.configuration.roleArn).toBeUndefined();

    // Zero-statement identity-only role omits statements and managedPolicyArns.
    const identityOnlyRole = plan.resources.find(
      ({ service, resourceType, physicalName }) => service === 'iam' && resourceType === 'role' && physicalName === `${base.name}-guestbook-identity-only`,
    );
    expect(identityOnlyRole?.configuration).toEqual({
      assumeService: 'pods.eks.amazonaws.com',
      assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
    });

    // Managed-policy role wires managedPolicyArns + adoptExisting on the association.
    const metricsRole = plan.resources.find(
      ({ service, resourceType, physicalName }) => service === 'iam' && resourceType === 'role' && physicalName === `${base.name}-guestbook-metrics`,
    );
    expect(metricsRole?.configuration).toEqual({
      assumeService: 'pods.eks.amazonaws.com',
      assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
      managedPolicyArns: ['arn:aws:iam::aws:policy/CloudWatchReadOnlyAccess'],
    });
    const metricsAssoc = plan.resources.find(
      ({ service, resourceType, configuration }) => service === 'eks'
        && resourceType === 'pod-identity-association'
        && configuration.serviceAccount === 'metrics-runtime',
    );
    expect(metricsAssoc?.configuration).toMatchObject({
      roleResourceId: metricsRole?.id,
      adoptExisting: true,
    });

    // Protected DNS guard still rejects Route 53 writes declared on inline Pod Identity roles at compile time.
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      cluster: {
        ...base.cluster,
        podIdentityAssociations: [{
          namespace: 'guestbook-staging',
          serviceAccount: 'dns-writer',
          role: {
            nameSuffix: 'guestbook-dns-writer',
            statements: [{ effect: 'Allow', actions: ['route53:ChangeResourceRecordSets'], resources: ['*'] }],
          },
        }],
      },
    })).toThrow(/AWS_PROTECTED_DNS_WRITE/u);

    // Rejects invalid nameSuffix, duplicate roleName, empty actions/resources, invalid managedPolicyArn, and both/neither roleArn+role.
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      cluster: {
        ...base.cluster,
        podIdentityAssociations: [{
          namespace: 'guestbook-staging',
          serviceAccount: 'agent-runtime',
          role: { nameSuffix: 'Invalid_Role' },
        }],
      },
    })).toThrow(/must be a lowercase DNS label/u);

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      cluster: {
        ...base.cluster,
        podIdentityAssociations: [
          { namespace: 'guestbook-staging', serviceAccount: 'agent-a', role: { nameSuffix: 'shared-name' } },
          { namespace: 'guestbook-staging', serviceAccount: 'agent-b', role: { nameSuffix: 'shared-name' } },
        ],
      },
    })).toThrow(/Duplicate EKS Pod Identity role name/u);

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      cluster: {
        ...base.cluster,
        podIdentityAssociations: [{
          namespace: 'guestbook-staging',
          serviceAccount: 'agent-runtime',
          role: { nameSuffix: 'empty-actions', statements: [{ actions: [], resources: ['*'] }] },
        }],
      },
    })).toThrow(/must declare at least one IAM action/u);

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      cluster: {
        ...base.cluster,
        podIdentityAssociations: [{
          namespace: 'guestbook-staging',
          serviceAccount: 'agent-runtime',
          role: { nameSuffix: 'bad-policy', managedPolicyArns: ['not-a-policy-arn'] },
        }],
      },
    })).toThrow(/must be an IAM policy ARN/u);

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      cluster: {
        ...base.cluster,
        // Intentionally invalid runtime input to prove mutual exclusion is enforced.
        podIdentityAssociations: [{
          namespace: 'guestbook-staging',
          serviceAccount: 'agent-runtime',
          roleArn: 'arn:aws:iam::123456789012:role/demo-existing',
          role: { nameSuffix: 'demo-inline' },
        } as unknown as NonNullable<typeof base.cluster.podIdentityAssociations>[number]],
      },
    })).toThrow(/must specify exactly one of roleArn or role/u);
  });

  test('pins workflowEngine and rivet to a primary availability zone with WAL/queue tuning defaults without altering multi-AZ CNPG replica topology', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('Expected inCluster fixture');
    const postgres = {
      chartVersion: '0.23.2',
      imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
      awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.24.0',
      instances: 2,
      storageSize: '20Gi',
    };
    const workflowEngine = {
      chartVersion: '0.13.3',
      serverVersion: 'v0.94.10',
      keysetImage: 'ghcr.io/hatchet-dev/hatchet/hatchet-lite:v0.94.10',
      adminEmail: 'workflows@example.test',
      availabilityZone: 'us-east-1a',
    };
    const plan = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        postgres,
        externalSecrets: { chartVersion: '2.15.0' },
        workflowEngine,
        rivet: { replicas: 1, availabilityZone: 'us-east-1a' },
      },
    });

    // Multi-AZ CNPG topology stays completely untouched (instances === 2, no availabilityZone pin).
    const cnpgResource = plan.resources.find(({ id }) => id === 'incluster.postgres');
    expect(cnpgResource?.configuration.spec).toMatchObject({ instances: 2 });
    expect((cnpgResource?.configuration.spec as Record<string, unknown>).availabilityZone).toBeUndefined();

    // Workflow engine pins both hatchet-engine and hatchet-api to us-east-1a and applies WAL/queue tuning defaults.
    const engineResource = plan.resources.find(({ id }) => id === 'incluster.workflow-engine');
    expect(engineResource?.configuration.spec).toMatchObject({
      nodeSelector: {
        'kubernetes.io/os': 'linux',
        'topology.kubernetes.io/zone': 'us-east-1a',
      },
      sharedEnv: {
        SERVER_LIMITS_DEFAULT_TENANT_RETENTION_PERIOD: '168h',
        SERVER_LIMITS_CORE_PARTITION_RETENTION: '168h',
        SERVER_LIMITS_OLAP_PARTITION_RETENTION: '168h',
        SERVER_FLUSH_ITEMS_THRESHOLD: '100',
        SERVER_FLUSH_PERIOD_MILLISECONDS: '250',
        SCHEDULER_CONCURRENCY_POLLING_MIN_INTERVAL: '1s',
        SCHEDULER_CONCURRENCY_POLLING_MAX_INTERVAL: '10s',
        SERVER_OPERATIONS_POLL_INTERVAL: '5',
        DATABASE_MAX_CONNS: '20',
        DATABASE_MIN_CONNS: '2',
      },
    });

    // Rivet StatefulSet pins to us-east-1a too (explicit hard pin suppresses soft preferredAvailabilityZone).
    const rivetResource = plan.resources.find(({ id }) => id === 'incluster.rivet');
    expect(rivetResource?.configuration.spec).toMatchObject({
      nodeSelector: {
        'kubernetes.io/os': 'linux',
        'topology.kubernetes.io/zone': 'us-east-1a',
      },
    });
    expect((rivetResource?.configuration.spec as Record<string, unknown>).preferredAvailabilityZone).toBeUndefined();

    // Unpinned single-replica Rivet derives a soft preferredAvailabilityZone from the primary workload zone.
    const softRivetPlan = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        postgres,
        externalSecrets: { chartVersion: '2.15.0' },
        workflowEngine,
        rivet: { replicas: 1 },
      },
    });
    const softRivetResource = softRivetPlan.resources.find(({ id }) => id === 'incluster.rivet');
    expect(softRivetResource?.configuration.spec).toMatchObject({
      nodeSelector: { 'kubernetes.io/os': 'linux' },
      preferredAvailabilityZone: 'us-east-1a',
    });

    // Invalid zones or tuning quantities fail closed.
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: { ...inCluster, postgres, externalSecrets: { chartVersion: '2.15.0' }, workflowEngine: { ...workflowEngine, availabilityZone: 'us-west-2a' } },
    })).toThrow(/Workflow engine availabilityZone/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: { ...inCluster, postgres, externalSecrets: { chartVersion: '2.15.0' }, rivet: { replicas: 1, availabilityZone: 'us-west-2a' } },
    })).toThrow(/Rivet availabilityZone/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: { ...inCluster, postgres, externalSecrets: { chartVersion: '2.15.0' }, workflowEngine: { ...workflowEngine, retention: '0h' } },
    })).toThrow(/Workflow engine retention/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: { ...inCluster, postgres, externalSecrets: { chartVersion: '2.15.0' }, workflowEngine: { ...workflowEngine, bufferFlushInterval: 'bad' } },
    })).toThrow(/Workflow engine bufferFlushInterval/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: { ...inCluster, postgres, externalSecrets: { chartVersion: '2.15.0' }, workflowEngine: { ...workflowEngine, schedulerPollingMinInterval: '0s' } },
    })).toThrow(/Workflow engine schedulerPollingMinInterval/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: { ...inCluster, postgres, externalSecrets: { chartVersion: '2.15.0' }, workflowEngine: { ...workflowEngine, operationsPollIntervalSeconds: 0 } },
    })).toThrow(/Workflow engine operationsPollIntervalSeconds/u);
  });

  test('profile-driven cost posture pins Karpenter spot pool, Hatchet, and Rivet to the primary DB AZ off CNPG primary nodes and installs metrics-server by default', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('Expected inCluster fixture');
    const postgres = {
      chartVersion: '0.23.2',
      imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
      awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.33.1',
      storageSize: '20Gi',
    };
    const workflowEngine = {
      chartVersion: '0.13.3',
      serverVersion: 'v0.94.10',
      keysetImage: 'ghcr.io/hatchet-dev/hatchet/hatchet-lite:v0.94.10',
      adminEmail: 'ops@example.test',
    };

    // Staging-only platform automatically resolves to cost posture.
    const stagingOnlyPlan = compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        postgres,
        externalSecrets: { chartVersion: '2.15.0' },
        karpenterSpotPool: { amiAlias: 'al2023@v20261112' },
        workflowEngine,
        rivet: { replicas: 1 },
      },
    });
    const stagingOutputs = stagingOnlyPlan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document as {
      platform: { posture: string };
      services: { postgres: { primaryAvailabilityZone: string }; metricsServer: { namespace: string; enabled: boolean } };
      storage: { volumeUsageAlarmThresholdPercent: number; monitoredVolumes: Array<Record<string, unknown>> };
    };
    expect(stagingOutputs.platform.posture).toBe('cost');
    expect(stagingOutputs.services.postgres.primaryAvailabilityZone).toBe('us-east-1a');
    expect(stagingOutputs.services.metricsServer).toEqual({ namespace: 'kube-system', enabled: true });
    expect(stagingOutputs.storage).toEqual({
      volumeUsageAlarmThresholdPercent: 80,
      monitoredVolumes: [
        { service: 'postgres', namespace: 'platform-postgres', workload: 'platform', claimPrefix: 'platform', alarmThresholdPercent: 80 },
        { service: 'rivet', namespace: 'platform-rivet', workload: 'rivet', claimPrefix: 'data-rivet', alarmThresholdPercent: 80 },
      ],
    });
    const validatedStagingOutputs = readApplicationAwsPlatformOutputs(JSON.stringify(resolveFixtureOutputs(stagingOutputs)));
    expect(validatedStagingOutputs.storage?.volumeUsageAlarmThresholdPercent).toBe(80);

    // Spot pool pins to primary AZ in cost posture; Hatchet and Rivet prefer primary AZ softly
    // (never hard-pinning topology.kubernetes.io/zone in nodeSelector unless explicitly configured)
    // with CNPG primary anti-affinity and retained stable toleration.
    expect(stagingOnlyPlan.resources.find(({ id }) => id === 'incluster.karpenter-spot-pool')?.configuration.spec).toMatchObject({
      zones: ['us-east-1a'],
    });
    expect(stagingOnlyPlan.resources.find(({ id }) => id === 'incluster.workflow-engine')?.configuration.spec).toMatchObject({
      tolerations: [{ key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' }],
      nodeSelector: { 'kubernetes.io/os': 'linux' },
      preferredAvailabilityZone: 'us-east-1a',
      avoidPostgresPrimary: true,
    });
    expect((stagingOnlyPlan.resources.find(({ id }) => id === 'incluster.workflow-engine')?.configuration.spec as Record<string, unknown>).nodeSelector)
      .not.toHaveProperty('topology.kubernetes.io/zone');
    // Single-replica Rivet in cost posture defaults to 50Gi storage, prefers the primary AZ
    // softly (never hard-pinning a StatefulSet zone unless explicitly configured), avoids CNPG
    // primary, and keeps stable node toleration so an existing PVC bound in another AZ remains schedulable.
    expect(stagingOnlyPlan.resources.find(({ id }) => id === 'incluster.rivet')?.configuration.spec).toMatchObject({
      storage: { size: '50Gi', storageClass: 'gp3' },
      tolerations: [{ key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' }],
      nodeSelector: { 'kubernetes.io/os': 'linux' },
      preferredAvailabilityZone: 'us-east-1a',
      avoidPostgresPrimary: true,
    });
    expect((stagingOnlyPlan.resources.find(({ id }) => id === 'incluster.rivet')?.configuration.spec as Record<string, unknown>).nodeSelector)
      .not.toHaveProperty('topology.kubernetes.io/zone');
    expect(stagingOnlyPlan.resources.find(({ id }) => id === 'incluster.metrics-server')).toBeDefined();

    // Multi-environment platform with production resolves to availability posture: multi-AZ spot pool, stable Hatchet/Rivet, optional metricsServer opt-out.
    const productionPlan = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        metricsServer: false,
        postgres,
        externalSecrets: { chartVersion: '2.15.0' },
        karpenterSpotPool: { amiAlias: 'al2023@v20261112' },
        workflowEngine,
        rivet: { replicas: 1 },
      },
    });
    const prodOutputs = productionPlan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document as {
      platform: { posture: string };
      services: { metricsServer: { namespace: string; enabled: boolean } };
    };
    expect(prodOutputs.platform.posture).toBe('availability');
    expect(prodOutputs.services.metricsServer).toEqual({ namespace: 'kube-system', enabled: false });
    expect(productionPlan.resources.find(({ id }) => id === 'incluster.metrics-server')).toBeUndefined();
    expect(productionPlan.resources.find(({ id }) => id === 'incluster.karpenter-spot-pool')?.configuration.spec).toMatchObject({
      zones: ['us-east-1a', 'us-east-1b', 'us-east-1c'],
    });
    expect(productionPlan.resources.find(({ id }) => id === 'incluster.workflow-engine')?.configuration.spec).toMatchObject({
      nodeSelector: { 'kubernetes.io/os': 'linux', 'archimancy.com/capacity-class': 'stable' },
    });
    expect(productionPlan.resources.find(({ id }) => id === 'incluster.rivet')?.configuration.spec).toMatchObject({
      nodeSelector: { 'kubernetes.io/os': 'linux', 'archimancy.com/capacity-class': 'stable' },
    });
  });

  test('plans retained KMS-encrypted AWS S3 Tables buckets and publishes them in retained.tableBuckets', () => {
    const base = neutralPlatformSpec();
    const specWithTables = {
      ...base,
      tableBuckets: [
        { id: 'history' },
        { id: 'audit', name: 'neutral-audit-tables' },
      ],
    };
    const plan = compileApplicationAwsPlatformPlan(specWithTables);

    const historyBucket = plan.resources.find(({ id }) => id === 'retained.table-bucket.history');
    const auditBucket = plan.resources.find(({ id }) => id === 'retained.table-bucket.audit');
    expect(historyBucket).toMatchObject({
      service: 's3tables',
      resourceType: 'table-bucket',
      physicalName: `${base.name}-history-${base.accountId}`,
      lifecycle: {
        ownership: 'shared',
        deletion: 'retain',
        adoption: 'createOrAdoptExact',
        tier: 'retained',
      },
      configuration: {
        encryptionKeyResourceId: 'retained.encryption-key',
        forceDestroy: false,
      },
    });
    expect(historyBucket?.outputs.map(({ name }) => name)).toEqual(['tableBucketName', 'tableBucketArn']);
    expect(auditBucket?.physicalName).toBe('neutral-audit-tables');

    const kmsKey = plan.resources.find(({ id }) => id === 'retained.encryption-key');
    expect(kmsKey?.configuration.policy).toEqual({
      Version: '2012-10-17',
      Statement: [
        {
          Sid: 'EnableAccountRootIAM',
          Effect: 'Allow',
          Principal: { AWS: `arn:aws:iam::${base.accountId}:root` },
          Action: ['kms:*'],
          Resource: '*',
        },
        {
          Sid: 'EnableS3TablesMaintenanceKeyUsage',
          Effect: 'Allow',
          Principal: { Service: 'maintenance.s3tables.amazonaws.com' },
          Action: ['kms:GenerateDataKey', 'kms:Decrypt'],
          Resource: '*',
          Condition: {
            StringLike: {
              'kms:EncryptionContext:aws:s3:arn': [
                `arn:aws:s3tables:${base.region}:${base.accountId}:bucket/${base.name}-history-${base.accountId}`,
                `arn:aws:s3tables:${base.region}:${base.accountId}:bucket/${base.name}-history-${base.accountId}/*`,
                `arn:aws:s3tables:${base.region}:${base.accountId}:bucket/neutral-audit-tables`,
                `arn:aws:s3tables:${base.region}:${base.accountId}:bucket/neutral-audit-tables/*`,
              ],
            },
          },
        },
      ],
    });
    const baseKey = compileApplicationAwsPlatformPlan(base).resources.find(({ id }) => id === 'retained.encryption-key');
    expect(baseKey?.configuration.policy).toBeUndefined();

    const outputsDoc = plan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document as {
      retained: { tableBuckets?: Array<{ id: string; name: string; arn: string }> };
    };
    expect(outputsDoc.retained.tableBuckets).toEqual([
      {
        id: 'history',
        name: 'output://retained.table-bucket.history/tableBucketName',
        arn: 'output://retained.table-bucket.history/tableBucketArn',
      },
      {
        id: 'audit',
        name: 'output://retained.table-bucket.audit/tableBucketName',
        arn: 'output://retained.table-bucket.audit/tableBucketArn',
      },
    ]);

    const summary = renderApplicationAwsPlatformPlanSummary(plan, specWithTables, 'staging');
    expect(summary).toContain('s3tables/table-bucket  retained.table-bucket.history');
    expect(summary).toContain('2 S3 Tables buckets');

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      tableBuckets: [{ id: 'history' }, { id: 'history' }],
    })).toThrow('declared twice');
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      tableBuckets: [{ id: 'bad', name: 'Invalid_Upper' }],
    })).toThrow('must be 3-63 lowercase letters, digits, or hyphens');
  });

  test('plans declarative S3 bucket lifecycleRules and S3 Tables unreferencedFileRemoval maintenance', () => {
    const base = neutralPlatformSpec();
    const spec = {
      ...base,
      buckets: [
        ...base.buckets.filter(({ id }) => id !== 'objects'),
        {
          id: 'objects',
          purpose: 'objects' as const,
          noncurrentVersionExpirationDays: 14,
          lifecycleRules: [
            {
              id: 'expire-staging-raw',
              prefix: 'staging/raw-payloads/',
              expireAfterDays: 7,
              abortIncompleteMultipartUploadDays: 3,
            },
            {
              id: 'expire-temp-uploads',
              prefix: 'staging/tmp/',
              expireAfterDays: 1,
            },
          ],
        },
      ],
      tableBuckets: [
        {
          id: 'history',
          unreferencedFileRemoval: { unreferencedDays: 3, noncurrentDays: 7 },
        },
      ],
    };
    const plan = compileApplicationAwsPlatformPlan(spec);

    const objectsBucket = plan.resources.find(({ id }) => id === 'retained.bucket.objects');
    expect(objectsBucket?.configuration).toMatchObject({
      purpose: 'objects',
      noncurrentVersionExpirationDays: 14,
      lifecycleRules: [
        {
          id: 'expire-staging-raw',
          prefix: 'staging/raw-payloads/',
          expireAfterDays: 7,
          abortIncompleteMultipartUploadDays: 3,
        },
        {
          id: 'expire-temp-uploads',
          prefix: 'staging/tmp/',
          expireAfterDays: 1,
        },
      ],
    });

    const tableBucket = plan.resources.find(({ id }) => id === 'retained.table-bucket.history');
    expect(tableBucket?.configuration).toMatchObject({
      encryptionKeyResourceId: 'retained.encryption-key',
      forceDestroy: false,
      unreferencedFileRemoval: { unreferencedDays: 3, noncurrentDays: 7 },
    });

    const summary = renderApplicationAwsPlatformPlanSummary(plan, spec, 'staging');
    expect(summary).toContain('2 lifecycle expiration rules');
    expect(summary).toContain('unreferenced files removed after 3d + 7d');

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      buckets: [{
        id: 'objects',
        purpose: 'objects',
        lifecycleRules: [{ id: 'dup', expireAfterDays: 7 }, { id: 'dup', expireAfterDays: 14 }],
      }],
    })).toThrow('twice');
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      buckets: [{
        id: 'objects',
        purpose: 'objects',
        lifecycleRules: [{ id: 'archimancy-expire-noncurrent-versions', expireAfterDays: 7 }],
      }],
    })).toThrow('reserved');
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      buckets: [{
        id: 'objects',
        purpose: 'objects',
        lifecycleRules: [{ id: 'bad-prefix', prefix: '/leading-slash/', expireAfterDays: 7 }],
      }],
    })).toThrow('expireAfterDays');
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      tableBuckets: [{ id: 'history', unreferencedFileRemoval: { unreferencedDays: 0, noncurrentDays: 7 } }],
    })).toThrow('unreferencedDays');
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      tableBuckets: [{ id: 'history', unreferencedFileRemoval: { unreferencedDays: 3, noncurrentDays: 0 } }],
    })).toThrow('noncurrentDays');
  });

  test('publishes additive alchemyState metadata in platform.outputs-document and stays backward compatible when omitted', () => {
    const plan = compileApplicationAwsPlatformPlan(neutralPlatformSpec());
    const rawDoc = plan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document;
    const resolved = resolveFixtureOutputs(rawDoc) as Record<string, unknown>;
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(resolved));
    expect(outputs.alchemyState).toEqual({
      bucket: 'example-platform-alchemy-state-123456789012-us-east-1-an',
      region: 'us-east-1',
      prefix: 'archimancy',
      productPrefixTemplate: 'products/{product}/{environment}',
      kmsKeyArn: outputs.retained.encryptionKeyArn,
    });
    expect(serializeApplicationAwsPlatformOutputs(outputs)).toBe(JSON.stringify(outputs));

    // Older platform outputs documents without alchemyState remain 100% valid.
    const { alchemyState: _omitted, ...legacy } = resolved;
    expect(readApplicationAwsPlatformOutputs(JSON.stringify(legacy)).alchemyState).toBeUndefined();

    // Malformed alchemyState metadata is refused by validation.
    expect(validateApplicationAwsPlatformOutputs({
      ...resolved,
      alchemyState: { bucket: 'BAD_BUCKET', region: 'us-east-1', prefix: 'archimancy', productPrefixTemplate: 'products/{product}/{environment}' },
    })).toEqual(expect.arrayContaining([expect.stringContaining('alchemyState')]));
    expect(validateApplicationAwsPlatformOutputs({
      ...resolved,
      alchemyState: { bucket: 'example-platform-alchemy-state-123456789012-us-east-1-an', region: 'us-east-1', prefix: 'archimancy', productPrefixTemplate: 'products/missing-placeholders' },
    })).toEqual(expect.arrayContaining([expect.stringContaining('alchemyState')]));
  });

  test('defaults EKS control-plane logging by posture, allows explicit overrides, and updates the cost summary', () => {
    const costSpec = { ...neutralPlatformSpec(), posture: 'cost' as const };
    const costPlan = compileApplicationAwsPlatformPlan(costSpec);
    const costCluster = costPlan.resources.find(({ id }) => id === 'cluster');
    expect(costCluster?.configuration.logging).toEqual(['authenticator']);
    const costEstimate = estimateApplicationAwsPlatformMonthlyCost(costPlan, costSpec);
    expect(costEstimate).toEqual(expect.arrayContaining([
      expect.objectContaining({ item: 'CloudWatch control-plane logs (authenticator)', runningAllMonth: 2 }),
    ]));

    const haSpec = { ...neutralPlatformSpec(), posture: 'availability' as const };
    const haPlan = compileApplicationAwsPlatformPlan(haSpec);
    const haCluster = haPlan.resources.find(({ id }) => id === 'cluster');
    expect(haCluster?.configuration.logging).toEqual(['api', 'audit', 'authenticator']);
    const haEstimate = estimateApplicationAwsPlatformMonthlyCost(haPlan, haSpec);
    expect(haEstimate).toEqual(expect.arrayContaining([
      expect.objectContaining({ item: 'CloudWatch control-plane logs (api, audit, authenticator)', runningAllMonth: 70 }),
    ]));

    const customSpec = {
      ...costSpec,
      cluster: { ...costSpec.cluster, logging: ['authenticator', 'scheduler'] as const },
    };
    const customPlan = compileApplicationAwsPlatformPlan(customSpec);
    expect(customPlan.resources.find(({ id }) => id === 'cluster')?.configuration.logging).toEqual(['authenticator', 'scheduler']);

    const disabledSpec = {
      ...costSpec,
      cluster: { ...costSpec.cluster, logging: [] as const },
    };
    const disabledPlan = compileApplicationAwsPlatformPlan(disabledSpec);
    expect(disabledPlan.resources.find(({ id }) => id === 'cluster')?.configuration.logging).toEqual([]);
    expect(estimateApplicationAwsPlatformMonthlyCost(disabledPlan, disabledSpec).some(({ item }) => item.startsWith('CloudWatch control-plane logs'))).toBe(false);

    expect(() => compileApplicationAwsPlatformPlan({
      ...costSpec,
      cluster: { ...costSpec.cluster, logging: ['authenticator', 'authenticator'] as const },
    })).toThrow('duplicate');
    expect(() => compileApplicationAwsPlatformPlan({
      ...costSpec,
      cluster: { ...costSpec.cluster, logging: ['unknown' as never] },
    })).toThrow('is not supported');
  });

  test('supports optional SSE-S3 bucket encryption while preserving KMS decryption for pre-existing objects', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('Expected inCluster fixture');
    const withBucketsSpec = {
      ...base,
      buckets: [
        ...base.buckets,
        { id: 'rivet', purpose: 'objects' as const },
      ],
      inCluster: {
        ...inCluster,
        externalSecrets: { chartVersion: '0.18.0' },
        postgres: {
          chartVersion: '0.29.2',
          imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
          awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.41.1',
          storageSize: '20Gi',
          backup: { bucket: 'backups', schedule: '0 0 3 * * *', retention: '30d', generation: 1 },
        },
        rivet: {
          storageSize: '20Gi',
          pools: ['actors', 'events', 'workflows'],
          objectStorage: { kind: 's3' as const, bucket: 'rivet', prefix: 'rivet' },
          tenants: [{ product: 'guestbook', environment: 'staging' }],
        },
      },
    };
    const defaultPlan = compileApplicationAwsPlatformPlan(withBucketsSpec);
    const defaultRivetBucket = defaultPlan.resources.find(({ id }) => id === 'retained.bucket.rivet');
    expect(defaultRivetBucket?.configuration.encryptionKeyResourceId).toBe('retained.encryption-key');
    const defaultRivetRole = defaultPlan.resources.find(({ id }) => id === 'rivet.object-storage.role');
    expect(defaultRivetRole?.configuration.statements).toEqual(expect.arrayContaining([
      expect.objectContaining({
        actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
        resources: ['output://retained.encryption-key/keyArn'],
      }),
    ]));

    const s3EncryptedSpec = {
      ...withBucketsSpec,
      buckets: withBucketsSpec.buckets.map((bucket) => (
        bucket.id === 'rivet' || bucket.id === 'backups'
          ? { ...bucket, encryption: 's3' as const }
          : bucket
      )),
    };
    const s3Plan = compileApplicationAwsPlatformPlan(s3EncryptedSpec);
    expect(validateApplicationAwsDeploymentPlan(s3Plan).filter(({ severity }) => severity === 'error')).toEqual([]);

    const s3RivetBucket = s3Plan.resources.find(({ id }) => id === 'retained.bucket.rivet');
    expect(s3RivetBucket?.configuration.encryptionKeyResourceId).toBeUndefined();
    const s3BackupBucket = s3Plan.resources.find(({ id }) => id === 'retained.bucket.backups');
    expect(s3BackupBucket?.configuration.encryptionKeyResourceId).toBeUndefined();

    const s3RivetRole = s3Plan.resources.find(({ id }) => id === 'rivet.object-storage.role');
    expect(s3RivetRole?.configuration.statements).toEqual(expect.arrayContaining([
      expect.objectContaining({
        actions: ['kms:Decrypt'],
        resources: ['output://retained.encryption-key/keyArn'],
      }),
    ]));
    expect(JSON.stringify(s3RivetRole?.configuration.statements)).not.toContain('kms:GenerateDataKey');

    const s3BackupRole = s3Plan.resources.find(({ id }) => id === 'postgres.backup.role');
    expect(s3BackupRole?.configuration.statements).toEqual(expect.arrayContaining([
      expect.objectContaining({
        actions: ['kms:Decrypt'],
        resources: ['output://retained.encryption-key/keyArn'],
      }),
    ]));
    expect(JSON.stringify(s3BackupRole?.configuration.statements)).not.toContain('kms:GenerateDataKey');

    expect(() => compileApplicationAwsPlatformPlan({
      ...withBucketsSpec,
      buckets: withBucketsSpec.buckets.map((bucket) => (
        bucket.id === 'rivet'
          ? { ...bucket, encryption: 'invalid' as never }
          : bucket
      )),
    })).toThrow("must be 'kms' or 's3'");
  });
  test('forwards Rivet logDirectory and autoProvisionPartitions overrides and rejects unsafe values', () => {
    const base = neutralInClusterPlatformSpec();
    if (!base.inCluster) throw new Error('fixture in-cluster block missing');
    const inCluster = {
      ...base.inCluster,
      externalSecrets: { chartVersion: '2.15.0' },
      storage: { className: 'gp3', reclaimPolicy: 'Retain' as const },
    };
    const withRivet = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        rivet: {
          replicas: 1,
          logDirectory: '/var/lib/rivet/fs',
          autoProvisionPartitions: 8,
        },
      },
    });
    const rivet = withRivet.resources.find(({ id }) => id === 'incluster.rivet');
    expect(rivet?.configuration.spec).toMatchObject({
      logDirectory: '/var/lib/rivet/fs',
      autoProvisionPartitions: 8,
    });
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: { ...inCluster, rivet: { replicas: 1, logDirectory: '/tmp/other' } },
    })).toThrow(/logDirectory/u);
    for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => compileApplicationAwsPlatformPlan({
        ...base,
        inCluster: { ...inCluster, rivet: { replicas: 1, autoProvisionPartitions: invalid } },
      })).toThrow(/autoProvisionPartitions/u);
    }
    const withHighPartitionCount = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: { ...inCluster, rivet: { replicas: 1, autoProvisionPartitions: 128 } },
    });
    expect(withHighPartitionCount.resources.find(({ id }) => id === 'incluster.rivet')?.configuration.spec).toMatchObject({
      autoProvisionPartitions: 128,
    });

    const withDisabledAutoProvisionAndBalancing = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        rivet: {
          replicas: 1,
          autoProvisionPartitions: false,
          balancingEnabled: false,
        },
      },
    });
    expect(withDisabledAutoProvisionAndBalancing.resources.find(({ id }) => id === 'incluster.rivet')?.configuration.spec).toMatchObject({
      autoProvisionPartitions: false,
      balancingEnabled: false,
    });
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        rivet: { replicas: 1, balancingEnabled: 'false' as unknown as boolean },
      },
    })).toThrow(/balancingEnabled/u);

    // Bucket versioning defaults to true and supports explicit versioning: false.
    const bucketId = base.buckets[0]?.id ?? 'backups';
    const defaultBuckets = compileApplicationAwsPlatformPlan(base);
    expect(defaultBuckets.resources.find(({ id }) => id === `retained.bucket.${bucketId}`)?.configuration.versioning).toBe(true);
    const unversionedPlan = compileApplicationAwsPlatformPlan({
      ...base,
      buckets: base.buckets.map((bucket) =>
        bucket.id === bucketId ? { ...bucket, versioning: false } : bucket,
      ),
    });
    expect(unversionedPlan.resources.find(({ id }) => id === `retained.bucket.${bucketId}`)?.configuration.versioning).toBe(false);
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      buckets: base.buckets.map((bucket) =>
        bucket.id === bucketId ? { ...bucket, versioning: 'no' as unknown as boolean } : bucket,
      ),
    })).toThrow(/versioning must be a boolean/u);
  });

  test('pins the NAT instance and its ENI to network.nat.availabilityZone when specified', () => {
    const base = neutralPlatformSpec();
    const defaultPlan = compileApplicationAwsPlatformPlan(base);
    expect(defaultPlan.resources.find(({ id }) => id === 'foundation.nat.interface')?.configuration.subnetResourceId).toBe('foundation.subnet.public.1');
    expect(defaultPlan.resources.find(({ id }) => id === 'foundation.nat.group')?.configuration.subnetResourceIds).toEqual(['foundation.subnet.public.1']);

    const pinnedZone = base.availabilityZones[1];
    if (!pinnedZone) throw new Error('fixture availabilityZones[1] missing');
    const pinnedPlan = compileApplicationAwsPlatformPlan({
      ...base,
      network: { ...base.network, nat: { ...base.network.nat, availabilityZone: pinnedZone } },
    });
    expect(pinnedPlan.resources.find(({ id }) => id === 'foundation.nat.interface')?.configuration.subnetResourceId).toBe('foundation.subnet.public.2');
    expect(pinnedPlan.resources.find(({ id }) => id === 'foundation.nat.group')?.configuration.subnetResourceIds).toEqual(['foundation.subnet.public.2']);
    expect(pinnedPlan.resources.find(({ id }) => id === 'foundation.nat.group')?.configuration.natInterfaceResourceId).toBe('foundation.nat.interface');
    const natRoleStatements = pinnedPlan.resources.find(({ id }) => id === 'foundation.nat.role')?.configuration.statements as Array<Record<string, unknown>>;
    expect(natRoleStatements).toContainEqual({
      effect: 'Allow',
      actions: ['ec2:AttachNetworkInterface'],
      resources: [`arn:aws:ec2:${base.region}:${base.accountId}:network-interface/*`],
      conditions: {
        StringEquals: {
          'aws:ResourceTag/archimancy.com/application': base.name,
          'aws:ResourceTag/archimancy.com/environment': 'platform',
          'aws:ResourceTag/archimancy.com/resource-id': 'foundation.nat.interface',
        },
      },
    });

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      network: { ...base.network, nat: { ...base.network.nat, availabilityZone: 'us-west-2z' } },
    })).toThrow(/NAT_AVAILABILITY_ZONE_INVALID/u);
  });

  test('forwards optional envoyGateway replicas and resources and rejects replicas < 1', () => {
    const base = neutralInClusterPlatformSpec();
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    const withGateway = (extra: Record<string, unknown>) => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        envoyGateway: { version: 'v1.10.0', ...extra },
      },
    });

    const defaultPlan = withGateway({});
    const defaultSpec = defaultPlan.resources.find(({ id }) => id === 'incluster.envoy-gateway')?.configuration.spec as Record<string, unknown>;
    expect(defaultSpec).not.toHaveProperty('replicas');
    expect(defaultSpec).not.toHaveProperty('resources');

    const sizedPlan = withGateway({
      replicas: 1,
      resources: { requests: { cpu: '25m', memory: '128Mi' }, limits: { memory: '512Mi' } },
    });
    const sizedSpec = sizedPlan.resources.find(({ id }) => id === 'incluster.envoy-gateway')?.configuration.spec as Record<string, unknown>;
    expect(sizedSpec).toMatchObject({
      replicas: 1,
      resources: { requests: { cpu: '25m', memory: '128Mi' }, limits: { memory: '512Mi' } },
    });

    expect(() => withGateway({ replicas: 0 })).toThrow(/ENVOY_GATEWAY_REPLICAS_INVALID/u);
  });

  test('inCluster.postgres.secretStore ssm-parameter-store moves role and tenant installation credentials to Standard-tier SSM SecureString', () => {
    const base = neutralInClusterPlatformSpec();
    if (!base.inCluster) throw new Error('fixture in-cluster block missing');
    const ssmPlatform = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...base.inCluster,
        externalSecrets: { chartVersion: '2.15.0' },
        postgres: {
          chartVersion: '0.29.2',
          imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
          awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.28.0',
          storageSize: '20Gi',
          secretStore: 'ssm-parameter-store',
          databases: [
            { product: 'alpha', environment: 'staging', id: 'main' },
            { product: 'alpha', environment: 'staging', id: 'kratos', installation: true },
            { product: 'alpha', environment: 'staging', id: 'hydra', installation: true },
          ],
        },
      },
    });
    const roleCreds = ssmPlatform.resources.filter((resource) => resource.id.startsWith('retained.postgres.'));
    expect(roleCreds.length).toBeGreaterThanOrEqual(2);
    expect(roleCreds.every((resource) => resource.service === 'ssm' && resource.resourceType === 'retained-generated-secret')).toBe(true);

    // typecast: plan resource configuration statements are inspected structurally in test assertions.
    const readerStatements = ssmPlatform.resources.find(({ id }) => id === 'secrets.reader.postgres')?.configuration.statements as readonly { actions: string[] }[];
    expect(readerStatements.some((stmt) => stmt.actions.some((action) => action.startsWith('secretsmanager:')))).toBe(false);
    expect(readerStatements.some((stmt) => stmt.actions.includes('ssm:GetParameter'))).toBe(true);

    // typecast: plan resource configuration statements are inspected structurally in test assertions.
    const setupStatements = ssmPlatform.resources.find(({ id }) => id === 'postgres.tenant-setup.role')?.configuration.statements as readonly { actions: string[]; resources: string[] }[];
    expect(setupStatements.some((stmt) => stmt.actions.includes('ssm:PutParameter')
      && stmt.resources.some((resource) => resource.endsWith('/alpha/staging/postgres/installations/kratos')))).toBe(true);
    expect(setupStatements.some((stmt) => stmt.actions.includes('secretsmanager:CreateSecret'))).toBe(false);
    expect(setupStatements).toContainEqual({
      effect: 'Allow',
      actions: ['kms:Encrypt', 'kms:GenerateDataKey', 'kms:Decrypt'],
      resources: ['output://retained.encryption-key/keyArn'],
      conditions: { StringEquals: { 'kms:ViaService': `ssm.${base.region}.amazonaws.com` } },
    });

    // typecast: plan composition spec is inspected structurally in test assertions.
    const secretStoresSpec = ssmPlatform.resources.find(({ id }) => id === 'incluster.platform-secret-stores')?.configuration.spec as { stores: { namespace: string; storeName: string; service?: string }[] };
    expect(secretStoresSpec.stores).toContainEqual(expect.objectContaining({
      namespace: 'platform-postgres',
      storeName: 'retained-ssm',
      service: 'ParameterStore',
    }));

    // typecast: emitted platform outputs document shape is inspected structurally in test assertions.
    const outputsDoc = ssmPlatform.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document as { services: { postgres: { secretStore?: string } } };
    expect(outputsDoc.services.postgres.secretStore).toBe('ssm-parameter-store');

    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        externalSecrets: { chartVersion: '2.15.0' },
        postgres: {
          chartVersion: '0.29.2',
          imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
          awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.28.0',
          storageSize: '20Gi',
          // typecast: intentionally passes an invalid secretStore string to assert runtime rejection.
          secretStore: 'invalid' as 'ssm-parameter-store',
        },
      },
    })).toThrow(/PLATFORM_POSTGRES_SECRET_STORE_INVALID/u);
  });

  test('propagates optional iamPermissionsBoundaryArn to every emitted IAM role and rejects invalid ARNs', () => {
    const base = neutralInClusterPlatformSpec();
    const withoutBoundary = compileApplicationAwsPlatformPlan(base);
    const baseRoles = withoutBoundary.resources.filter((entry) => entry.service === 'iam' && entry.resourceType === 'role');
    expect(baseRoles.length).toBeGreaterThan(0);
    for (const role of baseRoles) {
      expect(role.configuration).not.toHaveProperty('permissionsBoundary');
    }

    const boundaryArn = 'arn:aws:iam::123456789012:policy/boundaries/platform-boundary';
    const withBoundary = compileApplicationAwsPlatformPlan({
      ...base,
      iamPermissionsBoundaryArn: boundaryArn,
    });
    const boundedRoles = withBoundary.resources.filter((entry) => entry.service === 'iam' && entry.resourceType === 'role');
    expect(boundedRoles.length).toBe(baseRoles.length);
    for (const role of boundedRoles) {
      expect(role.configuration.permissionsBoundary).toBe(boundaryArn);
    }

    for (const validPartitionArn of [
      'arn:aws-cn:iam::123456789012:policy/app-boundary',
      'arn:aws-us-gov:iam::123456789012:policy/team/app-boundary',
      'arn:aws:iam::aws:policy/PowerUserAccess',
      'arn:aws-us-gov:iam::aws:policy/ReadOnlyAccess',
    ]) {
      const plan = compileApplicationAwsPlatformPlan({ ...base, iamPermissionsBoundaryArn: validPartitionArn });
      expect(plan.resources.find((entry) => entry.id === 'cluster.role')?.configuration.permissionsBoundary).toBe(validPartitionArn);
    }

    for (const invalidArn of [
      '',
      '   ',
      'arn:aws:iam::123456789012:role/not-a-policy',
      'arn:aws:iam::123456789012:policy/',
      'arn:aws:iam::123456789012:policy/trailing/',
      'arn:aws:iam::123456789012:policy/double//slash',
      'arn:aws:iam::12345:policy/short-account',
      'arn:aws:iam::aws123:policy/Bad',
      'arn:aws:iam::123456789012:policy/has space',
      // typecast: intentionally passes a non-string value to assert runtime rejection.
      42 as unknown as string,
    ]) {
      expect(() => compileApplicationAwsPlatformPlan({
        ...base,
        iamPermissionsBoundaryArn: invalidArn,
      })).toThrow(/AWS_IAM_PERMISSIONS_BOUNDARY_INVALID/u);
    }
  });

  test('supports declarative Rivet cold-store knobs and ECR protectedMaxImages overrides', () => {
    const base = neutralInClusterPlatformSpec();
    if (!base.inCluster) throw new Error('fixture in-cluster block missing');
    const inCluster = {
      ...base.inCluster,
      externalSecrets: { chartVersion: '2.15.0' },
      storage: { className: 'gp3', reclaimPolicy: 'Retain' as const },
    };
    const baseline = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        rivet: {
          replicas: 1,
          storageSize: '20Gi',
        },
      },
    });
    const baseRivetSpec = baseline.resources.find((entry) => entry.id === 'incluster.rivet')?.configuration.spec as Record<string, unknown>;
    expect(baseRivetSpec).not.toHaveProperty('diskCacheBytes');
    expect(baseRivetSpec).not.toHaveProperty('memtableFlushThrottleMs');
    expect(baseRivetSpec).not.toHaveProperty('maxBackgroundColdReads');
    expect(baseRivetSpec).not.toHaveProperty('maxColdReads');
    expect(baseRivetSpec).not.toHaveProperty('blockCacheBytes');
    expect(baseRivetSpec).not.toHaveProperty('metaCacheBytes');
    const baseRepo = baseline.resources.find((entry) => entry.id === 'retained.repository.alpha.web');
    expect((baseRepo?.configuration.lifecyclePolicy as { protectedMaxImages?: number })?.protectedMaxImages).toBe(1000);

    const tuned = compileApplicationAwsPlatformPlan({
      ...base,
      ecrLifecyclePolicy: { protectedMaxImages: 50 },
      inCluster: {
        ...inCluster,
        rivet: {
          replicas: 1,
          storageSize: '20Gi',
          diskCacheBytes: 0,
          memtableFlushThrottleMs: 120_000,
          maxBackgroundColdReads: 64,
          maxColdReads: 256,
          blockCacheBytes: 3 * 1024 * 1024 * 1024,
          metaCacheBytes: 512 * 1024 * 1024,
        },
      },
    });
    const tunedRivetSpec = tuned.resources.find((entry) => entry.id === 'incluster.rivet')?.configuration.spec as Record<string, unknown>;
    expect(tunedRivetSpec.diskCacheBytes).toBe(0);
    expect(tunedRivetSpec.memtableFlushThrottleMs).toBe(120_000);
    expect(tunedRivetSpec.maxBackgroundColdReads).toBe(64);
    expect(tunedRivetSpec.maxColdReads).toBe(256);
    expect(tunedRivetSpec.blockCacheBytes).toBe(3 * 1024 * 1024 * 1024);
    expect(tunedRivetSpec.metaCacheBytes).toBe(512 * 1024 * 1024);
    const tunedRepos = tuned.resources.filter((entry) => entry.service === 'ecr' && entry.resourceType === 'repository');
    expect(tunedRepos.length).toBeGreaterThan(0);
    for (const repo of tunedRepos) {
      expect((repo.configuration.lifecyclePolicy as { protectedMaxImages?: number })?.protectedMaxImages).toBe(50);
    }

    for (const badDiskCache of [-1, 1.5, Number.NaN]) {
      expect(() => compileApplicationAwsPlatformPlan({
        ...base,
        inCluster: { ...inCluster, rivet: { replicas: 1, diskCacheBytes: badDiskCache } },
      })).toThrow(/diskCacheBytes/u);
    }
    for (const badThrottle of [0, -100, 1.5, Number.NaN]) {
      expect(() => compileApplicationAwsPlatformPlan({
        ...base,
        inCluster: { ...inCluster, rivet: { replicas: 1, memtableFlushThrottleMs: badThrottle } },
      })).toThrow(/memtableFlushThrottleMs/u);
    }
    for (const badColdReads of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1e25]) {
      expect(() => compileApplicationAwsPlatformPlan({
        ...base,
        inCluster: { ...inCluster, rivet: { replicas: 1, maxBackgroundColdReads: badColdReads } },
      })).toThrow(/maxBackgroundColdReads/u);
    }
    for (const badMaxColdReads of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1e25, 4_294_967_296]) {
      expect(() => compileApplicationAwsPlatformPlan({
        ...base,
        inCluster: { ...inCluster, rivet: { replicas: 1, maxColdReads: badMaxColdReads } },
      })).toThrow(/maxColdReads/u);
    }
    for (const badCacheBytes of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1e25]) {
      expect(() => compileApplicationAwsPlatformPlan({
        ...base,
        inCluster: { ...inCluster, rivet: { replicas: 1, blockCacheBytes: badCacheBytes } },
      })).toThrow(/blockCacheBytes/u);
      expect(() => compileApplicationAwsPlatformPlan({
        ...base,
        inCluster: { ...inCluster, rivet: { replicas: 1, metaCacheBytes: badCacheBytes } },
      })).toThrow(/metaCacheBytes/u);
    }
    for (const badMaxImages of [0, -1, 10_001, 2.5, Number.NaN]) {
      expect(() => compileApplicationAwsPlatformPlan({
        ...base,
        ecrLifecyclePolicy: { protectedMaxImages: badMaxImages },
      })).toThrow(/protectedMaxImages/u);
    }
  });

  test('supports opt-in publicGateway on split-horizon clusters and externalDns gateway-tlsroute + extraDnsZones', () => {
    const base = neutralInClusterPlatformSpec();
    if (!base.inCluster) throw new Error('fixture in-cluster block missing');
    const inCluster = {
      ...base.inCluster,
      externalSecrets: { chartVersion: '2.15.0' },
      storage: { className: 'gp3', reclaimPolicy: 'Retain' as const },
    };

    // Opt-in publicGateway: true on a split-horizon-only platform provisions Gateway/public with TLS passthrough listeners.
    const splitWithPublicGateway = compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          publicGateway: true,
          tlsPassthroughListeners: [{ gateway: 'public', name: 'broker-tls', port: 8443 }],
        },
        externalDns: {
          ...inCluster.externalDns,
          sources: ['gateway-httproute', 'gateway-tlsroute', 'service'],
          extraDnsZones: [
            { domain: 'edge.example.org', hostedZoneId: 'Z0123456789ABC' },
          ],
        },
      },
    });

    const envoySpec = splitWithPublicGateway.resources.find((entry) => entry.id === 'incluster.envoy-gateway')?.configuration.spec as {
      gateways: Array<{ name: string; tlsPassthroughListeners?: Array<{ name: string; port: number; allowedNamespaces: string }> }>;
    };
    expect(envoySpec.gateways.map((gw) => gw.name)).toEqual(['internal', 'public']);
    expect(envoySpec.gateways.find((gw) => gw.name === 'public')?.tlsPassthroughListeners).toEqual([
      { name: 'broker-tls', port: 8443, allowedNamespaces: 'All' },
    ]);

    // External zone reference emits zero Alchemy mutations and participates in protected DNS + IAM checks.
    const externalZone = splitWithPublicGateway.resources.find((entry) => entry.id === 'external.zone.edge.example.org');
    expect(externalZone).toMatchObject({
      service: 'route53',
      resourceType: 'hosted-zone-reference',
      physicalName: 'edge.example.org',
      lifecycle: { ownership: 'external', deletion: 'none', adoption: 'externalOnly' },
      configuration: { zoneName: 'edge.example.org', hostedZoneId: 'Z0123456789ABC' },
    });

    const externalDnsSpec = splitWithPublicGateway.resources.find((entry) => entry.id === 'incluster.external-dns')?.configuration.spec as {
      sources: string[];
      zones: Array<{ name: string; hostedZoneId: string }>;
    };
    expect(externalDnsSpec.sources).toEqual(['gateway-httproute', 'gateway-tlsroute', 'service']);
    expect(externalDnsSpec.zones).toEqual(expect.arrayContaining([
      { name: 'edge.example.org', hostedZoneId: 'output://external.zone.edge.example.org/hostedZoneId' },
    ]));

    const externalDnsRoleStatements = splitWithPublicGateway.resources.find((entry) => entry.id === 'dns.external-dns.role')?.configuration.statements as Array<{
      actions: string[];
      resources: string[];
    }>;
    const changeStatement = externalDnsRoleStatements.find((statement) =>
      statement.actions.includes('route53:ChangeResourceRecordSets'));
    expect(changeStatement?.resources).toContain('output://external.zone.edge.example.org/hostedZoneArn');

    // Validation: invalid externalDns.sources and extraDnsZones fail closed with EXTERNAL_DNS_CONFIG_INVALID.
    for (const badSources of [[], [''], ['gateway httproute'], ['gateway-tlsroute', 'gateway-tlsroute']]) {
      expect(() => compileApplicationAwsPlatformPlan({
        ...base,
        inCluster: { ...inCluster, externalDns: { ...inCluster.externalDns, sources: badSources } },
      })).toThrow(/EXTERNAL_DNS_CONFIG_INVALID/u);
    }
    for (const badZones of [
      [{ domain: base.parentDomain, hostedZoneId: 'Z0123456789ABC' }],
      [{ domain: 'prod.example.test', hostedZoneId: 'Z0123456789ABC' }],
      [{ domain: 'not-a-domain', hostedZoneId: 'Z0123456789ABC' }],
      [{ domain: 'edge.example.org', hostedZoneId: 'z0123456789abc' }],
      [{ domain: 'edge.example.org', hostedZoneId: 'BAD' }],
      [
        { domain: 'edge.example.org', hostedZoneId: 'Z0123456789ABC' },
        { domain: 'edge.example.org', hostedZoneId: 'Z0123456789DEF' },
      ],
      [
        { domain: 'edge1.example.org', hostedZoneId: 'Z0123456789ABC' },
        { domain: 'edge2.example.org', hostedZoneId: 'Z0123456789ABC' },
      ],
    ]) {
      expect(() => compileApplicationAwsPlatformPlan({
        ...base,
        inCluster: { ...inCluster, externalDns: { ...inCluster.externalDns, extraDnsZones: badZones } },
      })).toThrow(/EXTERNAL_DNS_CONFIG_INVALID/u);
    }
  });

  test('validates and forwards optional karpenterSpotPool.kubelet registryPullQPS and registryBurst for AL2023 only', () => {
    const base = neutralInClusterPlatformSpec();
    if (!base.inCluster) throw new Error('fixture in-cluster block missing');
    const inCluster = {
      ...base.inCluster,
      externalSecrets: { chartVersion: '2.15.0' },
      storage: { className: 'gp3', reclaimPolicy: 'Retain' as const },
    };

    const defaultPlan = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: { ...inCluster, karpenterSpotPool: { amiAlias: 'al2023@v20261112' } },
    });
    expect(defaultPlan.resources.find(({ id }) => id === 'incluster.karpenter-spot-pool')?.configuration.spec).not.toHaveProperty('kubelet');

    const withRegistryLimits = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        karpenterSpotPool: {
          amiAlias: 'al2023@v20261112',
          kubelet: { registryPullQPS: 20, registryBurst: 40 },
        },
      },
    });
    expect(withRegistryLimits.resources.find(({ id }) => id === 'incluster.karpenter-spot-pool')?.configuration.spec).toMatchObject({
      kubelet: { registryPullQPS: 20, registryBurst: 40 },
    });

    const equalBurst = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        karpenterSpotPool: {
          amiAlias: 'al2023@v20261112',
          kubelet: { registryPullQPS: 10, registryBurst: 10 },
        },
      },
    });
    expect(equalBurst.resources.find(({ id }) => id === 'incluster.karpenter-spot-pool')?.configuration.spec).toMatchObject({
      kubelet: { registryPullQPS: 10, registryBurst: 10 },
    });

    for (const badValue of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => compileApplicationAwsPlatformPlan({
        ...base,
        inCluster: {
          ...inCluster,
          karpenterSpotPool: {
            amiAlias: 'al2023@v20261112',
            kubelet: { registryPullQPS: badValue },
          },
        },
      })).toThrow(/registryPullQPS.*positive integer/u);
      expect(() => compileApplicationAwsPlatformPlan({
        ...base,
        inCluster: {
          ...inCluster,
          karpenterSpotPool: {
            amiAlias: 'al2023@v20261112',
            kubelet: { registryBurst: badValue },
          },
        },
      })).toThrow(/registryBurst.*positive integer/u);
    }

    const qpsOnlyWithinDefaultBurst = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        karpenterSpotPool: {
          amiAlias: 'al2023@v20261112',
          kubelet: { registryPullQPS: 10 },
        },
      },
    });
    const qpsOnlySpec = qpsOnlyWithinDefaultBurst.resources.find(({ id }) => id === 'incluster.karpenter-spot-pool')?.configuration.spec;
    expect(qpsOnlySpec).toMatchObject({ kubelet: { registryPullQPS: 10 } });
    expect(qpsOnlySpec && typeof qpsOnlySpec === 'object' ? Reflect.get(qpsOnlySpec, 'kubelet') : undefined).not.toHaveProperty('registryBurst');

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        karpenterSpotPool: {
          amiAlias: 'al2023@v20261112',
          kubelet: { registryPullQPS: 15 },
        },
      },
    })).toThrow(/registryBurst \(10, kubelet default\).*registryPullQPS \(15\)/u);

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        karpenterSpotPool: {
          amiAlias: 'al2023@v20261112',
          kubelet: { registryBurst: 4 },
        },
      },
    })).toThrow(/registryBurst \(4\).*registryPullQPS \(5, kubelet default\)/u);

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        karpenterSpotPool: {
          amiAlias: 'al2023@v20261112',
          kubelet: { registryPullQPS: 20, registryBurst: 10 },
        },
      },
    })).toThrow(/registryBurst \(10\).*registryPullQPS \(20\)/u);

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        karpenterSpotPool: {
          amiAlias: 'bottlerocket@v20261112',
          kubelet: { registryPullQPS: 10 },
        },
      },
    })).toThrow(/require an al2023@ AMI alias/u);

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...inCluster,
        karpenterSpotPool: {
          amiAlias: 'bottlerocket@v20261112',
          kubelet: { registryBurst: 40 },
        },
      },
    })).toThrow(/require an al2023@ AMI alias/u);
  });

  test('supports certManager.extraDnsZones, unified publicGateway TLS/redirect/proxies, dual multi-port NLBs, and VAP options', () => {
    const base = neutralInClusterPlatformSpec();
    if (!base.inCluster) throw new Error('fixture in-cluster block missing');
    const inCluster = {
      ...base.inCluster,
      externalSecrets: { chartVersion: '2.15.0' },
      storage: { className: 'gp3', reclaimPolicy: 'Retain' as const },
    };

    const plan = compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        certManager: {
          ...inCluster.certManager,
          extraDnsZones: [
            { domain: 'edge.example.org', hostedZoneId: 'Z0123456789ABC' },
            { domain: 'certs-only.example.org', hostedZoneId: 'Z0987654321XYZ' },
          ],
        },
        externalDns: {
          ...inCluster.externalDns,
          sources: ['gateway-httproute', 'gateway-tlsroute', 'service'],
          extraDnsZones: [
            { domain: 'edge.example.org', hostedZoneId: 'Z0123456789ABC' },
          ],
        },
        envoyGateway: {
          version: 'v1.10.0',
          internalClusterService: { name: 'envoy-internal', targetPort: 10443 },
          publicClusterService: { name: 'envoy-public', targetPort: 10443 },
          internalEnvoyProxy: { replicas: 2 },
          loadBalancerController: { chartVersion: '3.7.0' },
          loadBalancers: [
            { gateway: 'internal', scheme: 'internal', type: 'network' },
            {
              gateway: 'public',
              scheme: 'internet-facing',
              type: 'network',
              crossZoneLoadBalancing: true,
              listeners: [
                { name: 'http', port: 80, targetPort: 10080, proxyProtocolV2: true },
                { name: 'https', port: 443, targetPort: 10443, proxyProtocolV2: true },
                { name: 'broker-tls', port: 8443, targetPort: 18443 },
              ],
            },
          ],
          publicGateway: {
            tlsCertificates: [
              { secretName: 'edge-wildcard-tls', dnsNames: ['*.edge.example.org'], issuer: 'letsencrypt-edge-example-org' },
            ],
            httpRedirect: true,
            envoyProxy: { replicas: 3, enableProxyProtocol: true },
            allowCrossGatewayTlsRoute: true,
            allowedPublicHostnames: [
              { product: 'alpha', environment: 'staging', hostnames: ['app.example.org'] },
            ],
          },
          tlsPassthroughListeners: [{ gateway: 'public', name: 'broker-tls', port: 8443 }],
        },
      },
    });

    const byId = new Map(plan.resources.map((entry) => [entry.id, entry]));

    // Reuses external.zone.edge.example.org without duplication and adds certs-only.example.org.
    expect(plan.resources.filter((entry) => entry.id === 'external.zone.edge.example.org')).toHaveLength(1);
    expect(byId.get('external.zone.certs-only.example.org')).toMatchObject({
      service: 'route53',
      resourceType: 'hosted-zone-reference',
      configuration: { zoneName: 'certs-only.example.org', hostedZoneId: 'Z0987654321XYZ' },
    });

    // cert-manager IAM policy extends strictly to TXT + _acme-challenge.* on the extra zones.
    const cmStatements = byId.get('dns.cert-manager.role')?.configuration.statements as { actions: string[]; resources: string[]; conditions?: Record<string, unknown> }[];
    const cmChange = cmStatements.find((statement) => statement.actions.includes('route53:ChangeResourceRecordSets'));
    expect(cmChange?.resources).toEqual([
      'output://retained.zone.staging.public/hostedZoneArn',
      'output://external.zone.edge.example.org/hostedZoneArn',
      'output://external.zone.certs-only.example.org/hostedZoneArn',
    ]);
    expect(cmChange?.conditions).toEqual({
      'ForAllValues:StringEquals': { 'route53:ChangeResourceRecordSetsRecordTypes': ['TXT'] },
      'ForAllValues:StringLike': { 'route53:ChangeResourceRecordSetsNormalizedRecordNames': ['_acme-challenge.*'] },
    });

    // cert-manager emits DNS-01 ClusterIssuers for extra zones.
    const cmSpec = byId.get('incluster.cert-manager')?.configuration.spec as { issuers: { name: string; zoneName: string; hostedZoneId: string }[] };
    expect(cmSpec.issuers).toEqual(expect.arrayContaining([
      { name: 'letsencrypt-edge-example-org', zoneName: 'edge.example.org', hostedZoneId: 'output://external.zone.edge.example.org/hostedZoneId' },
      { name: 'letsencrypt-certs-only-example-org', zoneName: 'certs-only.example.org', hostedZoneId: 'output://external.zone.certs-only.example.org/hostedZoneId' },
    ]));

    // Separate EnvoyProxy configs, public TLS + httpRedirect, safe proxyProtocolListeners, and VAP options.
    const envoySpec = byId.get('incluster.envoy-gateway')?.configuration.spec as {
      routeHostnames: Record<string, unknown>;
      gateways: Array<Record<string, unknown>>;
    };
    expect(envoySpec.routeHostnames).toMatchObject({
      allowPublicTlsRoute: true,
      publicCustomHostnames: [{ product: 'alpha', environment: 'staging', hostnames: ['app.example.org'] }],
    });
    expect(envoySpec.gateways.find((g) => g.name === 'internal')).toMatchObject({
      envoyProxy: { name: 'internal-proxy', replicas: 2 },
    });
    expect(envoySpec.gateways.find((g) => g.name === 'public')).toMatchObject({
      httpRedirect: true,
      tlsListener: {
        name: 'https',
        port: 443,
        certificates: [{ secretName: 'edge-wildcard-tls', dnsNames: ['*.edge.example.org'], issuer: 'letsencrypt-edge-example-org' }],
      },
      envoyProxy: {
        name: 'public-proxy',
        replicas: 3,
        enableProxyProtocol: true,
        proxyProtocolListeners: ['http', 'https'],
      },
    });

    // Public internet-facing NLB uses public subnets + per-listener target groups with selective proxy_protocol_v2.enabled.
    expect(byId.get('gateway.public.lb')?.configuration).toMatchObject({
      scheme: 'internet-facing',
      subnetResourceIds: ['foundation.subnet.public.1', 'foundation.subnet.public.2', 'foundation.subnet.public.3'],
      attributes: { 'load_balancing.cross_zone.enabled': 'true' },
    });
    expect(byId.get('gateway.public.lb')?.outputs.map(({ name }) => name)).toContain('canonicalHostedZoneId');
    const platformDoc = byId.get('platform.outputs-document')?.configuration.document as {
      gateways: {
        name: string;
        enabled?: boolean;
        tlsEnabled?: boolean;
        loadBalancer?: { dnsName: string; hostedZoneId: string };
        allowedPublicHostnames?: { product: string; environment: string; hostnames: string[] }[];
      }[];
    };
    const publicGatewayOut = platformDoc.gateways.find((g) => g.name === 'public');
    expect(publicGatewayOut).toEqual({
      name: 'public',
      namespace: 'platform-gateway',
      environments: [],
      enabled: true,
      tlsEnabled: true,
      loadBalancer: {
        dnsName: 'output://gateway.public.lb/dnsName',
        hostedZoneId: 'output://gateway.public.lb/canonicalHostedZoneId',
      },
      allowedPublicHostnames: [
        { product: 'alpha', environment: 'staging', hostnames: ['app.example.org'] },
      ],
    });
    const resolvedDoc = resolveFixtureOutputs({
      ...platformDoc,
      gateways: platformDoc.gateways.map((g) =>
        g.name === 'public'
          ? { ...g, loadBalancer: { dnsName: 'public-gw-lb.us-east-1.elb.amazonaws.com', hostedZoneId: 'Z26RNL4JYFTOTI' } }
          : g),
    }) as Record<string, unknown>;
    expect(validateApplicationAwsPlatformOutputs(resolvedDoc)).toEqual([]);
    expect(validateApplicationAwsPlatformOutputs({
      ...resolvedDoc,
      gateways: [
        { name: 'internal', namespace: 'platform-gateway', environments: ['staging'], enabled: true },
        { name: 'public', namespace: 'platform-gateway', environments: [] },
      ],
    })).toEqual(['only the public gateway may publish enabled']);
    expect(validateApplicationAwsPlatformOutputs({
      ...resolvedDoc,
      gateways: [
        { name: 'internal', namespace: 'platform-gateway', environments: ['staging'] },
        { name: 'public', namespace: 'platform-gateway', environments: [], loadBalancer: { dnsName: 'bad host', hostedZoneId: 'bad-zone' } },
      ],
    })).toEqual(['only the public gateway may publish loadBalancer with dnsName and hostedZoneId']);
    expect(validateApplicationAwsPlatformOutputs({
      ...resolvedDoc,
      gateways: [
        { name: 'internal', namespace: 'platform-gateway', environments: ['staging'] },
        { name: 'public', namespace: 'platform-gateway', environments: [], allowedPublicHostnames: [{ product: 'alpha', environment: 'staging', hostnames: ['*.example.org'] }] },
      ],
    })).toEqual(['only the public gateway may publish allowedPublicHostnames with valid product, environment and non-wildcard hostnames']);
    expect(byId.get('gateway.public.lb.target-group.http')?.configuration).toMatchObject({
      port: 10080, attributes: { 'proxy_protocol_v2.enabled': 'true' },
    });
    expect(byId.get('gateway.public.lb.target-group.https')?.configuration).toMatchObject({
      port: 10443, attributes: { 'proxy_protocol_v2.enabled': 'true' },
    });
    expect(byId.get('gateway.public.lb.target-group.broker-tls')?.configuration).not.toHaveProperty('attributes');

    // ONE shared aws-load-balancer-controller covers all internal + public target groups.
    const lbcCompositions = plan.resources.filter((entry) => entry.configuration.composition === 'aws-load-balancer-controller');
    expect(lbcCompositions).toHaveLength(1);
    expect(lbcCompositions[0]?.id).toBe('incluster.gateway.internal.lb-controller');
    const lbcSpec = lbcCompositions[0]?.configuration.spec as { binding: { name: string }; additionalBindings: { name: string }[] };
    expect(lbcSpec.binding.name).toBe('internal-gateway');
    expect(lbcSpec.additionalBindings.map((b) => b.name)).toEqual([
      'public-gateway-http', 'public-gateway-https', 'public-gateway-broker-tls',
    ]);
    const roleStatements = byId.get('gateway.internal.lb.controller-role')?.configuration.statements as { actions: string[]; resources: string[] }[];
    const registerStatement = roleStatements.find((statement) => statement.actions.includes('elasticloadbalancing:RegisterTargets'));
    expect(registerStatement?.resources).toEqual([
      'output://gateway.internal.lb.target-group/targetGroupArn',
      'output://gateway.public.lb.target-group.http/targetGroupArn',
      'output://gateway.public.lb.target-group.https/targetGroupArn',
      'output://gateway.public.lb.target-group.broker-tls/targetGroupArn',
    ]);

    // Validation checks.
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        externalDns: { ...inCluster.externalDns, extraDnsZones: [{ domain: 'edge.example.org', hostedZoneId: 'Z0123456789ABC' }] },
        certManager: { ...inCluster.certManager, extraDnsZones: [{ domain: 'edge.example.org', hostedZoneId: 'Z0999999999ZZZ' }] },
      },
    })).toThrow(/CERT_MANAGER_CONFIG_INVALID.*conflicts/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        certManager: { ...inCluster.certManager, extraDnsZones: [{ domain: base.parentDomain, hostedZoneId: 'Z0123456789ABC' }] },
      },
    })).toThrow(/CERT_MANAGER_CONFIG_INVALID/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: { version: 'v1.10.0', publicGateway: { httpRedirect: true } },
      },
    })).toThrow(/ENVOY_PUBLIC_GATEWAY_INVALID.*httpRedirect/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          publicGateway: {
            tlsCertificates: [{ secretName: 'edge-tls', dnsNames: ['*.edge.example.org'], issuer: 'missing-issuer' }],
          },
        },
      },
    })).toThrow(/ENVOY_PUBLIC_GATEWAY_INVALID.*not a configured cert-manager ClusterIssuer/u);
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          publicGateway: { enabled: true },
          loadBalancerController: { chartVersion: '3.7.0' },
          loadBalancers: [{ gateway: 'public', scheme: 'internet-facing', type: 'network' }],
        },
      },
    })).toThrow(/publicClusterService/u);

    // Tight IPv4 CIDR validation rejects out-of-range octets.
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          publicGateway: { enabled: true },
          publicClusterService: { name: 'envoy-public', targetPort: 10443 },
          loadBalancerController: { chartVersion: '3.7.0' },
          loadBalancers: [{
            gateway: 'public',
            scheme: 'internet-facing',
            type: 'network',
            listeners: [{ name: 'https', port: 443, targetPort: 10443, ingressCidr: '999.0.0.0/24' }],
          }],
        },
      },
    })).toThrow(/GATEWAY_LOAD_BALANCER_INVALID.*ingressCidr/u);

    // internalEnvoyProxy auto-scopes proxyProtocolListeners to ['https'] when internal has TLS passthrough listeners.
    const internalProxyScopedPlan = compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          internalEnvoyProxy: { enableProxyProtocol: true },
          tlsPassthroughListeners: [{ gateway: 'internal', name: 'internal-tls', port: 8443 }],
        },
      },
    });
    const internalProxyScopedSpec = internalProxyScopedPlan.resources.find((entry) => entry.id === 'incluster.envoy-gateway')?.configuration.spec as {
      gateways: Array<{ name: string; envoyProxy?: Record<string, unknown> }>;
    };
    expect(internalProxyScopedSpec.gateways.find((g) => g.name === 'internal')?.envoyProxy).toMatchObject({
      name: 'internal-proxy',
      enableProxyProtocol: true,
      proxyProtocolListeners: ['https'],
    });

    // publicGateway: { enabled: false } emits no public Gateway and no cross-gateway VAP flags.
    const disabledPlan = compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          publicGateway: {
            enabled: false,
            allowCrossGatewayTlsRoute: true,
            allowedPublicHostnames: [{ product: 'alpha', environment: 'staging', hostnames: ['app.example.org'] }],
          },
        },
      },
    });
    const disabledEnvoySpec = disabledPlan.resources.find((entry) => entry.id === 'incluster.envoy-gateway')?.configuration.spec as {
      routeHostnames: Record<string, unknown>;
      gateways: Array<{ name: string }>;
    };
    expect(disabledEnvoySpec.gateways.map((g) => g.name)).toEqual(['internal']);
    expect(disabledEnvoySpec.routeHostnames).not.toHaveProperty('allowPublicTlsRoute');
    expect(disabledEnvoySpec.routeHostnames).not.toHaveProperty('publicCustomHostnames');

    // internalEnvoyProxy refuses serviceType: 'LoadBalancer' so the internal gateway never creates an untracked cloud LB.
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          internalEnvoyProxy: { serviceType: 'LoadBalancer' },
        },
      },
    })).toThrow(/ENVOY_PROXY_CONFIG_INVALID.*envoyGateway\.internalEnvoyProxy\.serviceType cannot be "LoadBalancer"/u);

    // internalEnvoyProxy allows explicit serviceType: 'ClusterIP'.
    const internalClusterIpPlan = compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          internalEnvoyProxy: { serviceType: 'ClusterIP' },
        },
      },
    });
    const internalClusterIpSpec = internalClusterIpPlan.resources.find((entry) => entry.id === 'incluster.envoy-gateway')?.configuration.spec as {
      gateways: Array<{ name: string; envoyProxy?: Record<string, unknown> }>;
    };
    expect(internalClusterIpSpec.gateways.find((g) => g.name === 'internal')?.envoyProxy).toMatchObject({
      name: 'internal-proxy',
      serviceType: 'ClusterIP',
    });

    // Unsupported serviceType values (such as NodePort) remain rejected.
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          internalEnvoyProxy: { serviceType: 'NodePort' as 'ClusterIP' },
        },
      },
    })).toThrow(/ENVOY_PROXY_CONFIG_INVALID.*envoyGateway\.internalEnvoyProxy\.serviceType must be "ClusterIP" or "LoadBalancer"/u);
  });

  test('supports opt-in SSM Parameter Store for inCluster.rivet and disabling Secrets Manager certificate backup', () => {
    const base = neutralPlatformSpec();
    const inCluster = {
      flux: { version: 'v2.5.1' },
      certManager: { chartVersion: '1.17.1', acmeEmail: 'ops@example.test' },
      externalSecrets: { chartVersion: '2.15.0' },
      externalDns: { chartVersion: '1.15.0' },
      envoyGateway: { version: 'v1.10.0' },
    };

    // Default (omitted): keeps Secrets Manager for Rivet admin token and certificate backup enabled.
    const defaultPlan = compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: { ...inCluster, rivet: { replicas: 1 } },
    });
    expect(defaultPlan.resources.find(({ id }) => id === 'retained.rivet.admin')).toMatchObject({
      service: 'secrets-manager',
      resourceType: 'retained-generated-secret',
    });
    expect(defaultPlan.resources.find(({ id }) => id === 'retained.certificate.staging')).toBeDefined();
    expect(defaultPlan.resources.find(({ id }) => id === 'secrets.certificates')).toBeDefined();
    expect(defaultPlan.resources.find(({ id }) => id === 'incluster.envoy-gateway')?.configuration.spec)
      .toHaveProperty('certificateRetention');
    const defaultRivetDoc = defaultPlan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document as {
      services: { rivet?: { secretStore?: string } };
    };
    expect(defaultRivetDoc.services.rivet?.secretStore).toBeUndefined();

    // Opt-out: SSM Parameter Store for Rivet + no Secrets Manager certificate backup.
    const ssmPlan = compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: { version: 'v1.10.0', persistCertificatesInSecretsManager: false },
        rivet: { replicas: 1, secretStore: 'ssm-parameter-store' },
      },
    });
    const byId = new Map(ssmPlan.resources.map((entry) => [entry.id, entry]));

    expect(byId.get('retained.rivet.admin')).toMatchObject({
      service: 'ssm',
      resourceType: 'retained-generated-secret',
      outputs: [{ name: 'parameterArn' }],
    });
    const rivetReaderStatements = byId.get('secrets.reader.rivet')?.configuration.statements as {
      actions: string[];
      resources: string[];
      conditions?: Record<string, Record<string, string>>;
    }[];
    expect(rivetReaderStatements.some((s) => s.actions.includes('ssm:GetParameter') && s.resources.includes('output://retained.rivet.admin/parameterArn'))).toBe(true);
    expect(rivetReaderStatements.some((s) => s.actions.includes('kms:Decrypt') && s.conditions?.StringEquals?.['kms:ViaService'] === 'ssm.us-east-1.amazonaws.com')).toBe(true);
    expect(rivetReaderStatements.some((s) => s.actions.some((a) => a.startsWith('secretsmanager:')))).toBe(false);

    const secretStoresSpec = byId.get('incluster.platform-secret-stores')?.configuration.spec as {
      stores: { namespace: string; storeName: string; service?: string }[];
    };
    expect(secretStoresSpec.stores.filter((store) => store.namespace === 'platform-rivet')).toEqual([
      expect.objectContaining({
        namespace: 'platform-rivet',
        storeName: 'retained-ssm',
        service: 'ParameterStore',
      }),
    ]);

    const rivetCompositionSpec = byId.get('incluster.rivet')?.configuration.spec as {
      storeName: string;
      secretStore?: string;
    };
    expect(rivetCompositionSpec.secretStore).toBe('ssm-parameter-store');

    const outputsDoc = resolveFixtureOutputs(byId.get('platform.outputs-document')?.configuration.document) as {
      services: { rivet?: { secretStore?: string } };
    };
    expect(outputsDoc.services.rivet?.secretStore).toBe('ssm-parameter-store');
    expect(validateApplicationAwsPlatformOutputs(outputsDoc)).toEqual([]);

    // Certificate backup disabled while cert-manager and envoy-gateway stay intact.
    expect(byId.has('retained.certificate.staging')).toBe(false);
    expect(byId.has('secrets.certificates')).toBe(false);
    expect(byId.has('incluster.cert-manager')).toBe(true);
    expect(byId.has('incluster.envoy-gateway')).toBe(true);
    expect(byId.get('incluster.envoy-gateway')?.configuration.spec).not.toHaveProperty('certificateRetention');
    const confinementSpec = byId.get('incluster.external-secrets-confinement')?.configuration.spec as {
      platformNamespaces: { namespace: string }[];
    };
    expect(confinementSpec.platformNamespaces.some((entry) => entry.namespace === 'platform-gateway')).toBe(false);

    // Invalid values fail closed.
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        rivet: { replicas: 1, secretStore: 'vault' as 'ssm-parameter-store' },
      },
    })).toThrow('PLATFORM_RIVET_SECRET_STORE_INVALID');
    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: { version: 'v1.10.0', persistCertificatesInSecretsManager: 'false' as unknown as boolean },
      },
    })).toThrow('ENVOY_GATEWAY_PERSIST_CERTIFICATES_INVALID');
  });


  test('supports generic publicGateway.extAuth with automatic sectionName scoping away from TLSRoute passthrough listeners', () => {
    const base = neutralPlatformSpec();
    const inCluster = {
      flux: { version: 'v2.5.1' },
      certManager: { chartVersion: '1.17.1', acmeEmail: 'ops@example.test' },
      externalSecrets: { chartVersion: '2.15.0' },
      externalDns: { chartVersion: '1.15.0' },
    };

    // Omitting extAuth emits no extAuth field on the public Gateway spec.
    const baseline = compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          publicGateway: { enabled: true },
        },
      },
    });
    const baselineGateways = (baseline.resources.find((entry) => entry.id === 'incluster.envoy-gateway')?.configuration.spec as {
      gateways: Array<{ name: string; extAuth?: unknown }>;
    }).gateways;
    expect(baselineGateways.find((g) => g.name === 'public')?.extAuth).toBeUndefined();

    // Auto-scopes listeners to ['http', 'https'] when TLSRoute passthrough listener exists (never targets 8443 / broker-tls).
    const autoScoped = compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          publicGateway: {
            tlsCertificates: [{ secretName: 'public-tls', dnsNames: ['*.example.org'], issuer: 'letsencrypt-staging' }],
            extAuth: {
              http: {
                serviceName: 'edge-auth',
                namespace: 'platform-auth',
                port: 8080,
                path: '/check',
                headersToBackend: ['x-auth-decision'],
              },
              headersToExtAuth: ['x-forwarded-for', 'user-agent'],
              failOpen: true,
            },
          },
          tlsPassthroughListeners: [{ gateway: 'public', name: 'broker-tls', port: 8443 }],
        },
      },
    });
    const autoGateways = (autoScoped.resources.find((entry) => entry.id === 'incluster.envoy-gateway')?.configuration.spec as {
      gateways: Array<{ name: string; extAuth?: unknown }>;
    }).gateways;
    expect(autoGateways.find((g) => g.name === 'public')?.extAuth).toEqual({
      http: {
        serviceName: 'edge-auth',
        namespace: 'platform-auth',
        port: 8080,
        path: '/check',
        headersToBackend: ['x-auth-decision'],
      },
      headersToExtAuth: ['x-forwarded-for', 'user-agent'],
      failOpen: true,
      listeners: ['http', 'https'],
    });

    // When httpRedirect: true (with TLS), auto-scopes listeners to ['https'] so port-80 301 redirects skip extAuth.
    const redirectAutoScoped = compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          publicGateway: {
            tlsCertificates: [{ secretName: 'public-tls', dnsNames: ['*.example.org'], issuer: 'letsencrypt-staging' }],
            httpRedirect: true,
            extAuth: {
              http: { serviceName: 'edge-auth', port: 8080 },
            },
          },
          tlsPassthroughListeners: [{ gateway: 'public', name: 'broker-tls', port: 8443 }],
        },
      },
    });
    const redirectGateways = (redirectAutoScoped.resources.find((entry) => entry.id === 'incluster.envoy-gateway')?.configuration.spec as {
      gateways: Array<{ name: string; extAuth?: unknown }>;
    }).gateways;
    expect(redirectGateways.find((g) => g.name === 'public')?.extAuth).toEqual({
      http: { serviceName: 'edge-auth', port: 8080 },
      listeners: ['https'],
    });

    // Explicit listeners: ['https'] works cleanly.
    const explicitHttps = compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          publicGateway: {
            tlsCertificates: [{ secretName: 'public-tls', dnsNames: ['*.example.org'], issuer: 'letsencrypt-staging' }],
            extAuth: {
              http: { serviceName: 'edge-auth', port: 8080 },
              listeners: ['https'],
            },
          },
        },
      },
    });
    const explicitGateways = (explicitHttps.resources.find((entry) => entry.id === 'incluster.envoy-gateway')?.configuration.spec as {
      gateways: Array<{ name: string; extAuth?: unknown }>;
    }).gateways;
    expect(explicitGateways.find((g) => g.name === 'public')?.extAuth).toEqual({
      http: { serviceName: 'edge-auth', port: 8080 },
      listeners: ['https'],
    });

    // Fail-closed: passthrough listener, unknown listener, and malformed backend fields all throw ENVOY_PUBLIC_GATEWAY_EXT_AUTH_INVALID.
    for (const badExtAuth of [
      { http: { serviceName: 'edge-auth', port: 8080 }, listeners: ['broker-tls'] },
      { http: { serviceName: 'edge-auth', port: 8080 }, listeners: ['missing'] },
      { http: { serviceName: 'edge-auth', port: 8080 }, listeners: [] },
      { http: { serviceName: 'Bad_Name', port: 8080 } },
      { http: { serviceName: 'edge-auth', namespace: 'Bad_NS', port: 8080 } },
      { http: { serviceName: 'edge-auth', port: 0 } },
      { http: { serviceName: 'edge-auth', port: 70000 } },
      { http: { serviceName: 'edge-auth', port: 8080, path: 'no-leading-slash' } },
      { http: { serviceName: 'edge-auth', port: 8080 }, headersToExtAuth: [] },
      { http: { serviceName: 'edge-auth', port: 8080, headersToBackend: ['bad header:'] } },
      { http: { serviceName: 'edge-auth', port: 8080 }, failOpen: 'yes' },
    ]) {
      expect(() => compileApplicationAwsPlatformPlan({
        ...base,
        environments: [{ name: 'staging', dns: 'split-horizon' }],
        inCluster: {
          ...inCluster,
          envoyGateway: {
            version: 'v1.10.0',
            publicGateway: {
              tlsCertificates: [{ secretName: 'public-tls', dnsNames: ['*.example.org'], issuer: 'letsencrypt-staging' }],
              // typecast: intentionally supplies malformed extAuth configs to verify fail-closed rejection.
              extAuth: badExtAuth as never,
            },
            tlsPassthroughListeners: [{ gateway: 'public', name: 'broker-tls', port: 8443 }],
          },
        },
      })).toThrow('ENVOY_PUBLIC_GATEWAY_EXT_AUTH_INVALID');
    }
  });

  test('validates and scopes optional publicGateway.clientIpDetection while rejecting wildcard and IPv4-mapped IPv6 CIDRs', () => {
    const base = neutralPlatformSpec();
    const inCluster = {
      flux: { version: 'v2.5.1' },
      certManager: { chartVersion: '1.17.1', acmeEmail: 'ops@example.test' },
      externalSecrets: { chartVersion: '2.15.0' },
      externalDns: { chartVersion: '1.15.0' },
    };

    // Default omits clientIpDetection cleanly.
    const defaultPlan = compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          publicGateway: {
            tlsCertificates: [{ secretName: 'public-tls', dnsNames: ['*.example.org'], issuer: 'letsencrypt-staging' }],
            envoyProxy: { enableProxyProtocol: true },
          },
        },
      },
    });
    const defaultPublic = (defaultPlan.resources.find((entry) => entry.id === 'incluster.envoy-gateway')?.configuration.spec as {
      gateways: Array<{ name: string; clientIpDetection?: unknown; envoyProxy?: { proxyProtocolListeners?: readonly string[] } }>;
    }).gateways.find((g) => g.name === 'public');
    expect(defaultPublic?.clientIpDetection).toBeUndefined();

    // Valid IPv4 + IPv6 CIDRs pass and auto-scope proxyProtocolListeners to http/https only when passthrough listeners exist.
    const configured = compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          publicGateway: {
            tlsCertificates: [{ secretName: 'public-tls', dnsNames: ['*.example.org'], issuer: 'letsencrypt-staging' }],
            envoyProxy: { enableProxyProtocol: true },
            clientIpDetection: {
              xForwardedFor: {
                trustedCidrs: ['10.0.0.0/16', '198.51.100.1/32', '2001:db8::/32', '2600::/12'],
              },
            },
          },
          tlsPassthroughListeners: [{ gateway: 'public', name: 'broker-tls', port: 8443 }],
        },
      },
    });
    const configuredPublic = (configured.resources.find((entry) => entry.id === 'incluster.envoy-gateway')?.configuration.spec as {
      gateways: Array<{ name: string; clientIpDetection?: unknown; envoyProxy?: { proxyProtocolListeners?: readonly string[] } }>;
    }).gateways.find((g) => g.name === 'public');
    expect(configuredPublic?.clientIpDetection).toEqual({
      xForwardedFor: {
        trustedCidrs: ['10.0.0.0/16', '198.51.100.1/32', '2001:db8::/32', '2600::/12'],
      },
    });
    expect(configuredPublic?.envoyProxy?.proxyProtocolListeners).toEqual(['http', 'https']);

    // Fail-closed: wildcard /0, ::/0, ::/1..::/96, ::ffff:0:0/96, supernets/subnets, duplicates, empty, invalid CIDRs, and passthrough listeners all throw.
    for (const badCidrs of [
      [],
      ['0.0.0.0/0'],
      ['10.0.0.0/0'],
      ['::/0'],
      ['::ffff:0:0/96'],
      ['::ffff:192.0.2.0/120'],
      ['::/80'],
      ['::/95'],
      ['::/96'],
      ['0::/1'],
      ['0000::/1'],
      ['::ff00:0:0/88'],
      ['10.0.0.1'],
      ['10.0.0.0/33'],
      ['999.0.0.0/24'],
      ['01.0.0.0/24'],
      ['2001:db8::/129'],
      ['2001:db8:::1/64'],
      ['2001:db8::1%eth0/128'],
      [' 10.0.0.0/16'],
      ['10.0.0.0/16', '10.0.0.0/16'],
    ]) {
      expect(() => compileApplicationAwsPlatformPlan({
        ...base,
        environments: [{ name: 'staging', dns: 'split-horizon' }],
        inCluster: {
          ...inCluster,
          envoyGateway: {
            version: 'v1.10.0',
            publicGateway: {
              tlsCertificates: [{ secretName: 'public-tls', dnsNames: ['*.example.org'], issuer: 'letsencrypt-staging' }],
              clientIpDetection: {
                xForwardedFor: {
                  trustedCidrs: badCidrs,
                },
              },
            },
          },
        },
      }), JSON.stringify(badCidrs)).toThrow('ENVOY_PUBLIC_GATEWAY_CLIENT_IP_DETECTION_INVALID');
    }

    expect(() => compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        envoyGateway: {
          version: 'v1.10.0',
          publicGateway: {
            tlsCertificates: [{ secretName: 'public-tls', dnsNames: ['*.example.org'], issuer: 'letsencrypt-staging' }],
            envoyProxy: { enableProxyProtocol: true, proxyProtocolListeners: ['broker-tls'] },
            clientIpDetection: {
              xForwardedFor: { trustedCidrs: ['10.0.0.0/16'] },
            },
          },
          tlsPassthroughListeners: [{ gateway: 'public', name: 'broker-tls', port: 8443 }],
        },
      },
    })).toThrow('ENVOY_PUBLIC_GATEWAY_CLIENT_IP_DETECTION_INVALID');
  });

  test('forwards optional inCluster.rivet.extraEnv and rejects invalid, duplicate, credential, or reserved names', () => {
    const base = neutralInClusterPlatformSpec();
    if (!base.inCluster) throw new Error('fixture in-cluster block missing');
    const inCluster = {
      ...base.inCluster,
      externalSecrets: { chartVersion: '2.15.0' },
      storage: { className: 'gp3', reclaimPolicy: 'Retain' as const },
    };
    const basePlan = compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: { ...inCluster, rivet: { replicas: 1 } },
    });
    const baseRivetSpec = basePlan.resources.find((entry) => entry.id === 'incluster.rivet')?.configuration.spec as Record<string, unknown>;
    expect(baseRivetSpec).not.toHaveProperty('extraEnv');

    const withExtraEnv = compileApplicationAwsPlatformPlan({
      ...base,
      environments: [{ name: 'staging', dns: 'split-horizon' }],
      inCluster: {
        ...inCluster,
        rivet: {
          replicas: 1,
          extraEnv: [
            { name: 'RIVET__STORAGE__META_CACHE_BYTES', value: '536870912' },
            { name: 'RUST_LOG', value: 'info' },
          ],
        },
      },
    });
    const tunedRivetSpec = withExtraEnv.resources.find((entry) => entry.id === 'incluster.rivet')?.configuration.spec as Record<string, unknown>;
    expect(tunedRivetSpec.extraEnv).toEqual([
      { name: 'RIVET__STORAGE__META_CACHE_BYTES', value: '536870912' },
      { name: 'RUST_LOG', value: 'info' },
    ]);

    for (const badExtraEnv of [
      [{ name: '1INVALID', value: 'x' }],
      [{ name: 'BAD-NAME', value: 'x' }],
      [{ name: 'RUST_LOG', value: 123 }],
      [{ name: 'RUST_LOG', value: 'a' }, { name: 'RUST_LOG', value: 'b' }],
      [{ name: 'POD_IP', value: '127.0.0.1' }],
      [{ name: 'RIVET_TOKEN', value: 'inline' }],
      [{ name: 'RIVET__AUTH__ADMIN_TOKEN', value: 'inline' }],
      [{ name: 'RIVET__AUTH__CUSTOM', value: 'inline' }],
      [{ name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__BUCKET', value: 'override' }],
      [{ name: 'RIVET__DATABASE__URL', value: 'postgres://bad' }],
      [{ name: 'POSTGRES_PASSWORD', value: 'secret' }],
      [{ name: 'AWS_ACCESS_KEY_ID', value: 'inline' }],
      [{ name: 'AWS_CONTAINER_CREDENTIALS_FULL_URI', value: 'http://169.254.170.23/v1/credentials' }],
      [{ name: 'CUSTOM_KEY', value: 'AKIAIOSFODNN7EXAMPLE' }],
    ]) {
      expect(() => compileApplicationAwsPlatformPlan({
        ...base,
        environments: [{ name: 'staging', dns: 'split-horizon' }],
        inCluster: {
          ...inCluster,
          // typecast: intentionally supplies malformed extraEnv entries to verify fail-closed rejection.
          rivet: { replicas: 1, extraEnv: badExtraEnv as never },
        },
      })).toThrow(/Rivet extraEnv/u);
    }
  });
});
