// typecast-file-boundary: the offline test reads Alchemy's compiled stack records and TypeKro's encoded execution records.
import type { ApplicationAwsDeploymentPlan } from '@archimancy/deployment-contract';
import { type ApplicationTypeKroPlatformComposition, applicationTypeKroPlatformCompositions } from '@archimancy/deployment-typekro';
import { applicationPostgresProvisionerRoleName } from '@archimancy/deployment-contract';
import { applicationPostgresRoleNames } from '@archimancy/operations/postgres-privileged-setup';
import { applicationAwsPostgresTenantDatabaseScript } from '../src/aws-postgres-tenant-setup.js';
import * as Output from 'alchemy/Output';
import * as Provider from 'alchemy/Provider';
import { Stack } from 'alchemy/Stack';
import { Stage } from 'alchemy/Stage';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import { type ApplicationAwsDeploymentOptions, applicationAwsDeploymentProviders } from '../src/aws-deployment.js';
import { applicationAwsNativeResourceDeclarations } from '../src/aws-native-resources.js';
import { runApplicationAlchemyEffect } from '../src/runtime.js';
import { applicationAlchemyState } from '../src/state.js';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { type ApplicationAwsPlatformTenantDatabase, compileApplicationAwsPlatformPlan } from '../../deployment-compiler/src/aws-platform-plan.js';
import { neutralInClusterPlatformSpec } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import { compileStack as compileOfflineStack, type DeclaredResource, leaves, removeStackRoots, rendered } from './fixtures/offline-typekro-stack.js';
import { fluxV2_10_0 as fluxRelease } from 'typekro/flux/releases/v2.10.0';
import { fluxInstallComposition } from '../../deployment-typekro/src/aws-platform-controllers.js';

vi.mock('alchemy/AlchemyContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists this factory before ordinary imports; load Layer here to avoid an uninitialized namespace.
  const layer = await import('effect/Layer');
  return { ...actual, AlchemyContextLive: layer.succeed(actual.AlchemyContext, { dotAlchemy: 'inert-platform-plan', dev: false, adopt: false }) };
});
vi.mock('alchemy/Util/ConfigProvider', () => ({
  loadConfigProvider: () => { throw new Error('Ambient configuration must not be loaded'); },
}));

// Flux, Karpenter and External Secrets are built in, from released TypeKro. Flux renders its vendored v2.10.0 release.
const registered: Readonly<Record<string, ApplicationTypeKroPlatformComposition>> = {};
const stable = [{ key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' }];
const stableNodes = { 'kubernetes.io/os': 'linux', 'archimancy.com/capacity-class': 'stable' };
const placement = { tolerations: stable, nodeSelector: stableNodes };
const objectStore = (serverName: string) => ({
  destinationPath: 's3://example-platform-backups-123456789012/postgres/platform',
  endpointURL: 'https://s3.us-east-1.amazonaws.com',
  serverName,
  s3Credentials: { inheritFromIAMRole: true },
  wal: { compression: 'gzip', maxParallel: 4 },
});
const compileStack = (target: ApplicationAwsDeploymentPlan, compositions: Readonly<Record<string, ApplicationTypeKroPlatformComposition>> = registered) => compileOfflineStack(target, compositions);
afterEach(removeStackRoots);

const backup = { bucket: 'backups', schedule: '0 0 3 * * *', retention: '30d', generation: 1 };
function fullInClusterPlan(postgresBackup: object = backup, cloudWatch?: NonNullable<ReturnType<typeof neutralInClusterPlatformSpec>['inCluster']>['cloudWatch'],
  extraDatabases: readonly ApplicationAwsPlatformTenantDatabase[] = [], postgresSettings: { readonly maxConnections?: number } = {}): ApplicationAwsDeploymentPlan {
  const base = neutralInClusterPlatformSpec();
  if (!base.inCluster) throw new Error('fixture in-cluster block missing');
  return compileApplicationAwsPlatformPlan({
    ...base,
    inCluster: { ...base.inCluster, karpenterSpotPool: { amiAlias: 'al2023@v20261112' }, karpenterPools: [{ name: 'gate', instanceFamilies: ['r6g', 'r7g'], instanceSizes: ['xlarge', '2xlarge'], cpuLimit: '8', taint: { key: 'example.com/gate', value: 'true' } }, { name: 'host', instanceFamilies: ['m7g'], instanceSizes: ['4xlarge'], capacityTypes: ['on-demand'], cpuLimit: '16', taint: { key: 'example.com/host', value: 'true' } }], externalSecrets: { chartVersion: '2.15.0' }, envoyGateway: { version: 'v1.10.0' },
      ...(cloudWatch ? { cloudWatch } : {}),
      eventLog: { chartVersion: '2.14.0', controllerChartVersion: '0.34.0', accounts: [{ project: 'orders', limits: { fileStorage: '2Gi', memoryStorage: '256Mi', streams: 32, consumers: 256, connections: 128 } }] },
      workflowEngine: { chartVersion: '0.13.3', serverVersion: 'v0.94.10', keysetImage: 'ghcr.io/hatchet-dev/hatchet/hatchet-lite:v0.94.10', adminEmail: 'workflows@example.test' },
      postgres: {
        chartVersion: '0.29.2',
        imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
        awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.41.1',
        storageSize: '20Gi',
        databases: [{ product: 'alpha', environment: 'staging', id: 'main' }, ...extraDatabases],
        backup: postgresBackup as typeof backup,
        ...postgresSettings,
      } },
  });
}

let plan: ApplicationAwsDeploymentPlan;
let declared: readonly DeclaredResource[];
let byId: ReadonlyMap<string, DeclaredResource>;
const kro = () => declared.filter(({ Type }) => Type === 'TypeKro.KroResource');
const all = (prefix: string, kind: string) => kro().filter(({ LogicalId }) => LogicalId.startsWith(`${prefix}.`)).filter((resource) => rendered(resource).kind === kind);
const find = (prefix: string, kind: string, name?: string) => {
  const match = all(prefix, kind).find((resource) => name === undefined || rendered(resource).metadata.name === name);
  if (!match) throw new Error(`${prefix} renders no ${kind} ${name ?? ''}`);
  return match;
};
/** Every resource Alchemy must create before this one, through its props' outputs. */
const closure = (id: string): Set<string> => {
  const seen = new Set<string>();
  const visit = (current: string) => {
    for (const upstream of Object.keys(Output.upstreamAny(byId.get(current)?.Props ?? {}))) {
      if (seen.has(upstream)) continue;
      seen.add(upstream);
      visit(upstream);
    }
  };
  visit(id);
  return seen;
};

beforeAll(async () => {
  plan = fullInClusterPlan();
  declared = await compileStack(plan);
  byId = new Map(declared.map((resource) => [resource.LogicalId, resource]));
}, 60_000);

describe('AWS platform in-cluster tier in the Alchemy graph', () => {
  test('the optional CloudWatch add-on keeps only classified gateway access logs', async () => {
    const target = fullInClusterPlan(backup, {
      version: 'v6.2.0-eksbuild.1',
      gatewayAccessLogs: [{ host: 'alpha.staging.example.test', signal: 'pages', method: 'GET', paths: ['/'], pathPrefixes: ['/browse/'] }],
    });
    const resources = await compileStack(target);
    const group = target.resources.find(({ id }) => id === 'retained.gateway-access-logs');
    expect(group?.lifecycle.tier).toBe('retained');
    expect(resources.find(({ LogicalId }) => LogicalId === group?.id)?.Type).toBe('AWS.Logs.LogGroup');
    const addon = resources.find(({ LogicalId }) => LogicalId === 'addon.cloudwatch');
    expect(addon?.Type).toBe('AWS.EKS.Addon');
    expect(Object.keys(Output.upstreamAny(addon?.Props ?? {})).sort()).toEqual([
      'addon.cloudwatch.role', 'addon.eks-pod-identity-agent', 'cluster.nodegroup.stable', 'retained.gateway-access-logs',
    ]);
    const configuration = JSON.parse(String((addon?.Props as Record<string, unknown>).configurationValues));
    const files = configuration.containerLogs.fluentBit.config.extraFiles;
    expect(files['application-log.conf']).toContain('/var/log/containers/*_platform-gateway_envoy-*.log');
    expect(files['application-log.conf']).toContain('log_group_name /archimancy/example-platform/gateway-access');
    expect(files['application-log.conf']).toContain('Allowlist_key status');
    expect([files['host-log.conf'], files['dataplane-log.conf']]).toEqual(['', '']);
    const proxy = resources.find((resource) => resource.Type === 'TypeKro.KroResource'
      && resource.LogicalId.startsWith('incluster.envoy-gateway.') && rendered(resource).kind === 'EnvoyProxy');
    if (!proxy) throw new Error('The platform did not render its EnvoyProxy');
    const [setting] = rendered(proxy).spec.telemetry.accessLog.settings;
    expect(setting.matches[0]).toContain('request.url_path.startsWith("/browse/")');
    expect(setting.matches[0]).toContain('request.method == "GET"');
    expect(setting.format.json).toEqual({
      event: 'archimancy.gateway.access', host: 'alpha.staging.example.test', signal: 'pages', status: '%RESPONSE_CODE%', durationMs: '%DURATION%',
    });
  });
  test('security group references read the security group provider\'s groupId', async () => {
    const groups = Object.fromEntries(declared.filter(({ Type }) => Type === 'AWS.EC2.SecurityGroup').map(({ FQN }) => [FQN, { groupId: `sg-${FQN}` }]));
    const props = (id: string) => byId.get(id)?.Props as Record<string, unknown>;
    const cluster = await Effect.runPromise(Output.evaluate((props('cluster').resourcesVpcConfig as { securityGroupIds: unknown }).securityGroupIds, groups) as never);
    const nat = await Effect.runPromise(Output.evaluate(props('foundation.nat.interface').securityGroupIds, groups) as never);
    expect({ cluster, nat }).toEqual({ cluster: ['sg-cluster.node-security-group'], nat: ['sg-foundation.nat.security-group'] });
  });
  test('the rule on the EKS cluster security group reads its id from the cluster provider\'s resourcesVpcConfig', async () => {
    const upstream = {
      cluster: { clusterName: 'example-cluster', resourcesVpcConfig: { clusterSecurityGroupId: 'sg-eks-created' } },
      'cluster.node-security-group': { groupId: 'sg-nodes' },
    };
    const props = (id: string) => byId.get(id)?.Props as Record<string, unknown>;
    const evaluate = (value: unknown) => Effect.runPromise(Output.evaluate(value, upstream) as never);
    expect({
      group: await evaluate(props('cluster.security-group.from-nodes').groupId),
      from: await evaluate(props('cluster.security-group.from-nodes').referencedGroupId),
    }).toEqual({ group: 'sg-eks-created', from: 'sg-nodes' });
    // No rule resource sits on an Alchemy security group, whose every update replaces its rules.
    const managed = new Set(declared.filter(({ Type }) => Type === 'AWS.EC2.SecurityGroup').map(({ FQN }) => FQN));
    const onManaged = declared.filter(({ Type }) => Type === 'AWS.EC2.SecurityGroupRule')
      .filter(({ Props }) => Object.keys(Output.upstreamAny((Props as { groupId: unknown }).groupId)).some((fqn) => managed.has(fqn)));
    expect(onManaged.map(({ LogicalId }) => LogicalId)).toEqual([]);
    expect(props('cluster.node-security-group').ingress).toEqual([{ ipProtocol: '-1', cidrIpv4: '10.16.0.0/16' }]);
  });
  test('the stable node group takes its cluster name from the VPC CNI add-on, so it is created after it', () => {
    const upstream = Object.keys(Output.upstreamAny((byId.get('cluster.nodegroup.stable')?.Props as Record<string, unknown>).clusterName));
    expect(upstream).toEqual(['addon.vpc-cni']);
    // And after the NAT group, so the in-cluster tier, which waits for the nodes, is deleted before egress goes.
    const props = byId.get('cluster.nodegroup.stable')?.Props as Record<string, unknown>;
    // And after the private default route and the private subnets' associations, so a teardown keeps the
    // nodes' egress until they are gone (Karpenter's NodeClass finalizer calls IAM through it).
    expect(Object.keys(Output.upstreamAny(props.tags)).sort()).toEqual([
      'foundation.nat.group', 'foundation.route.private-default',
      'foundation.subnet.private.1.route-table-association', 'foundation.subnet.private.2.route-table-association', 'foundation.subnet.private.3.route-table-association',
    ]);
    // The NAT group in turn waits for the internet gateway, which a teardown can then detach without mapped addresses.
    const nat = byId.get('foundation.nat.group')?.Props as Record<string, unknown>;
    // And the public default route and its associations, which the NAT instance forwards through.
    expect(Object.keys(Output.upstreamAny(nat.tags)).sort()).toEqual([
      'foundation.internet-gateway', 'foundation.nat.interface', 'foundation.route.public-default',
      'foundation.subnet.public.1.route-table-association', 'foundation.subnet.public.2.route-table-association', 'foundation.subnet.public.3.route-table-association',
    ]);
    const composition = declared.find(({ LogicalId }) => LogicalId.startsWith('incluster.'));
    expect(composition && closure(composition.LogicalId).has('foundation.nat.group')).toBe(true);
    expect(composition && closure(composition.LogicalId).has('foundation.route.private-default')).toBe(true);
    expect(JSON.parse(String((byId.get('addon.vpc-cni')?.Props as Record<string, unknown>).configurationValues)).env)
      .toEqual({ ENABLE_PREFIX_DELEGATION: 'true', WARM_PREFIX_TARGET: '1' });
  });
  test('the NAT instance carries the tag its role\'s ModifyInstanceAttribute grant is conditioned on', () => {
    const props = (id: string) => byId.get(id)?.Props as Record<string, unknown>;
    const statements = JSON.stringify(props('foundation.nat.role'));
    const condition = /"aws:ResourceTag\/archimancy\.com\/nat":"([^"]+)"/u.exec(statements);
    expect(condition?.[1]).toBeDefined();
    // Alchemy puts launch template tags on the instances it launches; Auto Scaling group tags are not propagated.
    expect((props('foundation.nat.launch-template').tags as Record<string, string>)['archimancy.com/nat']).toBe(condition?.[1]);
  });
  test('the NAT instance adds swap before dnf, which a t4g.nano cannot run in memory alone', () => {
    const userData = String((byId.get('foundation.nat.launch-template')?.Props as Record<string, unknown>).userData);
    expect(userData.indexOf('swapon /swapfile')).toBeGreaterThan(0);
    expect(userData.indexOf('swapon /swapfile')).toBeLessThan(userData.indexOf('dnf install'));
  });
  test('every resource a composition depends on is a declared Alchemy resource, so the plan can resolve it', () => {
    const unresolved = declared.flatMap((resource) => Object.entries(Output.upstreamAny(resource.Props))
      .filter(([fqn, upstream]) => typeof (upstream as { readonly Type?: unknown }).Type !== 'string' || !byId.has(fqn))
      .map(([fqn]) => `${resource.LogicalId} <- ${fqn}`));
    expect(unresolved).toEqual([]);
  });
  test('the declared topology names the type the Alchemy graph instantiates for every platform resource', () => {
    // Apply reports the declarations after the graph succeeds; a kind the graph
    // instantiates but the declarations omit fails an apply that already succeeded.
    const expected = new Map(applicationAwsNativeResourceDeclarations(plan)
      .filter(({ logicalRole }) => logicalRole === 'primary').map(({ id, type }) => [id, type]));
    const mismatched = plan.resources.filter(({ id }) => byId.has(id) && expected.get(id) !== byId.get(id)?.Type)
      .map(({ id }) => `${id}: declared ${expected.get(id)}, instantiated ${byId.get(id)?.Type}`);
    expect(mismatched).toEqual([]);
    expect(expected.get('incluster.postgres-ca')).toBe('Archimancy.Kubernetes.PublicCertificate');
    expect(expected.get('platform.outputs-document')).toBe('Archimancy.AWS.SSM.ParameterDocument');
  });
  test('the deployment has a provider for every resource type the platform declares, including the TypeKro compositions', async () => {
    const types = [...new Set(declared.map(({ Type }) => Type))].sort();
    expect(types).toContain('TypeKro.KroResource');
    const providers = applicationAwsDeploymentProviders({ plan, stateRoot: '/nonexistent/state', environment: { AWS_ACCESS_KEY_ID: 'offline', AWS_SECRET_ACCESS_KEY: 'offline' }, endpoint: 'http://127.0.0.1:9' } as ApplicationAwsDeploymentOptions);
    const state = applicationAlchemyState({ root: '/nonexistent/state' });
    const missing: string[] = [];
    // The providers resolve inside a stack, as on apply; nothing is planned or applied.
    await runApplicationAlchemyEffect(Stack('offline-providers', { providers, state } as never, Effect.gen(function* () {
      for (const type of types) if (Option.isNone(yield* Provider.tryFindProviderByType(type))) missing.push(type);
    }) as never).pipe(Effect.provideService(Stage, 'aws')) as never, { state, configuration: ConfigProvider.fromUnknown({}) });
    expect(missing).toEqual([]);
  });
  test('each composition lowers to disposable TypeKro resources on the cluster connection', () => {
    expect(kro().map((resource) => `${resource.LogicalId.split('.').slice(0, 2).join('.')}:${rendered(resource).kind}`).sort()).toEqual([
      'incluster.cert-manager:ClusterIssuer', 'incluster.cert-manager:ClusterIssuer', 'incluster.cert-manager:HelmRelease',
      'incluster.cert-manager:HelmRepository', 'incluster.cert-manager:Namespace',
      'incluster.external-dns:HelmRelease', 'incluster.external-dns:HelmRepository', 'incluster.external-dns:Namespace',
      'incluster.external-secrets:HelmRelease', 'incluster.external-secrets:HelmRepository',
      'incluster.external-secrets-confinement:ValidatingAdmissionPolicy', 'incluster.external-secrets-confinement:ValidatingAdmissionPolicyBinding',
      // The workflow engine's and the shared server's namespaces, each with the store reading its retained secrets.
      'incluster.platform-secret-stores:Namespace', 'incluster.platform-secret-stores:SecretStore',
      'incluster.platform-secret-stores:Namespace', 'incluster.platform-secret-stores:SecretStore',
      'incluster.envoy-gateway:Certificate', 'incluster.envoy-gateway:EnvoyProxy', 'incluster.envoy-gateway:Gateway', 'incluster.envoy-gateway:Gateway',
      'incluster.envoy-gateway:ExternalSecret', 'incluster.envoy-gateway:PushSecret', 'incluster.envoy-gateway:SecretStore',
      // NATS and its one cluster-wide NACK controller, each with namespace, chart repository and release.
      'incluster.event-log:HelmRelease', 'incluster.event-log:HelmRelease', 'incluster.event-log:HelmRepository', 'incluster.event-log:HelmRepository',
      'incluster.event-log:Namespace', 'incluster.event-log:Namespace',
      'incluster.envoy-gateway:GatewayClass', 'incluster.envoy-gateway:HelmRelease', 'incluster.envoy-gateway:HelmRepository', 'incluster.envoy-gateway:Namespace',
      'incluster.envoy-gateway:ValidatingAdmissionPolicy', 'incluster.envoy-gateway:ValidatingAdmissionPolicyBinding',
      // The operator, the shared cluster with its managed roles, their passwords and the product database.
      'incluster.postgres:Cluster', 'incluster.postgres:HelmRelease', 'incluster.postgres:HelmRepository', 'incluster.postgres:Namespace',
      'incluster.postgres:Database', 'incluster.postgres:ExternalSecret', 'incluster.postgres:ExternalSecret',
      'incluster.postgres:Pooler', 'incluster.postgres:ScheduledBackup',
      'incluster.metrics-server:HelmRelease', 'incluster.metrics-server:HelmRepository',
      'incluster.storage-class:StorageClass',
      'incluster.postgres-tenants:ConfigMap', 'incluster.postgres-tenants:Job', 'incluster.postgres-tenants:ServiceAccount',
      // And the workflow engine's own database.
      'incluster.postgres-tenants:ConfigMap', 'incluster.postgres-tenants:Job',
      'incluster.workflow-engine-setup:ExternalSecret', 'incluster.workflow-engine-setup:ExternalSecret', 'incluster.workflow-engine-setup:Job', 'incluster.workflow-engine-setup:ServiceAccount',
      'incluster.workflow-engine:ConfigMap', 'incluster.workflow-engine:HelmRelease', 'incluster.workflow-engine:HelmRepository',
      ...fluxRelease.documents.filter(({ kind }) => kind !== 'Deployment').map(({ kind }) => `incluster.flux:${kind}`),
      'incluster.flux:Deployment', 'incluster.flux:Deployment',
      'incluster.karpenter-spot-pool:EC2NodeClass', 'incluster.karpenter-spot-pool:HelmRelease', 'incluster.karpenter-spot-pool:HelmRelease',
      'incluster.karpenter-spot-pool:HelmRepository', 'incluster.karpenter-spot-pool:NodePool', 'incluster.karpenter-pool:NodePool', 'incluster.karpenter-pool:NodePool',
    ].sort());
    // Including Karpenter's chart repository, which TypeKro renders as a retained singleton.
    for (const resource of kro()) {
      expect({ id: resource.LogicalId, policy: resource.RemovalPolicy }).toEqual({ id: resource.LogicalId, policy: 'destroy' });
      // The connection is the cluster's output; nothing falls back to an ambient kubeconfig.
      expect(Output.isOutput(resource.Props.kubeConfigOptions)).toBe(true);
      expect(Object.keys(Output.upstreamAny(resource.Props.kubeConfigOptions))).toEqual(['cluster']);
    }
  });

  test('cert-manager renders one DNS-01 issuer per public zone with ambient Pod Identity credentials', () => {
    const release = rendered(find('incluster.cert-manager', 'HelmRelease'));
    expect(release.metadata).toMatchObject({ name: 'cert-manager', namespace: 'cert-manager' });
    expect(release.spec.chart.spec).toMatchObject({ chart: 'cert-manager', version: 'v1.21.3', sourceRef: { kind: 'HelmRepository', name: 'jetstack', namespace: 'flux-system' } });
    expect(release.spec.values).toMatchObject({
      crds: { enabled: true },
      serviceAccount: { create: true, name: 'cert-manager' },
      ...placement,
      webhook: placement,
      cainjector: placement,
      startupapicheck: placement,
      extraArgs: ['--dns01-recursive-nameservers-only', '--dns01-recursive-nameservers=1.1.1.1:53,8.8.8.8:53'],
    });
    const issuers = kro().filter(({ LogicalId }) => LogicalId.startsWith('incluster.cert-manager.')).map(rendered).filter(({ kind }) => kind === 'ClusterIssuer');
    expect(issuers.map(({ metadata, spec }) => ({ name: metadata.name, solvers: spec.acme.solvers }))).toEqual(['prod', 'staging'].map((environment) => ({
      name: `letsencrypt-${environment}`,
      solvers: [{
        selector: { dnsZones: [`${environment}.example.test`] },
        dns01: { route53: { region: 'us-east-1', hostedZoneID: `<output://retained.zone.${environment}.public/hostedZoneId>` } },
      }],
    })));
    expect(issuers.every(({ spec }) => spec.acme.email === 'certificates@example.test' && spec.acme.server === 'https://acme.example.test/directory')).toBe(true);
  });

  test('external-dns is filtered to the environment record zones by zone ID', () => {
    const release = rendered(find('incluster.external-dns', 'HelmRelease'));
    expect(release.metadata).toMatchObject({ name: 'external-dns', namespace: 'external-dns' });
    expect(release.spec.values).toMatchObject({
      provider: { name: 'aws' },
      serviceAccount: { create: true, name: 'external-dns' },
      ...placement,
      policy: 'sync',
      registry: 'txt',
      txtOwnerId: 'example-platform-cluster',
      managedRecordTypes: ['A', 'AAAA', 'CNAME', 'TXT'],
      domainFilters: ['prod.example.test', 'staging.example.test'],
      // A map entry with a list: the chart renders one --zone-id-filter=<id> per zone. A repeated
      // flag in a list is refused, because the chart's schema requires unique list items.
      extraArgs: { 'zone-id-filter': ['<output://retained.zone.prod.public/hostedZoneId>', '<output://retained.zone.staging.private/hostedZoneId>'] },
    });
    expect(Array.isArray(release.spec.values.extraArgs)).toBe(false);
  });

  test('Flux renders from its pinned manifests, with its controllers on the stable nodes', () => {
    const controllers = all('incluster.flux', 'Deployment').map(rendered);
    expect(controllers.map(({ metadata }) => metadata.name).sort()).toEqual(['helm-controller', 'source-controller']);
    for (const { metadata, spec } of controllers) {
      expect(metadata.namespace).toBe('flux-system');
      expect(spec.template.spec.tolerations).toEqual(stable);
      expect(spec.template.spec.nodeSelector).toEqual(stableNodes);
    }
    const crds = all('incluster.flux', 'CustomResourceDefinition').map((resource) => rendered(resource).metadata.name);
    expect(crds).toHaveLength(15);
    expect(crds).toEqual(expect.arrayContaining(['helmreleases.helm.toolkit.fluxcd.io', 'helmrepositories.source.toolkit.fluxcd.io']));
  });

  test('the Flux composition refuses a selector without Linux, an unpinned version, another namespace or a bad release', async () => {
    const input = (spec: object) => ({ resourceId: 'incluster.flux', spec, output: (value: string) => value, plan: { strict: true } as const });
    const spec = { namespace: 'flux-system', version: 'v2.10.0', ...placement };
    const flux = fluxInstallComposition();
    await expect(flux.render(input({ ...spec, components: ['unknown-controller'] }))).rejects.toThrow(/no controller Deployment for unknown-controller/u);
    const selected = await flux.render(input({ ...spec, components: ['helm-controller', 'kustomize-controller', 'source-controller'] }));
    expect(selected.flatMap(({ props }) => props.resource.kind === 'Deployment' ? [props.resource.metadata?.name] : []).sort())
      .toEqual(['helm-controller', 'kustomize-controller', 'source-controller']);
    await expect(flux.render(input({ ...spec, nodeSelector: { 'archimancy.com/capacity-class': 'stable' } }))).rejects.toThrow(/must keep kubernetes\.io\/os: linux/u);
    await expect(flux.render(input({ ...spec, version: 'v2.8.0' }))).rejects.toThrow(/no pinned Flux v2\.8\.0 manifests \(available: v2\.10\.0\)/u);
    await expect(flux.render(input({ ...spec, namespace: 'gitops' }))).rejects.toThrow(/manifests are in flux-system, not gitops/u);
    const unknown = { ...fluxRelease, documents: [...fluxRelease.documents, { apiVersion: 'v1', kind: 'Pod', metadata: { name: 'stray', namespace: 'flux-system' } }] };
    await expect(fluxInstallComposition({ versions: ['v2.10.0'], load: async () => unknown }).render(input(spec))).rejects.toThrow(/Pod\/stray has a kind with no factory/u);
  });

  test('Karpenter renders the controller, a pinned EC2NodeClass and the spot NodePool from artifact outputs', () => {
    const controller = rendered(find('incluster.karpenter-spot-pool', 'HelmRelease', 'karpenter'));
    expect(controller.spec).toMatchObject({ targetNamespace: 'kube-system', chart: { spec: { chart: 'karpenter', sourceRef: { kind: 'HelmRepository', name: 'karpenter-repo', namespace: 'flux-system' } } } });
    expect(controller.spec.values.settings).toMatchObject({
      clusterName: '<output://cluster/clusterName>',
      interruptionQueue: '<output://karpenter.interruption-queue/queueName>',
    });
    expect(controller.spec.values.serviceAccount).toMatchObject({ create: true, name: 'karpenter' });
    expect(controller.spec.values.tolerations).toContainEqual({ key: 'archimancy.com/capacity-class', operator: 'Exists' });
    // Sized for one-vCPU stable nodes: TypeKro's default of 1 CPU per replica does not schedule there.
    expect(controller.spec.values.replicas).toBe(2);
    expect(controller.spec.values.controller.resources).toEqual({ requests: { cpu: '200m', memory: '512Mi' }, limits: { memory: '1Gi' } });
    const nodeClass = rendered(find('incluster.karpenter-spot-pool', 'EC2NodeClass'));
    const discovery = [{ tags: { 'karpenter.sh/discovery': 'example-platform-cluster' } }];
    expect(nodeClass.spec).toEqual({
      role: '<output://karpenter.node-role/roleName>',
      amiSelectorTerms: [{ alias: 'al2023@v20261112' }],
      subnetSelectorTerms: discovery,
      securityGroupSelectorTerms: discovery,
      blockDeviceMappings: [
        {
          deviceName: '/dev/xvda',
          ebs: {
            volumeSize: '40Gi',
            volumeType: 'gp3',
            encrypted: true,
            deleteOnTermination: true,
          },
        },
      ],
      kubelet: {
        maxPods: 40,
        systemReserved: { cpu: '200m', memory: '1Gi', 'ephemeral-storage': '1Gi' },
        kubeReserved: { cpu: '200m', memory: '1Gi', 'ephemeral-storage': '1Gi' },
        evictionHard: { 'memory.available': '750Mi', 'nodefs.available': '10%', 'imagefs.available': '10%' },
        evictionSoft: { 'memory.available': '1536Mi' },
        evictionSoftGracePeriod: { 'memory.available': '30s' },
        evictionMaxPodGracePeriod: 60,
        imageGCHighThresholdPercent: 75,
        imageGCLowThresholdPercent: 60,
      },
    });
    const pool = rendered(find('incluster.karpenter-spot-pool', 'NodePool'));
    expect(pool.metadata.name).toBe('karpenter-spot');
    expect(pool.spec.limits).toEqual({ cpu: '16' });
    expect(pool.spec.template.spec.nodeClassRef).toEqual({ group: 'karpenter.k8s.aws', kind: 'EC2NodeClass', name: 'karpenter' });
    const requirements = pool.spec.template.spec.requirements as { key: string; operator?: string; values?: string[] }[];
    expect(requirements.find(({ key }) => key === 'karpenter.sh/capacity-type')?.values).toEqual(['spot', 'on-demand']);
    expect(requirements.find(({ key }) => key === 'karpenter.k8s.aws/instance-memory')).toEqual({
      key: 'karpenter.k8s.aws/instance-memory',
      operator: 'Gt',
      values: ['30000'],
    });
    expect(requirements.find(({ key }) => key === 'topology.kubernetes.io/zone')?.values).toEqual(['us-east-1a', 'us-east-1b', 'us-east-1c']);
    // The second pool: spot only, its own families, sizes and limit, tainted, no minimum type count, scaled to zero when empty.
    const gate = rendered(find('incluster.karpenter-pool.gate', 'NodePool'));
    expect(gate.metadata.name).toBe('gate');
    expect(gate.spec.limits).toEqual({ cpu: '8' });
    expect(gate.spec.template.spec.nodeClassRef).toEqual({ group: 'karpenter.k8s.aws', kind: 'EC2NodeClass', name: 'karpenter' });
    expect(gate.spec.template.spec.taints).toEqual([{ key: 'example.com/gate', value: 'true', effect: 'NoSchedule' }]);
    const gateRequirements = gate.spec.template.spec.requirements as { key: string; values?: string[]; minValues?: number }[];
    expect(gateRequirements.find(({ key }) => key === 'karpenter.sh/capacity-type')?.values).toEqual(['spot']);
    expect(gateRequirements.find(({ key }) => key === 'karpenter.k8s.aws/instance-family')?.values).toEqual(['r6g', 'r7g']);
    expect(gateRequirements.find(({ key }) => key === 'node.kubernetes.io/instance-type')).not.toHaveProperty('minValues');
    expect(gate.spec.disruption).toMatchObject({ consolidationPolicy: 'WhenEmpty', consolidateAfter: '1m' });
    // A pool that declares its capacity types launches exactly those (here on-demand only, for a long-lived workload).
    const host = rendered(find('incluster.karpenter-pool.host', 'NodePool'));
    const hostRequirements = host.spec.template.spec.requirements as { key: string; values?: string[] }[];
    expect(hostRequirements.find(({ key }) => key === 'karpenter.sh/capacity-type')?.values).toEqual(['on-demand']);
    expect(hostRequirements.find(({ key }) => key === 'karpenter.k8s.aws/instance-family')?.values).toEqual(['m7g']);
  });

  test('External Secrets renders only its controller on the stable nodes, and the platform has no ClusterSecretStore', () => {
    const release = rendered(find('incluster.external-secrets', 'HelmRelease'));
    expect(release.spec).toMatchObject({ targetNamespace: 'external-secrets', chart: { spec: { chart: 'external-secrets', version: '2.15.0' } } });
    expect(release.spec.values).toMatchObject({ installCRDs: true, serviceAccount: { create: true, name: 'external-secrets' }, ...placement, webhook: placement, certController: placement });
    // A cluster-wide store would let any namespace read through the controller's role; stores are per product namespace.
    const kinds = kro().map((resource) => rendered(resource).kind);
    expect(kinds).toContain('HelmRelease');
    expect(kinds.filter((kind) => kind === 'ClusterSecretStore')).toEqual([]);
    expect(kro().filter(({ LogicalId }) => LogicalId.startsWith('incluster.external-secrets.')).map((resource) => rendered(resource).kind).sort())
      .toEqual(['HelmRelease', 'HelmRepository']);
  });

  test('the SecretStore role policy denies before the controller exists, and the platform\'s own store assumes its reader', () => {
    const policy = rendered(find('incluster.external-secrets-confinement', 'ValidatingAdmissionPolicy'));
    expect(policy).toMatchObject({ metadata: { name: 'archimancy-secret-store-roles' }, spec: { failurePolicy: 'Fail' } });
    expect(policy.spec.matchConstraints.resourceRules.flatMap(({ resources }: { resources: string[] }) => resources))
      .toEqual(['secretstores', 'clustersecretstores', 'clustergenerators', 'ecrauthorizationtokens', 'stssessiontokens']);
    expect(policy.spec.variables.find(({ name }: { name: string }) => name === 'platformRoles').expression)
      .toBe("{'platform-hatchet': 'arn:aws:iam::123456789012:role/example-platform-secrets-workflow-engine', 'platform-postgres': 'arn:aws:iam::123456789012:role/example-platform-secrets-postgres', 'platform-gateway': 'arn:aws:iam::123456789012:role/example-platform-secrets-certificates'}");
    const binding = find('incluster.external-secrets-confinement', 'ValidatingAdmissionPolicyBinding');
    expect(rendered(binding).spec).toEqual({ policyName: 'archimancy-secret-store-roles', validationActions: ['Deny'] });
    // Every External Secrets object, and the store below, comes after the binding.
    const externalSecretsKinds = new Set(['SecretStore', 'ExternalSecret', 'PushSecret']);
    for (const resource of kro().filter(({ LogicalId }) => LogicalId.startsWith('incluster.external-secrets.') || LogicalId.startsWith('incluster.platform-secret-stores.')
      || (LogicalId.startsWith('incluster.envoy-gateway.') && externalSecretsKinds.has(rendered(byId.get(LogicalId) as DeclaredResource).kind)))) {
      expect({ id: resource.LogicalId, after: closure(resource.LogicalId).has(binding.LogicalId) }).toEqual({ id: resource.LogicalId, after: true });
    }
    const store = find('incluster.platform-secret-stores', 'SecretStore');
    expect(rendered(store)).toMatchObject({
      metadata: { name: 'retained', namespace: 'platform-hatchet' },
      spec: { provider: { aws: { service: 'SecretsManager', region: 'us-east-1', role: '<output://secrets.reader.workflow-engine/roleArn>' } } },
    });
    expect([...closure(store.LogicalId)]).toEqual(expect.arrayContaining([find('incluster.external-secrets', 'HelmRelease').LogicalId, 'secrets.reader.workflow-engine']));
  });

  test('the controller role reads no secret: it only assumes reader roles, which trust only its session', () => {
    const statements = (id: string) => (byId.get(id)?.Props.inlinePolicies as { ArchimancyRuntime: { Statement: { Action: string[]; Resource: unknown[] }[] } }).ArchimancyRuntime.Statement;
    const controller = statements('secrets.external-secrets.role');
    expect(controller.map(({ Action }) => Action)).toEqual([['sts:AssumeRole', 'sts:TagSession']]);
    expect(controller[0]?.Resource).toEqual(['arn:aws:iam::123456789012:role/example-platform-tenant-*', 'arn:aws:iam::123456789012:role/example-platform-secrets-workflow-engine',
      'arn:aws:iam::123456789012:role/example-platform-secrets-postgres', 'arn:aws:iam::123456789012:role/example-platform-secrets-certificates']);
    expect(JSON.stringify(byId.get('secrets.external-secrets.role')?.Props)).not.toMatch(/secretsmanager:|kms:/u);
    // Across the whole platform, only the readers (retained secrets and role credentials), the certificate keeper (saved certificates) and the installation setup Job (its database secret) read Secrets Manager.
    const reading = declared.filter(({ Type }) => Type === 'AWS.IAM.Role')
      .filter(({ Props }) => JSON.stringify(Props.inlinePolicies ?? {}).includes('secretsmanager:GetSecretValue'))
      .map(({ LogicalId }) => LogicalId).sort();
    expect(reading).toEqual(['postgres.tenant-setup.role', 'secrets.certificates', 'secrets.reader.postgres', 'secrets.reader.workflow-engine']);
    const reader = byId.get('secrets.reader.workflow-engine');
    const trust = reader?.Props.assumeRolePolicyDocument as { Statement: { Principal: { AWS: unknown[] }; Condition: unknown }[] };
    expect(Object.keys(Output.upstreamAny(trust.Statement[0]?.Principal.AWS ?? []))).toEqual(['secrets.external-secrets.role']);
    expect(trust.Statement[0]?.Condition).toEqual({
      StringEquals: {
        'aws:PrincipalTag/eks-cluster-arn': 'arn:aws:eks:us-east-1:123456789012:cluster/example-platform-cluster',
        'aws:PrincipalTag/kubernetes-namespace': 'external-secrets',
        'aws:PrincipalTag/kubernetes-service-account': 'external-secrets',
      },
    });
  });

  test('Envoy Gateway runs in the gateway namespace with ClusterIP proxies on the stable nodes', () => {
    const release = rendered(find('incluster.envoy-gateway', 'HelmRelease'));
    expect(release.metadata).toMatchObject({ name: 'envoy-gateway', namespace: 'platform-gateway' });
    expect(release.spec.chart.spec).toMatchObject({ chart: 'gateway-helm', version: 'v1.10.0', sourceRef: { name: 'envoyproxy-helm', namespace: 'flux-system' } });
    // The certgen Job runs before the controller and must also land on the tainted stable nodes.
    expect(release.spec.values).toEqual({ deployment: { pod: placement }, certgen: { job: placement } });
    expect(rendered(find('incluster.envoy-gateway', 'HelmRepository')).spec).toMatchObject({ type: 'oci', url: 'oci://docker.io/envoyproxy' });
    const proxy = rendered(find('incluster.envoy-gateway', 'EnvoyProxy'));
    expect(proxy.metadata).toEqual({ name: 'platform-proxy', namespace: 'platform-gateway' });
    // No load balancer: the proxies' services stay ClusterIP until public launch.
    expect(proxy.spec.provider).toEqual({ type: 'Kubernetes', kubernetes: { envoyService: { type: 'ClusterIP' }, envoyDeployment: { replicas: 2, pod: placement } } });
    const gatewayClass = rendered(find('incluster.envoy-gateway', 'GatewayClass'));
    expect(gatewayClass.metadata.name).toBe('platform');
    expect(gatewayClass.spec).toEqual({
      controllerName: 'gateway.envoyproxy.io/gatewayclass-controller',
      parametersRef: { group: 'gateway.envoyproxy.io', kind: 'EnvoyProxy', name: 'platform-proxy', namespace: 'platform-gateway' },
    });
  });

  test('internal has one HTTPS listener with a wildcard per environment; public has HTTP only', () => {
    const internal = rendered(find('incluster.envoy-gateway', 'Gateway', 'internal'));
    expect(internal.metadata.namespace).toBe('platform-gateway');
    expect(internal.spec).toEqual({
      gatewayClassName: 'platform',
      listeners: [{
        name: 'https', protocol: 'HTTPS', port: 443,
        tls: { mode: 'Terminate', certificateRefs: [{ kind: 'Secret', name: 'wildcard-staging' }] },
        allowedRoutes: { namespaces: { from: 'Selector', selector: { matchLabels: { 'archimancy.com/gateway': 'internal' } } } },
      }],
    });
    const publicGateway = rendered(find('incluster.envoy-gateway', 'Gateway', 'public'));
    expect(publicGateway.spec.listeners).toEqual([{
      name: 'http', protocol: 'HTTP', port: 80,
      allowedRoutes: { namespaces: { from: 'Selector', selector: { matchLabels: { 'archimancy.com/gateway': 'public' } } } },
    }]);
    const wildcard = rendered(find('incluster.envoy-gateway', 'Certificate'));
    expect(wildcard).toMatchObject({
      metadata: { name: 'wildcard-staging', namespace: 'platform-gateway' },
      spec: { secretName: 'wildcard-staging', issuerRef: { name: 'letsencrypt-staging', kind: 'ClusterIssuer' }, dnsNames: ['*.staging.example.test'] },
    });
  });

  test('a dependency is a readiness gate: operators serve their webhooks before the resources they admit', () => {
    const gated = (resource: DeclaredResource) => (resource.Props.options as { readonly waitForReady?: boolean; readonly timeout?: number } | undefined);
    // Within a composition: the operator release another declaration depends on.
    for (const [prefix, name] of [['incluster.postgres', 'cnpg'], ['incluster.karpenter-spot-pool', 'karpenter'], ['incluster.envoy-gateway', 'envoy-gateway']] as const) {
      expect(gated(find(prefix, 'HelmRelease', name))).toMatchObject({ waitForReady: true, timeout: 900_000 });
    }
    // Across compositions: every declaration of a composition another one waits for,
    // so the SecretStores follow a serving External Secrets webhook and the Gateways a Ready issuer.
    for (const resource of [find('incluster.external-secrets', 'HelmRelease'), find('incluster.postgres', 'Cluster'), ...all('incluster.cert-manager', 'ClusterIssuer'), ...all('incluster.flux', 'Deployment'), find('incluster.envoy-gateway', 'Certificate'), ...all('incluster.platform-secret-stores', 'SecretStore')]) {
      expect({ id: resource.LogicalId, options: gated(resource) }).toMatchObject({ id: resource.LogicalId, options: { waitForReady: true } });
    }
    // The base pool's NodePool is waited for by the extra pools. Nothing waits for these leaves.
    for (const resource of [...all('incluster.envoy-gateway', 'Gateway'), find('incluster.karpenter-pool.gate', 'NodePool')]) {
      expect({ id: resource.LogicalId, wait: gated(resource)?.waitForReady }).toEqual({ id: resource.LogicalId, wait: false });
    }
  });

  test('order: the Gateways wait for cert-manager\'s issuers, the GatewayClass and their issued certificates', () => {
    const release = find('incluster.envoy-gateway', 'HelmRelease').LogicalId;
    expect([...closure(release)]).toEqual(expect.arrayContaining([...all('incluster.flux', 'Deployment').map(({ LogicalId }) => LogicalId), find('incluster.cert-manager', 'HelmRelease').LogicalId]));
    const issuers = all('incluster.cert-manager', 'ClusterIssuer').map(({ LogicalId }) => LogicalId);
    const internal = find('incluster.envoy-gateway', 'Gateway', 'internal').LogicalId;
    expect([...closure(internal)]).toEqual(expect.arrayContaining([
      ...issuers, release,
      find('incluster.envoy-gateway', 'EnvoyProxy').LogicalId,
      find('incluster.envoy-gateway', 'GatewayClass').LogicalId,
      find('incluster.envoy-gateway', 'Certificate').LogicalId,
    ]));
    // No Pod Identity of its own: Envoy Gateway needs no AWS access. Its certificate store reaches Secrets Manager through
    // the External Secrets controller, whose association it therefore waits for.
    expect([...closure(internal)].filter((id) => id.endsWith('.pod-identity') && !closure(find('incluster.cert-manager', 'HelmRelease').LogicalId).has(id))).toEqual(['secrets.external-secrets.pod-identity']);
  });

  test('the route hostname policy is cluster-scoped, bound to deny, built from the plan environments, and in place before the Gateways', () => {
    const policy = rendered(find('incluster.envoy-gateway', 'ValidatingAdmissionPolicy'));
    expect(policy.metadata).toEqual({ name: 'archimancy-gateway-route-hostnames' });
    expect(policy.spec.matchConstraints.namespaceSelector).toEqual({ matchExpressions: [{ key: 'archimancy.com/gateway', operator: 'Exists' }] });
    expect(policy.spec.variables.slice(0, 2)).toEqual([
      { name: 'zones', expression: "{'prod': 'prod.example.test', 'staging': 'staging.example.test'}" },
      { name: 'gateways', expression: "{'prod': 'public', 'staging': 'internal'}" },
    ]);
    const binding = rendered(find('incluster.envoy-gateway', 'ValidatingAdmissionPolicyBinding'));
    expect(binding).toMatchObject({ metadata: { name: 'archimancy-gateway-route-hostnames' }, spec: { policyName: 'archimancy-gateway-route-hostnames', validationActions: ['Deny'] } });
    expect(binding.metadata.namespace).toBeUndefined();
    for (const name of ['internal', 'public']) {
      expect(closure(find('incluster.envoy-gateway', 'Gateway', name).LogicalId).has(find('incluster.envoy-gateway', 'ValidatingAdmissionPolicyBinding').LogicalId)).toBe(true);
    }
  });

  test('CloudNativePG runs the operator and the shared cluster on the stable nodes, spread over zones', () => {
    const alpha = { ...applicationPostgresRoleNames('alpha', 'staging'), provisionerRole: applicationPostgresProvisionerRoleName('alpha', 'staging') };
    const roleSecret = (role: string) => `role-${role.replaceAll('_', '-')}`;
    const roleFlags = { ensure: 'present', superuser: false, createdb: false, replication: false, bypassrls: false, connectionLimit: -1 };
    const release = rendered(find('incluster.postgres', 'HelmRelease'));
    expect(release.metadata).toMatchObject({ name: 'cnpg', namespace: 'cnpg-system' });
    expect(release.spec.chart.spec).toMatchObject({ chart: 'cloudnative-pg', version: '0.29.2', sourceRef: { name: 'cnpg-repo', namespace: 'flux-system' } });
    expect(release.spec.values).toMatchObject({ crds: { create: true }, ...placement });
    const shared = rendered(find('incluster.postgres', 'Cluster'));
    expect(shared.metadata).toEqual({ name: 'platform', namespace: 'platform-postgres' });
    expect(shared.spec).toEqual({
      instances: 2,
      imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
      storage: { size: '20Gi', storageClass: 'gp3' },
      // Requests by default: an instance is never a best-effort pod on a full stable node.
      resources: { requests: { cpu: '250m', memory: '1Gi' }, limits: { memory: '2Gi' } },
      // The WAL and autovacuum tuning is asserted with the composition.
      postgresql: expect.objectContaining({ shared_preload_libraries: ['pg_stat_statements'] }),
      enableSuperuserAccess: true,
      affinity: { ...placement, enablePodAntiAffinity: true, topologyKey: 'topology.kubernetes.io/zone', podAntiAffinityType: 'preferred' },
      bootstrap: { initdb: { database: 'platform', owner: 'platform' } },
      managed: { roles: [
        { ...roleFlags, name: alpha.ownerRole, login: false, inherit: false, createrole: false },
        { ...roleFlags, name: alpha.runtimeRole, login: true, inherit: false, createrole: false, passwordSecret: { name: roleSecret(alpha.runtimeRole) } },
        { ...roleFlags, name: alpha.provisionerRole, login: true, inherit: true, createrole: true, connectionLimit: 4, inRoles: [alpha.ownerRole, alpha.runtimeRole],
          passwordSecret: { name: roleSecret(alpha.provisionerRole) } },
      ] },
      backup: { retentionPolicy: '30d', barmanObjectStore: { ...objectStore('platform-g1'), data: { compression: 'gzip', immediateCheckpoint: true } } },
    });
    expect(closure(find('incluster.postgres', 'Cluster').LogicalId).has(find('incluster.postgres', 'HelmRelease').LogicalId)).toBe(true);
    // Each login role's password comes from its retained credential, through the namespace's store, before the cluster.
    for (const role of [alpha.runtimeRole, alpha.provisionerRole]) {
      const secret = all('incluster.postgres', 'ExternalSecret').find((resource) => rendered(resource).metadata.name === roleSecret(role));
      expect(rendered(secret as DeclaredResource).spec).toEqual({
        refreshInterval: '1h',
        secretStoreRef: { kind: 'SecretStore', name: 'retained' },
        // Labelled for CloudNativePG reload, so a password written or rotated later still reaches the role.
        target: { name: roleSecret(role), creationPolicy: 'Owner', template: { type: 'kubernetes.io/basic-auth', metadata: { labels: { 'cnpg.io/reload': 'true' } } } },
        data: ['username', 'password'].map((key) => ({ secretKey: key, remoteRef: { key: `/alpha/staging/postgres/roles/${role === alpha.runtimeRole ? 'runtime' : 'provisioner'}`, property: key } })),
      });
      expect(closure(find('incluster.postgres', 'Cluster').LogicalId).has((secret as DeclaredResource).LogicalId)).toBe(true);
    }
    // The product database, owned by its environment's runtime role and kept if the resource goes away.
    expect(rendered(find('incluster.postgres', 'Database'))).toMatchObject({
      metadata: { name: 'alpha-staging-main', namespace: 'platform-postgres' },
      spec: { name: 'alpha_staging_main', owner: alpha.runtimeRole, cluster: { name: 'platform' }, ensure: 'present', databaseReclaimPolicy: 'retain' },
    });
    // Its volumes bind through the platform's default class, which exists before the cluster does.
    const storage = find('incluster.storage-class', 'StorageClass');
    expect(rendered(storage)).toMatchObject({
      metadata: { name: 'gp3', annotations: { 'storageclass.kubernetes.io/is-default-class': 'true' } },
      provisioner: 'ebs.csi.aws.com', parameters: { type: 'gp3', encrypted: 'true' }, volumeBindingMode: 'WaitForFirstConsumer',
    });
    expect(closure(find('incluster.postgres', 'Cluster').LogicalId).has(storage.LogicalId)).toBe(true);
  });

  test('backups: WAL archiving and a scheduled base backup to the cluster\'s prefix, after its Pod Identity association', () => {
    const scheduled = rendered(find('incluster.postgres', 'ScheduledBackup'));
    expect(scheduled.metadata).toEqual({ name: 'platform-base', namespace: 'platform-postgres' });
    expect(scheduled.spec).toEqual({ cluster: { name: 'platform' }, schedule: '0 0 3 * * *', method: 'barmanObjectStore', immediate: true, backupOwnerReference: 'self' });
    const cluster = find('incluster.postgres', 'Cluster').LogicalId;
    expect(closure(find('incluster.postgres', 'ScheduledBackup').LogicalId).has(cluster)).toBe(true);
    // The instances' service account has its role before the first WAL is archived.
    expect(closure(cluster).has('postgres.backup.pod-identity')).toBe(true);
    // No credential, key or secret reference: only the injected Pod Identity.
    expect(JSON.stringify(rendered(find('incluster.postgres', 'Cluster')).spec.backup)).not.toMatch(/accessKeyId|secretAccessKey|sessionToken/u);
  });

  test('a recreate with restore bootstraps from the earlier generation\'s object store and archives to a new one', async () => {
    const restored = await compileStack(fullInClusterPlan({ ...backup, generation: 2, restoreFromGeneration: 1, restoreFromBackupId: '20261119T083010' }));
    const shared = restored.filter(({ Type, LogicalId }) => Type === 'TypeKro.KroResource' && LogicalId.startsWith('incluster.postgres.')).map(rendered).find(({ kind }) => kind === 'Cluster');
    if (!shared) throw new Error('the restored plan renders no Cluster');
    expect(shared.spec.bootstrap).toEqual({ recovery: { source: 'platform-g1', database: 'platform', owner: 'platform', recoveryTarget: { backupID: '20261119T083010' } } });
    expect(shared.spec.externalClusters).toEqual([{ name: 'platform-g1', barmanObjectStore: objectStore('platform-g1') }]);
    expect(shared.spec.backup.barmanObjectStore).toEqual({ ...objectStore('platform-g2'), data: { compression: 'gzip', immediateCheckpoint: true } });
  }, 60_000);

  test('the shared server keeps the PostgreSQL connection default unless the platform sizes it', async () => {
    expect(rendered(find('incluster.postgres', 'Cluster')).spec.postgresql.parameters).not.toHaveProperty('max_connections');
    const sized = (await compileStack(fullInClusterPlan(backup, undefined, [], { maxConnections: 300 })))
      .filter(({ Type, LogicalId }) => Type === 'TypeKro.KroResource' && LogicalId.startsWith('incluster.postgres.')).map(rendered).find(({ kind }) => kind === 'Cluster');
    expect(sized?.spec.postgresql).toMatchObject({ parameters: { max_connections: '300' } });
    for (const maxConnections of [0, 9, 2.5, 20_000]) {
      expect(() => fullInClusterPlan(backup, undefined, [], { maxConnections })).toThrow(/(?:maxConnections must be an integer from 10 to 10000|leaves 0 for pooled traffic)/u);
    }
  }, 60_000);

  test('the CloudNativePG composition refuses to archive over the server it restores from', async () => {
    const postgresSpec = plan.resources.find(({ id }) => id === 'incluster.postgres')?.configuration.spec as { backup: { serverName: string } };
    const input = { resourceId: 'incluster.postgres', spec: { ...postgresSpec, backup: { ...postgresSpec.backup, restoreFromServerName: postgresSpec.backup.serverName } }, output: (value: string) => value, plan: { strict: true } as const };
    const cnpg = applicationTypeKroPlatformCompositions['cnpg-postgres'];
    if (!cnpg) throw new Error('cnpg-postgres is not a built-in composition');
    await expect(cnpg.render(input)).rejects.toThrow(/would archive over the backups it restores from \(platform-g1\)/u);
  });

  test('each product database gets a setup Job finishing what CloudNativePG cannot declare, with no secret and no AWS role', () => {
    const script = rendered(find('incluster.postgres-tenants', 'ConfigMap'));
    expect(script.data['setup.sql']).toBe(applicationAwsPostgresTenantDatabaseScript({ application: 'alpha', environment: 'staging', database: 'alpha_staging_main', connectionLimit: -1 }));
    const setup = rendered(find('incluster.postgres-tenants', 'Job'));
    expect(setup.metadata.name).toMatch(/^tenant-setup-alpha-staging-main-[0-9a-f]{8}$/u);
    expect(script.metadata.name).toBe(setup.metadata.name);
    const pod = setup.spec.template.spec;
    expect(pod).toMatchObject({ serviceAccountName: 'tenant-setup', restartPolicy: 'Never', ...placement, securityContext: { runAsUser: 26, runAsGroup: 26, fsGroup: 26 } });
    // No connection secret to read or create: the roles and their passwords are CloudNativePG's.
    expect(pod.initContainers).toEqual([]);
    const [database] = pod.containers;
    expect(database.command).toEqual(['psql', '-X', '-v', 'ON_ERROR_STOP=1', '-f', '/setup/setup.sql']);
    expect(database.env.find(({ name }: { name: string }) => name === 'PGPASSWORD')).toEqual({ name: 'PGPASSWORD', valueFrom: { secretKeyRef: { name: 'platform-superuser', key: 'password' } } });
    expect(database.securityContext).toMatchObject({ runAsNonRoot: true, readOnlyRootFilesystem: true, allowPrivilegeEscalation: false });
    // It runs once the cluster and its Database resource exist; only the installation's Job has an AWS role.
    expect([...closure(find('incluster.postgres-tenants', 'Job').LogicalId)]).toEqual(expect.arrayContaining([
      find('incluster.postgres', 'Cluster').LogicalId, find('incluster.postgres', 'Database').LogicalId, find('incluster.postgres-tenants', 'ConfigMap').LogicalId,
    ]));
    const [, installation] = all('incluster.postgres-tenants', 'Job').map(rendered);
    expect(installation?.spec.template.spec.initContainers.map(({ name }: { name: string }) => name)).toEqual(['connection-secret']);
  });

  test('a database generation reset is two applies with one Database object at a time, and only the reset database changes', async () => {
    const rights = { product: 'alpha', environment: 'staging', id: 'rights' } as const;
    const resources = async (extra: ApplicationAwsPlatformTenantDatabase) => {
      const stack = await compileStack(fullInClusterPlan(backup, undefined, [extra]));
      const of = (prefix: string, kind: string) => stack.filter(({ Type, LogicalId }) => Type === 'TypeKro.KroResource' && LogicalId.startsWith(`${prefix}.`)).map(rendered).filter((object) => object.kind === kind);
      const databases = of('incluster.postgres', 'Database').map(({ metadata, spec }) => ({ name: metadata.name, database: spec.name, ensure: spec.ensure, reclaim: spec.databaseReclaimPolicy }));
      const jobs = of('incluster.postgres-tenants', 'Job').map(({ metadata }) => metadata.name as string);
      return { databases, jobs };
    };
    const jobFor = (jobs: readonly string[], database: string) => jobs.find((name) => name.startsWith(`tenant-setup-${database}-`));
    const entry = (name: string, ensure: string) => ({ name, database: 'alpha_staging_rights', ensure, reclaim: 'retain' });
    const before = await resources(rights);
    expect(before.databases).toEqual([
      { name: 'alpha-staging-main', database: 'alpha_staging_main', ensure: 'present', reclaim: 'retain' }, entry('alpha-staging-rights', 'present'),
    ]);
    // Apply 1 drops the earlier generation's database through its own object and runs no setup Job for it.
    const dropped = await resources({ ...rights, generation: 2, allowDataReset: true });
    expect(dropped.databases).toEqual([before.databases[0], entry('alpha-staging-rights', 'absent')]);
    expect(jobFor(dropped.jobs, 'alpha-staging-rights')).toBeUndefined();
    expect(jobFor(dropped.jobs, 'alpha-staging-main')).toBe(jobFor(before.jobs, 'alpha-staging-main'));
    // Apply 2 declares only the new generation's object, present, and its setup Job has a new digest.
    const created = await resources({ ...rights, generation: 2, previousGeneration: 2 });
    expect(created.databases).toEqual([before.databases[0], entry('alpha-staging-rights-g2', 'present')]);
    expect(jobFor(created.jobs, 'alpha-staging-rights')).toBeDefined();
    expect(jobFor(created.jobs, 'alpha-staging-rights')).not.toBe(jobFor(before.jobs, 'alpha-staging-rights'));
    expect(jobFor(created.jobs, 'alpha-staging-main')).toBe(jobFor(before.jobs, 'alpha-staging-main'));
  }, 120_000);

  test('a tenant installation uses the existing setup Job with its own scoped database login', async () => {
    const target = fullInClusterPlan(backup, undefined, [{ product: 'alpha', environment: 'staging', id: 'identity', installation: true }]);
    const resources = (await compileStack(target)).filter(({ Type, LogicalId }) => Type === 'TypeKro.KroResource' && LogicalId.startsWith('incluster.postgres-tenants.'));
    const objects = resources.map(rendered);
    const job = objects.find(({ kind, metadata }) => kind === 'Job' && metadata.name.startsWith('tenant-setup-alpha-staging-identity-'));
    expect(job?.spec.template.spec.initContainers[0].env).toEqual(expect.arrayContaining([
      { name: 'SECRET_NAME', value: '/alpha/staging/postgres/installations/identity' },
      { name: 'ROLE', value: expect.stringMatching(/^archimancy_i_[a-f0-9]{24}$/u) },
      { name: 'DATABASE', value: 'alpha_staging_identity' },
    ]));
    const sql = objects.find(({ kind, metadata }) => kind === 'ConfigMap' && metadata.name === job?.metadata.name)?.data['setup.sql'];
    expect(sql).toContain("CONNECTION LIMIT %s'");
    expect(sql).toContain('REVOKE ALL ON DATABASE %I FROM PUBLIC');
  });

  test('a recreate restores each wildcard certificate from the retained tier before its Certificate exists, and saves every issued one', () => {
    const store = rendered(find('incluster.envoy-gateway', 'SecretStore'));
    expect(store).toMatchObject({
      metadata: { name: 'retained', namespace: 'platform-gateway' },
      spec: { provider: { aws: { service: 'SecretsManager', region: 'us-east-1', role: '<output://secrets.certificates/roleArn>' } } },
    });
    const restoreResource = find('incluster.envoy-gateway', 'ExternalSecret');
    const restore = rendered(restoreResource);
    const remoteKey = '/example-platform/retained/certificates/wildcard-staging';
    expect(restore.spec).toEqual({
      refreshPolicy: 'CreatedOnce',
      refreshInterval: '1m',
      secretStoreRef: { kind: 'SecretStore', name: 'retained' },
      target: {
        name: 'wildcard-staging',
        creationPolicy: 'Orphan',
        deletionPolicy: 'Retain',
        template: {
          type: 'kubernetes.io/tls',
          metadata: {
            annotations: {
              'cert-manager.io/certificate-name': 'wildcard-staging',
              'cert-manager.io/issuer-name': 'letsencrypt-staging',
              'cert-manager.io/issuer-kind': 'ClusterIssuer',
              'cert-manager.io/issuer-group': 'cert-manager.io',
              'cert-manager.io/alt-names': '*.staging.example.test',
            },
          },
        },
      },
      data: ['tls.crt', 'tls.key'].map((key) => ({ secretKey: key, remoteRef: { key: remoteKey, property: key } })),
    });
    const save = find('incluster.envoy-gateway', 'PushSecret');
    expect(rendered(save).spec).toEqual({
      refreshInterval: '1h',
      updatePolicy: 'Replace',
      deletionPolicy: 'None',
      secretStoreRefs: [{ kind: 'SecretStore', name: 'retained' }],
      selector: { secret: { name: 'wildcard-staging' } },
      data: ['tls.crt', 'tls.key'].map((key) => ({ match: { secretKey: key, remoteRef: { remoteKey, property: key } } })),
    });
    // Order: store, then the restore attempt, then the Certificate, then the save; the Gateway waits for the Certificate.
    const issued = find('incluster.envoy-gateway', 'Certificate').LogicalId;
    expect(closure(restoreResource.LogicalId).has(find('incluster.envoy-gateway', 'SecretStore').LogicalId)).toBe(true);
    expect(closure(issued).has(restoreResource.LogicalId)).toBe(true);
    expect(closure(save.LogicalId).has(issued)).toBe(true);
    expect(closure(find('incluster.envoy-gateway', 'Gateway', 'internal').LogicalId).has(issued)).toBe(true);
    // The store exists only after the External Secrets controller and its admission policy.
    expect(closure(find('incluster.envoy-gateway', 'SecretStore').LogicalId).has(find('incluster.external-secrets', 'HelmRelease').LogicalId)).toBe(true);
  });

  test('the saved certificate secret is retained, encrypted, tagged for External Secrets and created with no value', () => {
    const secret = byId.get('retained.certificate.staging');
    expect(secret?.Type).toBe('AWS.SecretsManager.Secret');
    expect(secret?.RemovalPolicy).toBe('retain');
    const props = secret?.Props as Record<string, unknown>;
    expect(props.name).toBe('/example-platform/retained/certificates/wildcard-staging');
    expect(Object.keys(Output.upstreamAny(props.kmsKeyId))).toEqual(['retained.encryption-key']);
    expect((props.tags as Record<string, string>)['managed-by']).toBe('external-secrets');
    // No apply ever writes a value over the saved certificate.
    expect(props).not.toHaveProperty('secretString');
    expect(props).not.toHaveProperty('generateSecretString');
  });

  test('the event log runs NATS JetStream at the published service, three servers spread over zones on the stable nodes', () => {
    const release = rendered(find('incluster.event-log', 'HelmRelease', 'nats'));
    expect(release.metadata).toMatchObject({ name: 'nats', namespace: 'platform-nats' });
    expect(release.spec.chart.spec).toMatchObject({ chart: 'nats', version: '2.14.0' });
    expect(release.spec.values).toMatchObject({
      fullnameOverride: 'nats',
      natsBox: { enabled: false },
      config: {
        cluster: { enabled: true, replicas: 3 },
        jetstream: { enabled: true, fileStore: { enabled: true, pvc: { enabled: true, size: '5Gi', storageClassName: 'gp3' } } },
      },
      container: { merge: { resources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { memory: '512Mi' } } } },
      podTemplate: {
        merge: { spec: placement },
        topologySpreadConstraints: {
          'topology.kubernetes.io/zone': { maxSkew: 1, whenUnsatisfiable: 'DoNotSchedule' },
          'kubernetes.io/hostname': { maxSkew: 1, whenUnsatisfiable: 'DoNotSchedule' },
        },
      },
      statefulSet: { merge: { spec: { persistentVolumeClaimRetentionPolicy: { whenDeleted: 'Delete' } } } },
    });
    // Operator mode: the issued public configuration becomes a chart ConfigMap file
    // included by nats.conf, and it resolves from the operator resource at apply.
    expect(release.spec.values.config.merge).toEqual({ '00$include': 'operator.conf' });
    expect(release.spec.values.podTemplate.configChecksumAnnotation).toBe(true);
    expect(release.spec.values.configMap.merge.data['operator.conf']).toBe('<output://retained.event-log.operator/serverConfig>');
    expect(closure(find('incluster.event-log', 'HelmRelease', 'nats').LogicalId).has('retained.event-log.operator')).toBe(true);
    expect(rendered(find('incluster.event-log', 'Namespace', 'platform-nats')).metadata.name).toBe('platform-nats');
    // The servers' volumes need the default StorageClass, and every chart waits for Flux.
    expect(closure(find('incluster.event-log', 'HelmRelease', 'nats').LogicalId).has(find('incluster.storage-class', 'StorageClass').LogicalId)).toBe(true);
  });

  test('the event log operator generates its seeds once into retained secrets and keeps only public output', () => {
    const operator = byId.get('retained.event-log.operator');
    expect(operator?.Type).toBe('Archimancy.AWS.EventLogOperator');
    expect(operator?.RemovalPolicy).toBe('retain');
    const props = operator?.Props as Record<string, unknown>;
    expect(Object.keys(Output.upstreamAny(props.encryptionKeyArn))).toEqual(['retained.encryption-key']);
    expect(props).toMatchObject({
      operator: { name: 'example-platform', secretName: '/example-platform/retained/event-log/operator' },
      systemAccount: { secretName: '/example-platform/retained/event-log/system-account' },
      accounts: [{ name: 'orders', subjectPrefix: 'orders', secretName: '/example-platform/retained/event-log/accounts/orders' }],
    });
    expect(JSON.stringify(props)).not.toMatch(/S[OAU][A-Z2-7]{56}/u);
  });

  test('the workflow engine setup generates its keys once into retained secrets and projects them, before Hatchet starts', () => {
    const setupJob = find('incluster.workflow-engine-setup', 'Job');
    const pod = rendered(setupJob).spec.template.spec;
    expect(pod).toMatchObject({ serviceAccountName: 'workflow-engine-setup', ...placement });
    expect(pod.initContainers.map(({ name, image }: { name: string; image: string }) => `${name}:${image}`)).toEqual([
      'read:public.ecr.aws/aws-cli/aws-cli:2.41.1',
      'keysets:ghcr.io/hatchet-dev/hatchet/hatchet-lite:v0.94.10',
    ]);
    const [read, keysets] = pod.initContainers as { command: string[]; env?: { name: string; value: string }[] }[];
    const store = pod.containers[0] as { command: string[]; env: { name: string; value: string }[] };
    const env = Object.fromEntries(store.env.map(({ name, value }) => [name, value]));
    expect(env).toMatchObject({
      SECRET_KEYSETS: '/example-platform/retained/workflow-engine/keysets',
      SECRET_ADMIN: '/example-platform/retained/workflow-engine/admin',
      KMS_KEY: '<output://retained.encryption-key/keyArn>',
      ADMIN_EMAIL: 'workflows@example.test',
    });
    // Keys are generated only when their secret is missing, and an existing secret is never written over.
    expect(read?.command[2]).toContain('describe-secret');
    expect(keysets?.command[2]).toMatch(/if \[ ! -e \/work\/has-keysets \]; then[\s\S]*\/hatchet-admin keyset create-local-keys --key-dir \/work\/keys/u);
    expect(store.command[2]).toContain('create-secret');
    expect(store.command[2]).toContain('ResourceExistsException');
    expect(store.command[2]).not.toMatch(/put-secret-value|update-secret/u);
    // The engine reads its database connection and keys from two projected Secrets.
    const projections = all('incluster.workflow-engine-setup', 'ExternalSecret').map(rendered);
    expect(projections.map(({ metadata, spec }) => ({ name: metadata.name, keys: Object.keys(spec.target.template.data).sort(), from: spec.dataFrom }))).toEqual([
      {
        name: 'workflow-engine-database',
        keys: ['DATABASE_POSTGRES_DB_NAME', 'DATABASE_POSTGRES_HOST', 'DATABASE_POSTGRES_PASSWORD', 'DATABASE_POSTGRES_PORT', 'DATABASE_POSTGRES_SSL_MODE', 'DATABASE_POSTGRES_USERNAME', 'DATABASE_URL'],
        from: [{ extract: { key: '/example-platform/platform/postgres/workflow-engine' } }],
      },
      {
        name: 'workflow-engine-server',
        keys: ['ADMIN_EMAIL', 'ADMIN_PASSWORD', 'SERVER_AUTH_COOKIE_SECRETS', 'SERVER_ENCRYPTION_JWT_PRIVATE_KEYSET', 'SERVER_ENCRYPTION_JWT_PUBLIC_KEYSET', 'SERVER_ENCRYPTION_MASTER_KEYSET'],
        from: [{ extract: { key: '/example-platform/retained/workflow-engine/keysets' } }, { extract: { key: '/example-platform/retained/workflow-engine/admin' } }],
      },
    ]);
    const release = find('incluster.workflow-engine', 'HelmRelease');
    expect(rendered(release).metadata).toMatchObject({ name: 'hatchet', namespace: 'platform-hatchet' });
    expect(rendered(release).spec.values).toMatchObject({
      postgres: { enabled: false },
      rabbitmq: { enabled: false },
      sharedConfig: { image: { tag: 'v0.94.10' }, env: { SERVER_MSGQUEUE_KIND: 'postgres' } },
      api: { ...placement, replicaCount: 1, workerTokenJob: { enabled: false }, envFrom: [{ secretRef: { name: 'hatchet-shared-config' } }, { secretRef: { name: 'workflow-engine-database' } }, { secretRef: { name: 'workflow-engine-server' } }] },
      engine: { ...placement, replicaCount: 1 },
      frontend: { enabled: false },
    });
    // Order: the namespace's store, the setup role, the engine's database, then the setup, then Hatchet.
    const setupClosure = closure(setupJob.LogicalId);
    for (const needed of ['workflow-engine.setup.pod-identity', find('incluster.platform-secret-stores', 'SecretStore', 'retained').LogicalId, ...all('incluster.postgres-tenants', 'Job').map(({ LogicalId }) => LogicalId)]) {
      expect({ needed, before: setupClosure.has(needed) }).toEqual({ needed, before: true });
    }
    expect(closure(release.LogicalId).has(setupJob.LogicalId)).toBe(true);
    for (const projection of all('incluster.workflow-engine-setup', 'ExternalSecret')) expect(closure(release.LogicalId).has(projection.LogicalId)).toBe(true);
    // The engine's own database: an owner login role and the database it owns, no framework objects.
    const scripts = all('incluster.postgres-tenants', 'ConfigMap').map((resource) => String(rendered(resource).data['setup.sql']));
    const installation = scripts.find((script) => script.includes("'workflow_engine'"));
    expect(installation).toContain("CREATE DATABASE %I OWNER %I', 'workflow_engine', 'workflow_engine'");
    expect(installation).not.toContain('archimancy');
  });

  test('the Envoy Gateway composition refuses an HTTPS listener without certificates', async () => {
    const input = (spec: object) => ({ resourceId: 'incluster.envoy-gateway', spec, output: (value: string) => value, plan: { strict: true } as const });
    const gatewaySpec = plan.resources.find(({ id }) => id === 'incluster.envoy-gateway')?.configuration.spec as { gateways: { certificates: unknown[] }[] };
    const broken = { ...gatewaySpec, gateways: gatewaySpec.gateways.map((entry) => ({ ...entry, certificates: [] })) };
    const envoy = applicationTypeKroPlatformCompositions['envoy-gateway'];
    if (!envoy) throw new Error('envoy-gateway is not registered');
    await expect(envoy.render(input(broken))).rejects.toThrow(/gateway internal needs certificates exactly when its listener is HTTPS/u);
  });

  test('order: Flux waits for the add-ons only, and its CRDs come before its controllers', () => {
    const addons = ['addon.aws-ebs-csi-driver', 'addon.coredns', 'addon.eks-pod-identity-agent', 'addon.kube-proxy', 'addon.vpc-cni'];
    for (const controller of all('incluster.flux', 'Deployment')) {
      const before = [...closure(controller.LogicalId)];
      expect(before).toEqual(expect.arrayContaining([...addons, 'cluster', ...all('incluster.flux', 'CustomResourceDefinition').map(({ LogicalId }) => LogicalId), find('incluster.flux', 'Namespace').LogicalId]));
      // Flux depends on nothing else in the cluster tier and on no Pod Identity association.
      expect(before.filter((id) => (id.startsWith('incluster.') && !id.startsWith('incluster.flux.')) || id.endsWith('.pod-identity'))).toEqual([]);
    }
  });

  test('order: every HelmRelease and HelmRepository waits for the Flux controllers', () => {
    const fluxControllers = all('incluster.flux', 'Deployment').map(({ LogicalId }) => LogicalId);
    const charts = kro().filter((resource) => !resource.LogicalId.startsWith('incluster.flux.') && ['HelmRelease', 'HelmRepository'].includes(rendered(resource).kind));
    // Thirteen, plus the event log's NATS and NACK charts and the workflow engine's chart, with their repositories.
    expect(charts.length).toBe(21);
    for (const chart of charts) expect([...closure(chart.LogicalId)]).toEqual(expect.arrayContaining(fluxControllers));
  });

  test('order: Karpenter and External Secrets wait for their association, then controller, then capacity or store', () => {
    const controller = find('incluster.karpenter-spot-pool', 'HelmRelease', 'karpenter').LogicalId;
    const crds = find('incluster.karpenter-spot-pool', 'HelmRelease', 'karpenter-crd').LogicalId;
    const nodeClass = find('incluster.karpenter-spot-pool', 'EC2NodeClass').LogicalId;
    const pool = find('incluster.karpenter-spot-pool', 'NodePool').LogicalId;
    expect([...closure(controller)]).toEqual(expect.arrayContaining([crds, 'karpenter.pod-identity', 'karpenter.interruption-queue', 'cluster']));
    expect([...closure(nodeClass)]).toEqual(expect.arrayContaining([controller, 'karpenter.node-role']));
    expect(closure(pool).has(nodeClass)).toBe(true);
    expect(closure(controller).has(nodeClass)).toBe(false);
    const release = find('incluster.external-secrets', 'HelmRelease').LogicalId;
    expect([...closure(release)]).toEqual(expect.arrayContaining(['secrets.external-secrets.pod-identity', find('incluster.external-secrets', 'HelmRepository').LogicalId]));
  });

  test('teardown stall: the Karpenter NodePool and EC2NodeClass are deleted, finalizers included, before any egress or IAM they need', () => {
    // An id deleted after the resource is in its closure (everything it waits for on create).
    const nodeClass = find('incluster.karpenter-spot-pool', 'EC2NodeClass').LogicalId;
    const pool = find('incluster.karpenter-spot-pool', 'NodePool').LogicalId;
    const controller = find('incluster.karpenter-spot-pool', 'HelmRelease', 'karpenter').LogicalId;
    // The NodeClass finalizer has Karpenter's controller call IAM through the NAT instance: private default
    // route and associations, the NAT group, and the public route and associations the NAT instance forwards through.
    const egress = [
      'foundation.nat.group', 'foundation.internet-gateway',
      'foundation.route.private-default', 'foundation.route-table.private',
      'foundation.route.public-default', 'foundation.route-table.public',
      ...[1, 2, 3].flatMap((zone) => [`foundation.subnet.private.${zone}.route-table-association`, `foundation.subnet.public.${zone}.route-table-association`]),
    ];
    // And the IAM it reaches: the controller's pod identity and role, and the node role the instance profile is made from.
    const iam = ['karpenter.pod-identity', 'karpenter.controller-role', 'karpenter.node-role', 'karpenter.node-access-entry'];
    for (const id of [pool, nodeClass]) {
      const deletedAfter = closure(id);
      expect({ id, missing: [...egress, ...iam].filter((needed) => !deletedAfter.has(needed)) }).toEqual({ id, missing: [] });
    }
    // The NodeClass goes before the controller that runs its finalizer.
    expect(closure(nodeClass).has(controller)).toBe(true);
    // The NAT group in turn waits for the public route and associations (deleted only after it), and the node group for the NAT.
    const nat = byId.get('foundation.nat.group')?.Props as Record<string, unknown>;
    expect(Object.keys(Output.upstreamAny(nat.tags)).sort()).toEqual([
      'foundation.internet-gateway', 'foundation.nat.interface', 'foundation.route.public-default',
      'foundation.subnet.public.1.route-table-association', 'foundation.subnet.public.2.route-table-association', 'foundation.subnet.public.3.route-table-association',
    ]);
  });

  test('order: the association and add-ons, then the controller, then the issuers', () => {
    const addons = ['addon.aws-ebs-csi-driver', 'addon.coredns', 'addon.eks-pod-identity-agent', 'addon.kube-proxy', 'addon.vpc-cni'];
    for (const [prefix, association] of [['incluster.cert-manager', 'dns.cert-manager.pod-identity'], ['incluster.external-dns', 'dns.external-dns.pod-identity']] as const) {
      const release = find(prefix, 'HelmRelease').LogicalId;
      const before = closure(release);
      expect([...before]).toEqual(expect.arrayContaining([association, ...addons, 'cluster', find(prefix, 'Namespace').LogicalId, find(prefix, 'HelmRepository').LogicalId]));
      // The association itself never waits for in-cluster resources.
      expect([...closure(association)].some((id) => id.startsWith('incluster.'))).toBe(false);
    }
    const certRelease = find('incluster.cert-manager', 'HelmRelease').LogicalId;
    for (const issuer of kro().filter((resource) => resource.LogicalId.startsWith('incluster.cert-manager.') && rendered(resource).kind === 'ClusterIssuer')) {
      const environment = rendered(issuer).metadata.name.replace('letsencrypt-', '');
      expect([...closure(issuer.LogicalId)]).toEqual(expect.arrayContaining([certRelease, 'dns.cert-manager.pod-identity', `retained.zone.${environment}.public`]));
      expect(closure(certRelease).has(issuer.LogicalId)).toBe(false);
    }
    const dnsRelease = find('incluster.external-dns', 'HelmRelease').LogicalId;
    expect([...closure(dnsRelease)]).toEqual(expect.arrayContaining(['retained.zone.prod.public', 'retained.zone.staging.private']));
  });

  test('no rendered object names the parent zone', () => {
    const values = kro().flatMap((resource) => leaves(rendered(resource)));
    expect(values.length).toBeGreaterThan(20);
    expect(values.filter((value) => /(?:^|[=,\s])example\.test\.?$/u.test(value) && !/\.example\.test\.?$/u.test(value))).toEqual([]);
    expect(values.filter((value) => value.includes('hostedzone/'))).toEqual([]);
  });

  test('a composition with no registered implementation is refused, not skipped', async () => {
    const full = fullInClusterPlan();
    const unregistered = { ...full, resources: full.resources.map((resource) => resource.id === 'incluster.flux'
      ? { ...resource, configuration: { ...resource.configuration, composition: 'not-registered' } }
      : resource) };
    await expect(compileStack(unregistered, {})).rejects.toThrow(/incluster\.flux names not-registered, which has no registered implementation/u);
  });
});
