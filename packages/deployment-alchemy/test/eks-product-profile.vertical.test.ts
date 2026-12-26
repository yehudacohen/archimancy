// typecast-file-boundary: the offline test reads Alchemy's compiled stack records and TypeKro's encoded execution records.

import * as Output from 'alchemy/Output';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import type { ApplicationEksProductPlan } from '../../deployment-compiler/src/eks-product-plan.js';
import { compileApplicationEksProductPlan } from '../../deployment-compiler/src/eks-product-plan.js';
import { neutralPlatformOutputs } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import { neutralIdentity, neutralIdentityPlatformOutputs, neutralProductSpec } from '../../deployment-compiler/test/fixtures/eks-product-spec.js';
import { applicationAwsNativeResourceDeclarations } from '../src/aws-native-resources.js';
import { assertApplicationAwsMachineCredentialRevisions } from '../src/aws-platform-deployment.js';
import {
  awaitedApplicationAwsTypeKroCompositions,
  extractIngressLoadBalancerHostname,
} from '../src/aws-typekro-composition.js';
import { compileStack, type DeclaredResource, leaves, removeStackRoots, rendered } from './fixtures/offline-typekro-stack.js';

vi.mock('alchemy/AlchemyContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists this factory before ordinary imports; load Layer here to avoid an uninitialized namespace.
  const layer = await import('effect/Layer');
  return { ...actual, AlchemyContextLive: layer.succeed(actual.AlchemyContext, { dotAlchemy: 'inert-product-plan', dev: false, adopt: false }) };
});
vi.mock('alchemy/Util/ConfigProvider', () => ({
  loadConfigProvider: () => { throw new Error('Ambient configuration must not be loaded'); },
}));

afterEach(removeStackRoots);

const products: Record<string, { profile: ApplicationEksProductPlan; declared: readonly DeclaredResource[] }> = {};
const kro = (product: string) => (products[product]?.declared ?? []).filter(({ Type }) => Type === 'TypeKro.KroResource');
const objects = (product: string) => kro(product).map(rendered);
const ofKind = (product: string, kind: string) => objects(product).filter((object) => object.kind === kind);

beforeAll(async () => {
  const outputs = neutralPlatformOutputs();
  // Two products in one environment: the second checks isolation between tenants.
  for (const spec of [neutralProductSpec(), neutralProductSpec({ product: 'chirp', databases: [], secrets: [], uses: { eventLog: 'jetstream' }, internetEgress: true })]) {
    const profile = compileApplicationEksProductPlan(outputs, spec);
    // Built-in compositions only: the product profile needs no test registration.
    products[spec.product] = { profile, declared: await compileStack(profile.plan, {}) };
  }
  // A platform that also publishes its Service range.
  const withService = compileApplicationEksProductPlan(
    { ...outputs, cluster: { ...outputs.cluster, serviceCidr: '10.100.0.0/16' } },
    neutralProductSpec({ product: 'reports', databases: [], secrets: [] }),
  );
  products.reports = { profile: withService, declared: await compileStack(withService.plan, {}) };
}, 60_000);

describe('EKS product profile in the Alchemy graph', () => {
  test('generates and retains a declared product Secret before its projection', async () => {
    const outputs = neutralPlatformOutputs();
    const product = neutralProductSpec({ databases: [], secrets: [
      { id: 'cursor', keys: ['key'], generate: { characters: 48 } },
      { id: 'session', keys: ['cookie-secret'] },
    ] });
    const { plan, bindings } = compileApplicationEksProductPlan(outputs, product);
    const declared = await compileStack(plan, {});
    const secrets = declared.filter(({ Type }) => Type === 'AWS.SecretsManager.Secret');
    expect(secrets).toHaveLength(1);
    expect(secrets[0]).toMatchObject({ LogicalId: 'product.secret.cursor', RemovalPolicy: 'retain', Props: {
      name: '/guestbook/staging/cursor', kmsKeyId: outputs.retained.encryptionKeyArn,
      generateSecretString: { generateStringKey: 'key', PasswordLength: 48, ExcludePunctuation: true },
    } });
    expect(plan.edges).toContainEqual({ from: 'product.secret.cursor', to: 'product.secrets', relationship: 'requiresReady' });
    const reader = plan.resources.find(({ id }) => id === 'product.secrets-reader');
    expect(reader?.configuration.statements).toEqual(expect.arrayContaining([expect.objectContaining({
      actions: ['kms:Decrypt'], resources: [outputs.retained.encryptionKeyArn],
    })]));
    expect(declared.filter(({ Type }) => Type === 'TypeKro.KroResource').map(rendered)).toContainEqual(expect.objectContaining({
      kind: 'ExternalSecret', spec: expect.objectContaining({ data: [{ secretKey: 'key', remoteRef: { key: '/guestbook/staging/cursor', property: 'key' } }] }),
    }));
    expect(bindings.secrets[0]).toEqual({ id: 'cursor', name: 'guestbook-cursor', keys: ['key'] });
    expect(() => compileApplicationEksProductPlan(outputs, { ...product, secrets: [
      { id: 'cursor', keys: ['key', 'salt'], generate: { characters: 48 } },
    ] })).toThrow(/generated secret cursor needs one key/u);
  }, 60_000);

  test('projects the resolved machine credential ARN and orders its Hydra registration', async () => {
    const key = { client: 'event-reader', revision: 1 };
    const outputs = neutralIdentityPlatformOutputs();
    const producer = neutralProductSpec({
      identity: neutralIdentity,
      machineIdentity: { grants: [{ ...key, consumer: 'reports', role: 'entry-reader', scopes: ['entries:read'] }] },
    });
    const consumer = neutralProductSpec({ product: 'reports', machineIdentity: { clients: [{ ...key, producer: 'guestbook' }] } });
    const { plan, bindings, machineHistory } = compileApplicationEksProductPlan(outputs, producer, [consumer]);
    const clientId = bindings.machineIdentity?.grants[0]?.clientId;
    expect(clientId).toMatch(/^machine-[a-f0-9]{32}$/u);
    const declared = await compileStack(plan, {});
    const credential = declared.find(({ LogicalId }) => LogicalId === `product.identity.${clientId}`);
    expect(credential?.Props).toMatchObject({
      name: `/reports/staging/identity/${clientId}`,
      generateSecretString: { secretStringTemplate: JSON.stringify({ CLIENT_ID: clientId }), generateStringKey: 'CLIENT_SECRET' },
      tags: { 'archimancy.com/machine-credential-status': 'active' },
    });
    const authority = { accountId: outputs.platform.accountId, region: outputs.platform.region };
    const remoteStatus = vi.fn(async () => 'retired');
    await expect(assertApplicationAwsMachineCredentialRevisions(authority, plan, remoteStatus)).rejects.toThrow('PRODUCT_MACHINE_REVISION_RETIRED');
    expect(remoteStatus).toHaveBeenCalledExactlyOnceWith(authority, `/reports/staging/identity/${clientId}`);
    const retired = compileApplicationEksProductPlan(outputs, producer, [neutralProductSpec({ product: 'reports' })], machineHistory);
    const retiredSecret = (await compileStack(retired.plan, {})).find(({ LogicalId }) => LogicalId === `product.identity.${clientId}`);
    expect(retiredSecret?.Props).toMatchObject({
      name: `/reports/staging/identity/${clientId}`, tags: { 'archimancy.com/machine-credential-status': 'retired' },
    });
    expect(retiredSecret?.Props).not.toHaveProperty('generateSecretString');
    const objects = declared.filter(({ Type }) => Type === 'TypeKro.KroResource').map(rendered);
    expect(objects.find(({ kind, metadata }) => kind === 'ExternalSecret' && metadata.name === clientId)).toMatchObject({
      metadata: { namespace: 'guestbook-staging' }, spec: { data: [
        { secretKey: 'CLIENT_ID', remoteRef: { key: `<output://product.identity.${clientId}/secretArn>`, property: 'CLIENT_ID' } },
        { secretKey: 'CLIENT_SECRET', remoteRef: { key: `<output://product.identity.${clientId}/secretArn>`, property: 'CLIENT_SECRET' } },
      ] },
    });
    expect(objects.find(({ kind }) => kind === 'OAuth2Client')).toMatchObject({
      metadata: { name: clientId, namespace: 'guestbook-staging' }, spec: {
        grantTypes: ['client_credentials'], scopeArray: ['entries:read'], audience: ['https://guestbook.staging.example.test'],
        secretName: clientId, tokenEndpointAuthMethod: 'client_secret_basic', deletionPolicy: 'delete',
        tokenLifespans: { client_credentials_grant_access_token_lifespan: '5m' },
        metadata: { archimancySecretSource: { store: 'secrets-manager', key: `<output://product.identity.${clientId}/secretArn>` } },
      },
    });
    const ssmProducer = neutralProductSpec({
      identity: neutralIdentity,
      workloadSecretStore: 'ssm-parameter-store',
      machineIdentity: { grants: [{ ...key, consumer: 'reports', role: 'entry-reader', scopes: ['entries:read'] }] },
    });
    const ssmPlan = compileApplicationEksProductPlan(outputs, ssmProducer, [consumer]);
    const ssmObjects = (await compileStack(ssmPlan.plan, {})).filter(({ Type }) => Type === 'TypeKro.KroResource').map(rendered);
    expect(ssmObjects.find(({ kind }) => kind === 'OAuth2Client')).toMatchObject({
      metadata: { name: clientId, namespace: 'guestbook-staging' }, spec: {
        secretName: clientId,
        metadata: { archimancySecretSource: { store: 'ssm-parameter-store', key: `<output://product.identity.${clientId}/name>` } },
      },
    });
    expect(plan.edges).toContainEqual({ from: 'product.identity', to: 'product.identity-clients', relationship: 'requiresReady' });
    expect(plan.edges).toContainEqual({ from: 'product.identity-clients', to: 'product.identity-routes', relationship: 'requiresReady' });
    expect(objects.find(({ kind, metadata }) => kind === 'NetworkPolicy' && metadata.name === 'allow-hydra-maester-kubernetes-api')).toMatchObject({
      spec: { podSelector: { matchLabels: { 'archimancy.com/identity-controller': 'hydra-maester' } }, egress: [{
        to: [{ ipBlock: { cidr: '10.32.128.0/20' } }, { ipBlock: { cidr: '10.32.144.0/20' } }],
        ports: [{ protocol: 'TCP', port: 443 }],
      }] },
    });
    const consumerPlan = compileApplicationEksProductPlan(outputs, consumer, [producer]);
    const consumerObjects = (await compileStack(consumerPlan.plan, {})).filter(({ Type }) => Type === 'TypeKro.KroResource').map(rendered);
    expect(consumerObjects.find(({ kind, metadata }) => kind === 'NetworkPolicy' && metadata.name === 'allow-machine-gateway')).toMatchObject({
      spec: { egress: [{ to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'platform-gateway' } },
        podSelector: { matchLabels: { 'gateway.envoyproxy.io/owning-gateway-name': 'internal' } } }],
      ports: [{ protocol: 'TCP', port: 10443 }] }] },
    });
    const ssmConsumer = neutralProductSpec({
      product: 'reports',
      databases: [],
      secrets: [],
      workloadSecretStore: 'ssm-parameter-store',
      machineIdentity: { clients: [{ ...key, producer: 'guestbook' }] },
    });
    const ssmConsumerPlan = compileApplicationEksProductPlan(outputs, ssmConsumer, [ssmProducer]);
    const ssmConsumerObjects = (await compileStack(ssmConsumerPlan.plan, {})).filter(({ Type }) => Type === 'TypeKro.KroResource').map(rendered);
    expect(ssmConsumerObjects.find(({ kind, metadata }) => kind === 'ExternalSecret' && metadata.name === clientId)).toMatchObject({
      spec: {
        secretStoreRef: { kind: 'SecretStore', name: 'reports-ssm' },
        data: [
          { secretKey: 'CLIENT_ID', remoteRef: { key: `/reports/staging/identity/${clientId}`, property: 'CLIENT_ID' } },
          { secretKey: 'CLIENT_SECRET', remoteRef: { key: `/reports/staging/identity/${clientId}`, property: 'CLIENT_SECRET' } },
        ],
      },
    });
    const ssmConsumerReader = ssmConsumerPlan.plan.resources.find(({ id }) => id === 'product.secrets-reader');
    const ssmConsumerStatements = Array.isArray(ssmConsumerReader?.configuration.statements) ? ssmConsumerReader.configuration.statements : [];
    expect(ssmConsumerStatements).toContainEqual({
      effect: 'Allow',
      actions: ['ssm:GetParameter', 'ssm:GetParameters'],
      resources: [`arn:aws:ssm:${outputs.platform.region}:${outputs.platform.accountId}:parameter/reports/staging/identity/${clientId}`],
    });
    expect(JSON.stringify(ssmConsumerStatements)).not.toContain('/reports/staging/*');
    expect(ssmConsumerStatements).toContainEqual({
      effect: 'Allow',
      actions: ['kms:Decrypt'],
      resources: [outputs.retained.encryptionKeyArn],
      conditions: { StringEquals: { 'kms:ViaService': `ssm.${outputs.platform.region}.amazonaws.com` } },
    });
    expect(ssmConsumerStatements).not.toContainEqual(expect.objectContaining({
      actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
    }));
  });

  test('registers the local operator and the other product reader as distinct Hydra clients', async () => {
    const operator = { client: 'register-entries', revision: 1 };
    const reader = { client: 'event-reader', revision: 1 };
    const producer = neutralProductSpec({ identity: neutralIdentity, machineIdentity: {
      grants: [
        { ...operator, consumer: 'guestbook', role: 'entries-operator', scopes: ['entries:write'] },
        { ...reader, consumer: 'reports', role: 'entry-reader', scopes: ['entries:read'] },
      ],
      clients: [{ ...operator, producer: 'guestbook' }],
    } });
    const consumer = neutralProductSpec({ product: 'reports', machineIdentity: { clients: [{ ...reader, producer: 'guestbook' }] } });
    const { bindings, plan } = compileApplicationEksProductPlan(neutralIdentityPlatformOutputs(), producer, [consumer]);
    const registered = (await compileStack(plan, {})).filter(({ Type }) => Type === 'TypeKro.KroResource').map(rendered)
      .filter(({ kind }) => kind === 'OAuth2Client');
    expect(registered.map(({ metadata }) => metadata.name).sort()).toEqual(bindings.machineIdentity?.grants.map(({ clientId }) => clientId).sort());
    expect(registered).toHaveLength(2);
  });

  test('GuestBook uses the TypeKro stack with externally synced Secrets and internal public routes', async () => {
    const { plan } = compileApplicationEksProductPlan(neutralIdentityPlatformOutputs(), neutralProductSpec({ identity: neutralIdentity }));
    const declared = await compileStack(plan, {});
    for (const [id, key, length] of [['kratos-cookie', 'value', 48], ['kratos-cipher', 'value', 32], ['hydra-system', 'value', 48], ['hydra-cookie', 'secretsCookie', 48]] as const) {
      const secret = declared.find(({ Type, LogicalId }) => Type === 'AWS.SecretsManager.Secret' && LogicalId === `product.identity.${id}`);
      expect(secret?.Props).toMatchObject({
        name: `/guestbook/staging/identity/${id}`,
        generateSecretString: { generateStringKey: key, PasswordLength: length, ExcludePunctuation: true },
      });
      expect(secret?.Props).not.toHaveProperty('secretString');
    }
    const renderedObjects = declared.filter(({ Type }) => Type === 'TypeKro.KroResource').map(rendered);
    const secrets = renderedObjects.filter(({ kind, metadata }) => kind === 'ExternalSecret' && metadata.name.startsWith('identity-'));
    expect(secrets.map(({ metadata, spec }) => [metadata.name, ...spec.data.map(({ remoteRef }: { remoteRef: object }) => remoteRef)]))
      .toEqual(expect.arrayContaining([
        ['identity-db-kratos', { key: '/guestbook/staging/postgres/installations/kratos', property: 'uri' }],
        ['identity-db-hydra', { key: '/guestbook/staging/postgres/installations/hydra', property: 'uri' }],
        ['identity-kratos-cipher', { key: '/guestbook/staging/identity/kratos-cipher', property: 'value' }],
        ['identity-hydra-cookie', { key: '/guestbook/staging/identity/hydra-cookie', property: 'secretsCookie' }],
      ]));
    const releases = renderedObjects.filter(({ kind }) => kind === 'HelmRelease');
    const release = (name: string) => releases.find(({ metadata }) => metadata.name === `identity-${name}`);
    const stablePlacement = {
      nodeSelector: { 'kubernetes.io/os': 'linux', 'archimancy.com/capacity-class': 'stable' },
      tolerations: [{ key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' }],
    };
    expect(release('kratos')).toMatchObject({ metadata: { namespace: 'guestbook-staging' }, spec: { values: {
      replicaCount: 1,
      image: { tag: expect.stringContaining('@sha256:') },
      service: { public: { type: 'ClusterIP', port: 4433 }, admin: { type: 'ClusterIP', port: 4434 } },
      kratos: { automigration: { enabled: true }, config: { serve: { public: { base_url: 'https://guestbook.staging.example.test/__archimancy/ory/kratos/' } } } },
      deployment: { ...stablePlacement, extraEnv: expect.arrayContaining([
        { name: 'DSN', valueFrom: { secretKeyRef: { name: 'identity-db-kratos', key: 'uri' } } },
        { name: 'SECRETS_COOKIE', valueFrom: { secretKeyRef: { name: 'identity-kratos-cookie', key: 'value' } } },
      ]) },
    } } });
    expect(release('hydra')).toMatchObject({ spec: { values: { replicaCount: 1, deployment: stablePlacement,
      secret: { enabled: false, nameOverride: 'identity-hydra-cookie' }, hydra: { automigration: { enabled: true },
      config: { urls: { self: { issuer: 'https://guestbook.staging.example.test' } } } } } } });
    for (const name of ['kratos', 'hydra']) {
      expect(release(name)?.spec.values.job.nodeSelector).toEqual({ 'kubernetes.io/os': 'linux' });
      expect(release(name)?.spec.values.job.tolerations ?? []).toEqual([]);
    }
    expect(releases.map(({ metadata }) => metadata.name).sort()).toEqual(['identity-hydra', 'identity-kratos']);
    expect(secrets.some(({ metadata }) => metadata.name === 'identity-db-keto')).toBe(false);
    const [route] = renderedObjects.filter(({ kind }) => kind === 'HTTPRoute');
    expect(route).toMatchObject({ metadata: { namespace: 'guestbook-staging' }, spec: {
      parentRefs: [{ name: 'internal', namespace: 'platform-gateway', sectionName: 'https' }],
      hostnames: ['guestbook.staging.example.test'],
    } });
    expect(route?.spec.rules.flatMap(({ backendRefs }: { backendRefs: unknown[] }) => backendRefs)).toEqual([
      { name: 'identity-kratos-public', port: 4433 }, { name: 'identity-hydra-public', port: 4444 },
    ]);
    expect(declared.filter(({ Type }) => Type === 'AWS.SecretsManager.Secret')).toHaveLength(4);
    expect(declared.filter(({ Type }) => Type === 'AWS.SecretsManager.Secret').every(({ RemovalPolicy }) => RemovalPolicy === 'retain')).toBe(true);
  }, 60_000);

  test('renders the tenant and secrets on the external cluster connection, and no cluster resource', () => {
    expect(objects('guestbook').map(({ kind, metadata }) => `${kind}/${metadata.name}`).sort()).toEqual([
      'ExternalSecret/guestbook-db-default', 'ExternalSecret/guestbook-session',
      'LimitRange/tenant',
      'Namespace/guestbook-staging',
      'NetworkPolicy/allow-dns', 'NetworkPolicy/allow-gateway', 'NetworkPolicy/allow-kubernetes-api', 'NetworkPolicy/allow-platform-services', 'NetworkPolicy/allow-same-namespace', 'NetworkPolicy/default-deny',
      'ResourceQuota/tenant',
      'SecretStore/guestbook',
    ]);
    const declared = products.guestbook?.declared ?? [];
    expect(declared.filter(({ Type }) => Type !== 'TypeKro.KroResource').map(({ LogicalId, Type }) => `${LogicalId}:${Type}`)).toEqual(['product.secrets-reader:AWS.IAM.Role']);
    expect(applicationAwsNativeResourceDeclarations(products.guestbook?.profile.plan as never).some(({ id }) => id === 'platform.cluster')).toBe(false);
    for (const resource of kro('guestbook')) {
      expect(resource.RemovalPolicy).toBe('destroy');
      expect(Output.isOutput(resource.Props.kubeConfigOptions)).toBe(true);
    }
  });

  test('the namespace is restricted, quota-bound and denies all traffic it does not allow', () => {
    const [namespace] = ofKind('guestbook', 'Namespace');
    expect(namespace?.metadata.labels).toEqual({
      'archimancy.com/product': 'guestbook',
      'archimancy.com/environment': 'staging',
      'archimancy.com/gateway': 'internal',
      'pod-security.kubernetes.io/enforce': 'restricted',
      'pod-security.kubernetes.io/enforce-version': 'latest',
    });
    expect(ofKind('guestbook', 'ResourceQuota')[0]?.spec.hard).toMatchObject({ 'services.loadbalancers': '0', 'services.nodeports': '0' });
    const policy = (name: string) => ofKind('guestbook', 'NetworkPolicy').find(({ metadata }) => metadata.name === name)?.spec;
    expect(policy('default-deny')).toEqual({ podSelector: {}, policyTypes: ['Ingress', 'Egress'] });
    expect(policy('allow-gateway')?.ingress).toEqual([{ from: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'platform-gateway' } } }] }]);
    expect(policy('allow-platform-services')?.egress).toEqual([
      { to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'platform-postgres' } } }], ports: [{ protocol: 'TCP', port: 5432 }] },
    ]);
    // No internet egress unless declared; when declared, metadata and private ranges stay blocked.
    expect(policy('allow-internet-https')).toBeUndefined();
    const internet = ofKind('chirp', 'NetworkPolicy').find(({ metadata }) => metadata.name === 'allow-internet-https')?.spec.egress[0];
    expect(internet).toEqual({ to: [{ ipBlock: { cidr: '0.0.0.0/0', except: ['169.254.0.0/16', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'] } }], ports: [{ protocol: 'TCP', port: 443 }] });
  });

  test('only pods labelled as Kubernetes API clients may reach the published control-plane subnets', () => {
    const api = ofKind('guestbook', 'NetworkPolicy').find(({ metadata }) => metadata.name === 'allow-kubernetes-api')?.spec;
    expect(neutralPlatformOutputs().cluster.controlPlaneCidrs?.length).toBeGreaterThan(0);
    expect(api).toEqual({
      podSelector: { matchLabels: { 'archimancy.com/kubernetes-api': 'required' } },
      policyTypes: ['Egress'],
      egress: [{ to: [...(neutralPlatformOutputs().cluster.controlPlaneCidrs ?? []), '172.20.0.0/16'].map(cidr => ({ ipBlock: { cidr } })), ports: [{ protocol: 'TCP', port: 443 }] }],
    });
  });

  test('API clients also reach the Service range when the platform publishes it: policy is evaluated before Service translation', () => {
    const policy = ofKind('reports', 'NetworkPolicy').find(({ metadata }) => metadata.name === 'allow-kubernetes-api')?.spec;
    const cidrs = (policy?.egress[0].to as { ipBlock: { cidr: string } }[]).map(({ ipBlock }) => ipBlock.cidr);
    expect(cidrs).toEqual([...(neutralPlatformOutputs().cluster.controlPlaneCidrs ?? []), '10.100.0.0/16']);
    expect(policy?.egress[0].ports).toEqual([{ protocol: 'TCP', port: 443 }]);
    const without = ofKind('guestbook', 'NetworkPolicy').find(({ metadata }) => metadata.name === 'allow-kubernetes-api')?.spec;
    expect((without?.egress[0].to as { ipBlock: { cidr: string } }[]).some(({ ipBlock }) => ipBlock.cidr === '10.100.0.0/16')).toBe(false);
  });

  test('two products are isolated: every namespaced object stays in its own namespace and allows no other tenant', () => {
    for (const product of ['guestbook', 'chirp']) {
      const own = `${product}-staging`;
      const other = product === 'guestbook' ? 'chirp-staging' : 'guestbook-staging';
      for (const object of objects(product).filter(({ kind }) => kind !== 'Namespace')) expect({ kind: object.kind, namespace: object.metadata.namespace }).toEqual({ kind: object.kind, namespace: own });
      expect(leaves(objects(product)).filter((value) => value === other)).toEqual([]);
      // Network allowances name only the gateway, DNS and declared platform namespaces.
      const selected = ofKind(product, 'NetworkPolicy').flatMap(({ spec }) => [...(spec.ingress ?? []), ...(spec.egress ?? [])])
        .flatMap((rule: { from?: { namespaceSelector?: { matchLabels: Record<string, string> } }[]; to?: { namespaceSelector?: { matchLabels: Record<string, string> } }[] }) => [...(rule.from ?? []), ...(rule.to ?? [])])
        .flatMap((peer: { namespaceSelector?: { matchLabels: Record<string, string> } }) => peer.namespaceSelector ? [peer.namespaceSelector.matchLabels['kubernetes.io/metadata.name']] : []);
      expect([...new Set(selected)].sort()).toEqual(product === 'guestbook' ? ['kube-system', 'platform-gateway', 'platform-postgres'] : ['kube-system', 'platform-gateway', 'platform-nats']);
    }
  });

  test('secrets come through a per-product SecretStore that assumes the product reader role', () => {
    const [store] = ofKind('guestbook', 'SecretStore');
    expect(store?.spec).toEqual({ provider: { aws: { service: 'SecretsManager', region: 'us-east-1', role: '<output://product.secrets-reader/roleArn>' } } });
    expect(ofKind('guestbook', 'ExternalSecret').map(({ spec }) => spec.data)).toEqual([
      ['username', 'password'].map((key) => ({ secretKey: key, remoteRef: { key: '/guestbook/staging/postgres/roles/runtime', property: key } })),
      [{ secretKey: 'cookie-secret', remoteRef: { key: '/guestbook/staging/session', property: 'cookie-secret' } }],
    ]);
    const role = products.guestbook?.declared.find(({ LogicalId }) => LogicalId === 'product.secrets-reader');
    expect(role?.Props.assumeRolePolicyDocument).toEqual({
      Version: '2012-10-17',
      Statement: [{
        Effect: 'Allow',
        Principal: { AWS: ['arn:aws:iam::123456789012:role/secrets.external-secrets.role'] },
        Action: ['sts:AssumeRole', 'sts:TagSession'],
        // Only the controller's Pod Identity session in the platform cluster.
        Condition: {
          StringEquals: {
            'aws:PrincipalTag/eks-cluster-arn': 'arn:aws:eks:us-east-1:123456789012:cluster/example-platform-cluster',
            'aws:PrincipalTag/kubernetes-namespace': 'external-secrets',
            'aws:PrincipalTag/kubernetes-service-account': 'external-secrets',
          },
        },
      }],
    });
  });

  test('nothing in the product plan names a zone or a hostname; the application owns its routes', () => {
    for (const product of ['guestbook', 'chirp']) {
      expect(leaves(objects(product)).filter((value) => /example\.test\.?$/u.test(value))).toEqual([]);
    }
  });

  test('resolves executable AWS providers for both compiled SES sending resources', async () => {
    const { plan } = compileApplicationEksProductPlan(neutralPlatformOutputs(), neutralProductSpec({
      databases: [], secrets: [],
      email: { zone: { domain: 'entries.test', hostedZoneId: 'ZNEUTRAL1' }, senderLocalPart: 'notices' },
    }));
    const providerTypes = [
      'AWS.SES.ConfigurationSet',
      'AWS.SES.ConfigurationSetEventDestination',
    ];
    const compiled = await compileStack(plan, {}, providerTypes);
    const sendingResources = compiled.filter(({ LogicalId }) =>
      LogicalId === 'product.email.configuration-set' || LogicalId === 'product.email.event-destination');
    expect(sendingResources.map(({ Type }) => Type)).toEqual(providerTypes);
  });

  test('object storage lowers to a Pod Identity association on the external platform cluster, its service account and agent egress', async () => {
    const outputs = neutralPlatformOutputs();
    const profile = compileApplicationEksProductPlan(outputs, neutralProductSpec({ product: 'objects', databases: [], secrets: [], objects: {
      bucket: 'objects-alpha', workloads: [{ serviceAccount: 'objects-worker', provisionServiceAccount: true, operations: ['get'] }],
    } }));
    const declared = await compileStack(profile.plan, {});
    const association = declared.find(({ LogicalId }) => LogicalId === 'product.objects-pod-identity.objects-worker');
    expect(association).toMatchObject({ Type: 'AWS.EKS.PodIdentityAssociation', Props: { clusterName: outputs.cluster.name, namespace: 'objects-staging', serviceAccount: 'objects-worker' } });
    const objects = declared.filter(({ Type }) => Type === 'TypeKro.KroResource').map(rendered);
    expect(objects.find(({ kind }) => kind === 'ServiceAccount')?.metadata).toEqual({ name: 'objects-worker', namespace: 'objects-staging' });
    expect(objects.find(({ kind, metadata }) => kind === 'NetworkPolicy' && metadata.name === 'allow-pod-identity-agent')?.spec.egress)
      .toEqual([{ to: [{ ipBlock: { cidr: '169.254.170.23/32' } }], ports: [{ protocol: 'TCP', port: 80 }] }]);
  });

  test('lowers publicIngress.dns to Route 53 aliasTarget records wired to the awaited ALB Ingress output', async () => {
    const baseOutputs = neutralPlatformOutputs();
    const outputs = {
      ...baseOutputs,
      cluster: { ...baseOutputs.cluster, publicSubnetCidrs: ['10.20.0.0/24', '10.20.1.0/24'], albIngressEnabled: true },
    };
    const validCert = `arn:aws:acm:${outputs.platform.region}:123456789012:certificate/11111111-1111-1111-1111-111111111111`;

    // Without dns: zero Route 53 records and public-ingress is not marked awaited.
    const withoutDns = compileApplicationEksProductPlan(outputs, neutralProductSpec({
      product: 'publicapp',
      databases: [],
      secrets: [],
      publicIngress: { hosts: ['app.example.com'], certificateArn: validCert },
    }));
    expect(awaitedApplicationAwsTypeKroCompositions(withoutDns.plan).has('product.public-ingress')).toBe(false);
    const declaredWithoutDns = await compileStack(withoutDns.plan, {});
    expect(declaredWithoutDns.filter(({ Type }) => Type === 'AWS.Route53.Record')).toEqual([]);

    // With dns (multiple hosts, evaluateTargetHealth=false): emits IPv4 A AWS.Route53.Record using aliasTarget.
    const withDns = compileApplicationEksProductPlan(outputs, neutralProductSpec({
      product: 'publicapp',
      databases: [],
      secrets: [],
      publicIngress: {
        hosts: ['app.example.com', 'www.example.com'],
        certificateArn: validCert,
        dns: { hostedZoneId: 'Z0123456789ABC', evaluateTargetHealth: false },
      },
    }));
    expect(awaitedApplicationAwsTypeKroCompositions(withDns.plan).has('product.public-ingress')).toBe(true);
    const declared = await compileStack(withDns.plan, {}, ['AWS.Route53.Record']);
    const primaryIngress = declared.find(({ LogicalId, Props }) =>
      LogicalId.startsWith('product.public-ingress.')
      && (Props as { readonly resourceId?: unknown })?.resourceId === 'productPublicIngress');
    expect(primaryIngress).toBeDefined();
    expect(primaryIngress?.Props).toMatchObject({
      options: { waitForReady: true },
    });

    const records = declared.filter(({ Type }) => Type === 'AWS.Route53.Record');
    expect(records.map(({ LogicalId }) => LogicalId).sort()).toEqual([
      'product.public-ingress.dns.a.app.example.com',
      'product.public-ingress.dns.a.www.example.com',
    ]);
    for (const record of records) {
      const props = record.Props as {
        hostedZoneId?: string;
        name?: string;
        type?: string;
        alias?: unknown;
        aliasTarget?: { dnsName?: unknown; hostedZoneId?: string; evaluateTargetHealth?: boolean };
      };
      expect(props).not.toHaveProperty('alias');
      expect(props.type).toBe('A');
      expect(props.hostedZoneId).toBe('Z0123456789ABC');
      expect(props.aliasTarget?.hostedZoneId).toBe('Z35SXDOTRQ7X7K');
      expect(props.aliasTarget?.evaluateTargetHealth).toBe(false);
      expect(Output.isOutput(props.aliasTarget?.dnsName)).toBe(true);
    }

    // Hostname extraction reads live deployedResource.status.loadBalancer.ingress[].hostname and fails closed otherwise.
    expect(extractIngressLoadBalancerHostname('product.public-ingress', {
      deployedResource: {
        status: { loadBalancer: { ingress: [{ hostname: '  k8s-public-alb.us-east-1.elb.amazonaws.com  ' }] } },
      },
    })).toBe('k8s-public-alb.us-east-1.elb.amazonaws.com');
    expect(() => extractIngressLoadBalancerHostname('product.public-ingress', {})).toThrow(/loadBalancer\.ingress/u);
    expect(() => extractIngressLoadBalancerHostname('product.public-ingress', {
      deployedResource: { status: { loadBalancer: { ingress: [{ hostname: '  ' }] } } },
    })).toThrow(/loadBalancer\.ingress/u);
  }, 60_000);

  test('forwards permissionsBoundary into Alchemy AWS.IAM.Role props only when configured', async () => {
    const outputs = neutralPlatformOutputs();
    const boundaryArn = 'arn:aws:iam::123456789012:policy/boundaries/product-boundary';
    const withoutBoundary = compileApplicationEksProductPlan(outputs, neutralProductSpec({
      product: 'bounded-off',
      databases: [],
      secrets: [],
    }));
    const declaredOff = await compileStack(withoutBoundary.plan, {});
    const roleOff = declaredOff.find(({ LogicalId, Type }) => LogicalId === 'product.secrets-reader' && Type === 'AWS.IAM.Role');
    expect(roleOff).toBeDefined();
    expect(roleOff?.Props).not.toHaveProperty('permissionsBoundary');

    const withBoundary = compileApplicationEksProductPlan(outputs, neutralProductSpec({
      product: 'bounded-on',
      databases: [],
      secrets: [],
      iamPermissionsBoundaryArn: boundaryArn,
    }));
    const declaredOn = await compileStack(withBoundary.plan, {});
    const roleOn = declaredOn.find(({ LogicalId, Type }) => LogicalId === 'product.secrets-reader' && Type === 'AWS.IAM.Role');
    expect(roleOn?.Props).toMatchObject({ permissionsBoundary: boundaryArn });
  });
});
