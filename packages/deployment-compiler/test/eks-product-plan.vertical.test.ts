import { describe, expect, test } from 'vitest';
import { type ApplicationAwsPlanResource, readApplicationAwsPlatformOutputs, readApplicationEksProductBindings } from '@archimancy/deployment-contract';
import { awsPlanEdges } from '../src/aws-plan-helpers.js';
import { applicationAwsPlatformTenantRolePrefix, compileApplicationAwsPlatformPlan } from '../src/aws-platform-plan.js';
import { applicationEksProductMachineCredential } from '../src/eks-product-machine-identity.js';
import { albAliasHostedZoneIdForRegion, applicationObjectStoreLifecycleRules, compileApplicationEksProductPlan } from '../src/eks-product-plan.js';
import { neutralInbox, neutralPlatformOutputs, neutralPlatformSpec } from './fixtures/aws-platform-spec.js';
import { neutralIdentity, neutralIdentityPlatformOutputs, neutralProductSpec } from './fixtures/eks-product-spec.js';

describe('EKS product profile plan', () => {
  test('binds the product’s own installed Ory databases and retained keys', () => {
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(neutralIdentityPlatformOutputs()));
    const { plan, bindings } = compileApplicationEksProductPlan(outputs, neutralProductSpec({ identity: neutralIdentity }));
    expect(readApplicationEksProductBindings(JSON.stringify(bindings))?.identity).toEqual({
      issuer: 'https://guestbook.staging.example.test',
      kratos: { publicUrl: 'http://identity-kratos-public.guestbook-staging.svc.cluster.local:4433',
        adminUrl: 'http://identity-kratos-admin.guestbook-staging.svc.cluster.local:4434' },
      hydra: { publicUrl: 'https://guestbook.staging.example.test',
        adminUrl: 'http://identity-hydra-admin.guestbook-staging.svc.cluster.local:4445' },
      flows: { recovery: false, verification: false },
    });
    expect(bindings.databases.map(({ id }) => id)).toEqual(['default']);
    expect(plan.resources.filter(({ resourceType }) => resourceType === 'retained-generated-secret')
      .map(({ physicalName, lifecycle, configuration }) => [physicalName, lifecycle.deletion, configuration.passwordLength])).toEqual([
      ['/guestbook/staging/identity/hydra-cookie', 'retain', 48],
      ['/guestbook/staging/identity/hydra-system', 'retain', 48],
      ['/guestbook/staging/identity/kratos-cipher', 'retain', 32],
      ['/guestbook/staging/identity/kratos-cookie', 'retain', 48],
    ]);
    expect(plan.edges).toEqual(expect.arrayContaining([
      { from: 'product.identity.kratos-cipher', to: 'product.secrets', relationship: 'requiresReady' },
      { from: 'product.secrets', to: 'product.identity', relationship: 'requiresReady' },
      { from: 'product.identity', to: 'product.identity-routes', relationship: 'requiresReady' },
    ]));
    expect(JSON.stringify(plan)).not.toContain('/sibling/');
  });

  test('refuses to plan identity before the tenant database is published', () => {
    expect(() => compileApplicationEksProductPlan(neutralIdentityPlatformOutputs('other'), neutralProductSpec({ identity: neutralIdentity })))
      .toThrow('PRODUCT_PLATFORM_TENANT_NOT_PUBLISHED: no kratos installation database');
    expect(() => compileApplicationEksProductPlan(neutralIdentityPlatformOutputs(), neutralProductSpec({ identity: { identitySchema: '[]' } })))
      .toThrow('PRODUCT_IDENTITY_SCHEMA_INVALID');
  });

  test('delegates only the retained credential for an independently declared GuestBook reader', () => {
    const outputs = neutralIdentityPlatformOutputs();
    const key = { client: 'event-reader', revision: 1 };
    const producer = neutralProductSpec({ identity: neutralIdentity, machineIdentity: {
      grants: [{ ...key, consumer: 'reports', role: 'entry-reader', scopes: ['entries:read'] }],
    } });
    const consumer = neutralProductSpec({ product: 'reports', databases: [], secrets: [], machineIdentity: {
      clients: [{ ...key, producer: 'guestbook' }],
    } });
    const { plan, bindings } = compileApplicationEksProductPlan(outputs, producer, [consumer]);
    const shared = bindings.machineIdentity?.grants[0];
    expect(shared?.role).toBe('entry-reader');
    const credential = plan.resources.find(({ id }) => id === `product.identity.${shared?.clientId}`);
    expect(credential).toMatchObject({
      resourceType: 'retained-generated-secret',
      physicalName: `/reports/staging/identity/${shared?.clientId}`,
      configuration: { clientId: shared?.clientId, generatedKey: 'CLIENT_SECRET' },
      lifecycle: { deletion: 'retain' },
    });
    const reader = plan.resources.find(({ id }) => id === 'product.secrets-reader');
    expect(reader?.configuration.statements).toEqual([
      { effect: 'Allow', actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
        resources: ['arn:aws:secretsmanager:us-east-1:123456789012:secret:/guestbook/staging/*'] },
      { effect: 'Allow', actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
        resources: [`output://${credential?.id}/secretArn`] },
      { effect: 'Allow', actions: ['kms:Decrypt'], resources: [outputs.retained.encryptionKeyArn],
        conditions: { StringEquals: { 'kms:ViaService': 'secretsmanager.us-east-1.amazonaws.com' } } },
    ]);
    expect(plan.resources.find(({ id }) => id === 'product.identity-clients')?.configuration.spec)
      .toMatchObject({ audience: 'https://guestbook.staging.example.test', clients: [{ clientId: shared?.clientId, scopes: ['entries:read'] }] });
    const subscriber = compileApplicationEksProductPlan(outputs, consumer, [producer]);
    expect(readApplicationEksProductBindings(JSON.stringify(subscriber.bindings))?.machineIdentity?.clients).toEqual([{
      ...key, producer: 'guestbook', clientId: shared?.clientId, issuer: 'https://guestbook.staging.example.test',
      gatewayService: 'envoy-internal.platform-gateway.svc.cluster.local',
      scopes: ['entries:read'], credential: { name: shared?.clientId, key: 'CLIENT_SECRET' },
    }]);
    expect(subscriber.plan.resources.some(resource => resource.physicalName === credential?.physicalName)).toBe(false);
    expect(() => compileApplicationEksProductPlan(outputs, producer, [{ ...consumer, product: 'other' }]))
      .toThrow('PRODUCT_MACHINE_CLIENT_UNPAIRED');
    expect(() => compileApplicationEksProductPlan(outputs, consumer, [{ ...producer, machineIdentity: {} }]))
      .toThrow('PRODUCT_MACHINE_CLIENT_UNPAIRED');
  });

  test.each(['producer', 'consumer'])('retires an applied client when the %s removes its declaration', removed => {
    const outputs = neutralIdentityPlatformOutputs();
    const producerFor = (revision: number) => neutralProductSpec({ identity: neutralIdentity, machineIdentity: {
      grants: [{ client: 'event-reader', revision, consumer: 'reports', role: 'entry-reader', scopes: ['entries:read'] }],
    } });
    const consumerFor = (revision: number) => neutralProductSpec({ product: 'reports', machineIdentity: {
      clients: [{ client: 'event-reader', revision, producer: 'guestbook' }],
    } });
    const producer = producerFor(1);
    const consumer = consumerFor(1);
    const before = compileApplicationEksProductPlan(outputs, producer, [consumer]);
    const previousGrant = before.bindings.machineIdentity?.grants[0];
    const original = previousGrant?.clientId;
    const removedProducer = removed === 'producer' ? neutralProductSpec({ identity: neutralIdentity }) : producer;
    const removedConsumer = removed === 'consumer' ? neutralProductSpec({ product: 'reports' }) : consumer;
    const retired = compileApplicationEksProductPlan(outputs, removedProducer, [removedConsumer], before.machineHistory);
    expect(retired.machineHistory).toEqual([{ producer: 'guestbook', consumer: 'reports', client: 'event-reader', revision: 1, status: 'retired' }]);
    expect(retired.bindings.machineIdentity).toBeUndefined();
    expect(retired.plan.resources.find(({ id }) => id === 'product.identity-clients')).toBeUndefined();
    expect(retired.plan.resources.find(({ id }) => id === 'product.identity')?.configuration.spec)
      .toMatchObject({ hydraMaesterApiHost: new URL(outputs.cluster.endpoint).hostname });
    const retiredCredential = retired.plan.resources.find(({ id }) => id === `product.identity.${original}`);
    expect(retiredCredential?.configuration).toMatchObject({ tags: { 'archimancy.com/machine-credential-status': 'retired' } });
    expect(retiredCredential?.configuration).not.toHaveProperty('generatedKey');
    expect(JSON.stringify(retired.plan.resources.filter(resource => resource !== retiredCredential))).not.toContain(original);
    expect(before.plan.resources.find(({ id }) => id === `product.identity.${original}`)?.lifecycle.deletion).toBe('retain');
    expect(() => compileApplicationEksProductPlan(outputs, producer, [consumer], retired.machineHistory)).toThrow('PRODUCT_MACHINE_REVISION_RETIRED');
    const next = compileApplicationEksProductPlan(outputs, producerFor(2), [consumerFor(2)], retired.machineHistory);
    const nextGrant = next.bindings.machineIdentity?.grants[0];
    const replacement = nextGrant?.clientId;
    expect(replacement).toBeTruthy();
    expect(replacement).not.toBe(original);
    expect(nextGrant?.principalSubject).toBe('reports/event-reader');
    expect(nextGrant?.principalSubject).toBe(previousGrant?.principalSubject);
    expect(next.plan.resources.find(({ id }) => id === `product.identity.${replacement}`)?.physicalName)
      .toBe(`/reports/staging/identity/${replacement}`);
  });

  test('projects only this environment’s published NATS user and Hatchet tenant credential', () => {
    const original = neutralPlatformOutputs();
    const ours = { product: 'guestbook', environment: 'staging' };
    const sibling = { product: 'invoices', environment: 'staging' };
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify({
      ...original,
      services: {
        ...original.services,
        eventLog: { ...original.services.eventLog, tenants: [
          { ...ours, credentialsPath: '/guestbook/staging/event-log', inboxPrefix: '_INBOX.guestbook_worker' },
          { ...sibling, credentialsPath: '/invoices/staging/event-log', inboxPrefix: '_INBOX.invoices_worker' },
        ] },
        workflowEngine: { ...original.services.workflowEngine, tenants: [
          { ...ours, credentialsPath: '/guestbook/staging/workflow-engine' },
          { ...sibling, credentialsPath: '/invoices/staging/workflow-engine' },
        ] },
      },
    }));
    const { plan, bindings } = compileApplicationEksProductPlan(outputs, neutralProductSpec({
      databases: [], uses: { eventLog: 'jetstream', workflowEngine: 'hatchet' },
    }));
    const checked = readApplicationEksProductBindings(JSON.stringify(bindings));
    expect(checked?.eventLog).toMatchObject({ kind: 'jetstream', inboxPrefix: '_INBOX.guestbook_worker',
      connectionSecret: { name: 'guestbook-platform-nats', key: 'creds' } });
    expect(checked?.workflows).toMatchObject({ kind: 'hatchet', tokenSecret: { name: 'guestbook-platform-hatchet', key: 'token' } });
    const serialized = JSON.stringify(plan);
    expect(serialized).toContain('/guestbook/staging/event-log');
    expect(serialized).toContain('/guestbook/staging/workflow-engine');
    expect(serialized).not.toContain('/invoices/');
    expect(plan.resources.find(resource => resource.id === 'product.secrets-reader')?.configuration.statements).toContainEqual({
      effect: 'Allow', actions: ['kms:Decrypt'], resources: [outputs.retained.encryptionKeyArn],
      conditions: { StringEquals: { 'kms:ViaService': 'secretsmanager.us-east-1.amazonaws.com' } },
    });
  });

  test('plans sending and feedback within the product zone and refuses a platform zone', () => {
    const outputs = neutralPlatformOutputs();
    const email = { zone: { domain: 'guestbook.test', hostedZoneId: 'ZPRODUCT123' }, senderLocalPart: 'notices' };
    const { plan, bindings } = compileApplicationEksProductPlan(outputs, neutralProductSpec({ email }));
    expect(bindings.email).toMatchObject({ sender: 'notices@staging.guestbook.test', configurationSet: 'guestbook-staging' });
    expect(plan.resources.filter(({ service }) => service === 'route53').map(({ configuration, physicalName }) => [physicalName, configuration.hostedZoneId]))
      .toEqual(expect.arrayContaining([
        ['_domainkey.staging.guestbook.test', email.zone.hostedZoneId],
        ['_dmarc.staging.guestbook.test', email.zone.hostedZoneId],
        ['bounce.staging.guestbook.test', email.zone.hostedZoneId],
      ]));
    const config = (id: string) => plan.resources.find(resource => resource.id === `product.email.${id}`)?.configuration;
    expect(config('event-destination')).toMatchObject({ matchingEventTypes: ['BOUNCE', 'COMPLAINT'] });
    expect(config('configuration-set')).toMatchObject({ suppressedReasons: ['BOUNCE', 'COMPLAINT'] });
    expect(config('feedback-rule')).toMatchObject({ eventPattern: {
      source: ['aws.ses'], detail: { mail: { tags: { 'ses:configuration-set': ['guestbook-staging'] } } },
    } });
    expect(plan.edges).toContainEqual({ from: 'product.email.configuration-set', to: 'product.email.identity', relationship: 'requiresReady' });
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      email: { ...email, zone: { ...email.zone, domain: 'tenant.example.test' } },
    }))).toThrow('PRODUCT_EMAIL_ZONE_INVALID');
  });

  test('adds exact product mailboxes to the shared receiving path with isolated delivery and reader authority', () => {
    const outputs = neutralPlatformOutputs({ inbox: neutralInbox });
    const domain = 'staging-mail.guestbook.test';
    const inbox = {
      domain, region: 'us-east-1', hostedZone: { id: 'ZPRODUCT123', name: 'guestbook.test' },
      scheduleId: 'mail.receive.v1',
      recipients: [`support@${domain}`, `hello@${domain}`],
    };
    const { plan, bindings } = compileApplicationEksProductPlan(outputs, neutralProductSpec({ inbox }));
    const resource = (suffix: string) => plan.resources.find(({ id }) => id === `product.inbox.${suffix}`);
    expect(bindings.inbox).toMatchObject({
      bucket: outputs.inbox?.bucket.name,
      prefix: 'products/guestbook/staging/',
      recipients: [`hello@${domain}`, `support@${domain}`],
      region: 'us-east-1', serviceAccount: 'mail-inbox',
    });
    expect(resource('mx')?.configuration).toMatchObject({
      hostedZoneId: 'ZPRODUCT123', recordName: domain, recordType: 'MX', values: ['10 inbound-smtp.us-east-1.amazonaws.com'],
    });
    expect(resource('rule-set')?.configuration).toEqual({ activation: 'require-active' });
    expect(resource('rule')?.configuration).toMatchObject({
      bucketName: outputs.inbox?.bucket.name, objectKeyPrefix: 'products/guestbook/staging/',
      recipients: bindings.inbox?.recipients, scanEnabled: true,
      topicResourceId: 'product.inbox.topic', deliveryRoleResourceId: 'product.inbox.delivery-role',
    });
    expect(resource('reader-role')?.configuration.statements).toMatchObject([
      { actions: ['s3:GetObject'], resources: [`${outputs.inbox?.bucket.arn}/products/guestbook/staging/*`] },
      { actions: ['sqs:ReceiveMessage', 'sqs:DeleteMessage'], resources: [
        `arn:aws:sqs:us-east-1:123456789012:${resource('queue')?.physicalName}`,
      ] },
    ]);
    expect(plan.resources.some(({ resourceType }) => resourceType === 'hosted-zone' || resourceType === 'email-identity')).toBe(false);
    expect(plan.edges).toContainEqual({ from: 'product.inbox.rule', to: 'product.inbox.mx', relationship: 'requiresReady' });

    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      inbox: { ...inbox, hostedZone: { ...inbox.hostedZone, id: outputs.inbox?.hostedZoneId ?? '' } },
    }))).toThrow(/own hosted zone/u);
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      inbox: { ...inbox, domain: 'mail.example.test', hostedZone: { id: 'ZPRODUCT123', name: 'example.test' } },
    }))).toThrow(/outside the platform domain/u);
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      inbox: { ...inbox, recipients: [domain] },
    }))).toThrow(/exact recipients/u);
    expect(() => compileApplicationEksProductPlan(neutralPlatformOutputs(), neutralProductSpec({ inbox }))).toThrow(/retained inbox bucket/u);
  });

  test('reads the external platform cluster and adds one reader role and two compositions', () => {
    const { plan } = compileApplicationEksProductPlan(neutralPlatformOutputs(), neutralProductSpec());
    expect(plan.resources.map(({ id, service, resourceType }) => `${id}:${service}/${resourceType}`)).toEqual([
      'platform.cluster:eks/cluster-reference',
      'product.secrets:typekro/composition',
      'product.secrets-reader:iam/role',
      'product.tenant:typekro/composition',
    ]);
    expect(plan.resources[0]?.lifecycle).toEqual({ ownership: 'external', deletion: 'none', adoption: 'externalOnly' });
    expect(plan).toMatchObject({ application: 'guestbook', environment: 'staging', protectedDnsNames: ['example.test'] });
    const after = (id: string) => plan.edges.filter(({ to }) => to === id).map(({ from }) => from).sort();
    expect(after('product.secrets')).toEqual(['platform.cluster', 'product.secrets-reader', 'product.secrets-reader', 'product.tenant']);
  });

  test('the reader role is assumed only by the platform controller\'s session in this cluster and reads only this environment', () => {
    const { plan } = compileApplicationEksProductPlan(neutralPlatformOutputs(), neutralProductSpec());
    const role = plan.resources.find(({ id }) => id === 'product.secrets-reader');
    expect(role?.physicalName).toBe('example-platform-tenant-guestbook-staging');
    // The name the platform's SecretStore role policy requires in namespace guestbook-staging.
    expect(role?.physicalName).toBe(`${applicationAwsPlatformTenantRolePrefix('example-platform')}guestbook-staging`);
    expect(role?.configuration).toEqual({
      assumePrincipalArns: ['arn:aws:iam::123456789012:role/secrets.external-secrets.role'],
      assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
      assumeConditions: {
        StringEquals: {
          'aws:PrincipalTag/eks-cluster-arn': 'arn:aws:eks:us-east-1:123456789012:cluster/example-platform-cluster',
          'aws:PrincipalTag/kubernetes-namespace': 'external-secrets',
          'aws:PrincipalTag/kubernetes-service-account': 'external-secrets',
        },
      },
      statements: [{
        effect: 'Allow',
        actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
        resources: ['arn:aws:secretsmanager:us-east-1:123456789012:secret:/guestbook/staging/*'],
      }, {
        // The environment's database role credentials are under the platform's retained key.
        effect: 'Allow',
        actions: ['kms:Decrypt'],
        resources: [neutralPlatformOutputs().retained.encryptionKeyArn],
        conditions: { StringEquals: { 'kms:ViaService': 'secretsmanager.us-east-1.amazonaws.com' } },
      }],
    });
  });

  test('binds the namespace, the shared Postgres, projected secrets and spot or stable placement', () => {
    const { bindings } = compileApplicationEksProductPlan(neutralPlatformOutputs(), neutralProductSpec());
    expect(bindings).toMatchObject({
      namespace: 'guestbook-staging',
      hostname: 'guestbook.staging.example.test',
      gateway: { name: 'internal', namespace: 'platform-gateway', listener: 'https' },
      databases: [{ id: 'default', host: 'platform-rw.platform-postgres.svc.cluster.local', port: 5432, database: 'guestbook_staging_default', connectionSecret: { name: 'guestbook-db-default', key: 'uri' } }],
      secrets: [{ id: 'session', name: 'guestbook-session', keys: ['cookie-secret'] }],
    });
    // Staging defaults to cost posture: soft preferredAvailabilityZone for primary-AZ co-location
    // (never a hard zone or capacity-class nodeSelector on stateless workloads by default).
    // Explicit availability posture (or production) keeps multi-AZ spread without zone preference.
    expect(bindings.posture).toBe('cost');
    expect(bindings.placement.stateless.nodeSelector).toBeUndefined();
    expect(bindings.placement.stateless.preferredAvailabilityZone).toBe('us-east-1a');
    expect(bindings.placement.stateless.topologySpreadConstraints.map(({ topologyKey }) => topologyKey)).toEqual(['kubernetes.io/hostname', 'karpenter.sh/capacity-type']);
    expect(bindings.placement.stateful).toEqual({
      tolerations: [{ key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' }],
      nodeSelector: { 'kubernetes.io/os': 'linux', 'archimancy.com/capacity-class': 'stable' },
      preferredAvailabilityZone: 'us-east-1a',
    });
    expect(Object.hasOwn(bindings.placement.stateful.nodeSelector, 'topology.kubernetes.io/zone')).toBe(false);
    expect(readApplicationEksProductBindings(JSON.stringify(bindings))?.placement).toEqual(bindings.placement);
    const availabilityBindings = compileApplicationEksProductPlan(
      neutralPlatformOutputs(),
      neutralProductSpec({ posture: 'availability' }),
    ).bindings;
    expect(availabilityBindings.posture).toBe('availability');
    expect(availabilityBindings.placement.stateless.nodeSelector).toBeUndefined();
    expect(availabilityBindings.placement.stateless.preferredAvailabilityZone).toBeUndefined();
    expect(availabilityBindings.placement.stateless.topologySpreadConstraints.map(({ topologyKey }) => topologyKey)).toEqual(['topology.kubernetes.io/zone', 'kubernetes.io/hostname', 'karpenter.sh/capacity-type']);
    expect(availabilityBindings.placement.stateful).toEqual({
      tolerations: [{ key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' }],
      nodeSelector: { 'kubernetes.io/os': 'linux', 'archimancy.com/capacity-class': 'stable' },
    });
  });

  test('the plan names no zone and no hostname; the routes are the application\'s', () => {
    const { plan } = compileApplicationEksProductPlan(neutralPlatformOutputs(), neutralProductSpec());
    const leaves = (value: unknown): string[] => typeof value === 'string' ? [value]
      : Array.isArray(value) ? value.flatMap(leaves)
        : value && typeof value === 'object' ? Object.values(value).flatMap(leaves) : [];
    const names = plan.resources.flatMap(({ configuration }) => leaves(configuration)).filter((value) => /example\.test\.?$/u.test(value));
    expect(names).toEqual([]);
  });

  test('refuses an unpublished environment, the public gateway, a reserved namespace and a bad label', () => {
    const outputs = neutralPlatformOutputs();
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({ environment: 'qa' }))).toThrow(/publishes no environment qa/u);
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({ environment: 'prod' }))).toThrow(/public gateway; public exposure is a separate approval/u);
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({ product: 'platform' }))).toThrow(/reserved for the platform/u);
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({ product: 'example.test' }))).toThrow(/lowercase DNS label/u);
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({ databases: [{ id: 'Main' }] }))).toThrow(/lowercase DNS label/u);
  });

  test('object storage is a retained platform bucket reached through Pod Identity, limited to the environment\'s prefix', () => {
    const outputs = neutralPlatformOutputs();
    const bucket = outputs.retained.buckets.find(({ id }) => id === 'objects-alpha');
    const declaration = compileApplicationEksProductPlan(outputs, neutralProductSpec({ objects: { bucket: 'objects-alpha' } }));
    expect(declaration.plan.resources.some(({ id }) => id.startsWith('product.objects-'))).toBe(false);
    const { plan, bindings } = compileApplicationEksProductPlan(outputs, neutralProductSpec({ objects: {
      bucket: 'objects-alpha', workloads: [
        { serviceAccount: 'guestbook-objects-ingest', provisionServiceAccount: true, operations: ['get', 'put'] },
        { serviceAccount: 'layout-processor', provisionServiceAccount: false, operations: ['head', 'delete'] },
      ],
    } }));
    expect(bindings.objects).toEqual({ bucket: bucket?.name, region: 'us-east-1', prefix: 'staging/', serviceAccount: 'guestbook-objects' });
    const role = plan.resources.find(({ id }) => id === 'product.objects-role.guestbook-objects-ingest');
    expect(role?.configuration).toEqual({
      assumeService: 'pods.eks.amazonaws.com',
      assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
      statements: [
        { effect: 'Allow', actions: ['s3:GetObject', 's3:PutObject'], resources: [`${bucket?.arn}/staging/*`] },
        { effect: 'Allow', actions: ['s3:ListBucket'], resources: [bucket?.arn], conditions: { StringLike: { 's3:prefix': ['staging/*'] } } },
        { effect: 'Allow', actions: ['kms:Decrypt', 'kms:GenerateDataKey'], resources: [outputs.retained.encryptionKeyArn],
          conditions: { StringEquals: { 'kms:ViaService': 's3.us-east-1.amazonaws.com' } } },
      ],
    });
    // No access key anywhere: the association hands the role to the product's own service account on the platform cluster.
    const retention = plan.resources.find(({ id }) => id === 'product.objects-role.layout-processor');
    expect(retention?.physicalName).not.toBe(role?.physicalName);
    expect(retention?.configuration).toMatchObject({ statements: [
      { effect: 'Allow', actions: ['s3:GetObject', 's3:DeleteObject', 's3:DeleteObjectVersion'], resources: [`${bucket?.arn}/staging/*`] },
      { effect: 'Allow', actions: ['s3:ListBucket'], resources: [bucket?.arn], conditions: { StringLike: { 's3:prefix': ['staging/*'] } } },
      { effect: 'Allow', actions: ['kms:Decrypt'], resources: [outputs.retained.encryptionKeyArn] },
    ] });
    expect(plan.resources.find(({ id }) => id === 'product.objects-pod-identity.guestbook-objects-ingest')?.configuration).toEqual({
      clusterName: outputs.cluster.name, namespace: 'guestbook-staging', serviceAccount: 'guestbook-objects-ingest',
      roleResourceId: 'product.objects-role.guestbook-objects-ingest', afterResourceIds: ['product.tenant'],
    });
    expect(plan.resources.find(({ id }) => id === 'product.objects-pod-identity.layout-processor')?.configuration).toMatchObject({
      namespace: 'guestbook-staging', serviceAccount: 'layout-processor', roleResourceId: 'product.objects-role.layout-processor',
    });
    // typecast: the tenant composition's JSON spec, read for two fields.
    const tenant = plan.resources.find(({ id }) => id === 'product.tenant')?.configuration.spec as { serviceAccounts: string[]; podIdentity: boolean };
    expect(tenant).toMatchObject({ serviceAccounts: ['guestbook-objects-ingest'], podIdentity: true });
    expect(JSON.stringify(plan)).not.toMatch(/accessKeyId|secretAccessKey/u);
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({ objects: {
      bucket: 'objects-alpha', workloads: [{ serviceAccount: 'default', provisionServiceAccount: false, operations: ['get'] }],
    } }))).toThrow('PRODUCT_OBJECT_SERVICE_ACCOUNT_REQUIRED');
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({ objects: {
      bucket: 'objects-alpha', workloads: [
        { serviceAccount: 'shared', provisionServiceAccount: false, operations: ['put'] },
        { serviceAccount: 'shared', provisionServiceAccount: false, operations: ['head', 'delete'] },
      ],
    } }))).toThrow('PRODUCT_OBJECT_SERVICE_ACCOUNT_CONFLICT');
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({ objects: { bucket: 'backups' } }))).toThrow(/no objects bucket backups/u);
  });

  test('binds explicit typed Rivet actorRuntime and EventLog providers alongside or replacing JetStream, and fails closed on legacy flags or ambiguity', () => {
    const original = neutralPlatformOutputs();
    const withRivetOutputs = readApplicationAwsPlatformOutputs(JSON.stringify({
      ...original,
      services: {
        ...original.services,
        eventLog: {
          ...original.services.eventLog,
          tenants: [{
            product: 'guestbook',
            environment: 'staging',
            credentialsPath: '/guestbook/staging/event-log',
            inboxPrefix: '_INBOX.guestbook_staging',
            subjectPrefix: 'guestbook.staging',
            stream: 'GUESTBOOK_STAGING',
          }],
        },
        workflowEngine: {
          ...original.services.workflowEngine,
          tenants: [{
            product: 'guestbook',
            environment: 'staging',
            credentialsPath: '/guestbook/staging/workflow-engine',
          }],
        },
        rivet: {
          namespace: 'platform-rivet',
          service: 'rivet',
          port: 6420,
          pools: ['actors', 'events'],
          credentialsPath: '/example-platform/retained/rivet/admin',
          tenants: [
            {
              product: 'guestbook',
              environment: 'staging',
              namespace: 'guestbook-staging',
              pools: ['actors', 'events'],
              credentialsPath: '/example-platform/retained/rivet/admin',
            },
            {
              product: 'invoices',
              environment: 'staging',
              namespace: 'invoices-staging',
              pools: ['actors'],
              credentialsPath: '/example-platform/retained/rivet/admin',
            },
          ],
        },
      },
    }));

    // 1. Additive coexistence: JetStream EventLog + Rivet ActorRuntime + Hatchet WorkflowEngine.
    const coexisting = compileApplicationEksProductPlan(
      withRivetOutputs,
      neutralProductSpec({ uses: { eventLog: 'jetstream', actorRuntime: 'rivet', workflowEngine: 'hatchet' } }),
    );
    const parsedCoexisting = readApplicationEksProductBindings(JSON.stringify(coexisting.bindings));
    expect(parsedCoexisting?.eventLog).toMatchObject({ kind: 'jetstream', stream: 'GUESTBOOK_STAGING' });
    expect(parsedCoexisting?.actorRuntime).toEqual({
      kind: 'rivet',
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'guestbook-staging',
      pool: 'actors',
      tokenSecret: { name: 'guestbook-platform-rivet', key: 'token' },
    });
    expect(parsedCoexisting?.workflows).toMatchObject({ kind: 'hatchet' });

    // NetworkPolicy opens TCP 6420 to platform-rivet alongside NATS 4222 and Hatchet 7070/8080.
    // typecast: tenant composition JSON spec checked for platform egress ports.
    const coexistingTenantSpec = coexisting.plan.resources.find(({ id }) => id === 'product.tenant')?.configuration.spec as {
      allowPlatform: Array<{ namespace: string; port: number }>;
    };
    expect(coexistingTenantSpec.allowPlatform).toEqual(expect.arrayContaining([
      { namespace: 'platform-nats', port: 4222 },
      { namespace: 'platform-rivet', port: 6420 },
      { namespace: 'platform-hatchet', port: 7070 },
    ]));

    // ExternalSecret projects the Rivet admin token by reference; product.secrets-reader allows reading it + KMS Decrypt.
    const readerRole = coexisting.plan.resources.find(({ id }) => id === 'product.secrets-reader');
    expect(readerRole?.configuration.statements).toEqual(expect.arrayContaining([
      {
        effect: 'Allow',
        actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
        resources: ['arn:aws:secretsmanager:us-east-1:123456789012:secret:/example-platform/retained/rivet/admin-??????'],
      },
      expect.objectContaining({ effect: 'Allow', actions: ['kms:Decrypt'] }),
    ]));
    // typecast: secrets composition JSON spec checked for ExternalSecret entries.
    const secretsSpec = coexisting.plan.resources.find(({ id }) => id === 'product.secrets')?.configuration.spec as {
      secrets: Array<{ name: string; remoteKey: string; keys: string[] }>;
    };
    expect(secretsSpec.secrets).toEqual(expect.arrayContaining([
      { name: 'guestbook-platform-nats', remoteKey: '/guestbook/staging/event-log', keys: ['creds'] },
      { name: 'guestbook-platform-rivet', remoteKey: '/example-platform/retained/rivet/admin', keys: ['token'] },
    ]));
    expect(JSON.stringify(coexisting.plan)).not.toContain('invoices-staging');

    // 2. Rivet cutover: EventLog.rivet + ActorRuntime.rivet + Hatchet WorkflowEngine (zero NATS egress or secrets).
    const rivetCutover = compileApplicationEksProductPlan(
      withRivetOutputs,
      neutralProductSpec({ uses: { eventLog: 'rivet', actorRuntime: 'rivet', workflowEngine: 'hatchet' } }),
    );
    const parsedCutover = readApplicationEksProductBindings(JSON.stringify(rivetCutover.bindings));
    expect(parsedCutover?.eventLog).toEqual({
      kind: 'rivet',
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'guestbook-staging',
      stream: 'GUESTBOOK_STAGING',
      pool: 'events',
      tokenSecret: { name: 'guestbook-platform-rivet', key: 'token' },
    });
    expect(parsedCutover?.actorRuntime).toEqual({
      kind: 'rivet',
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'guestbook-staging',
      pool: 'actors',
      tokenSecret: { name: 'guestbook-platform-rivet', key: 'token' },
    });
    // typecast: tenant composition JSON spec checked for platform egress ports.
    const cutoverTenantSpec = rivetCutover.plan.resources.find(({ id }) => id === 'product.tenant')?.configuration.spec as {
      allowPlatform: Array<{ namespace: string; port: number }>;
    };
    expect(cutoverTenantSpec.allowPlatform).toEqual(expect.arrayContaining([
      { namespace: 'platform-rivet', port: 6420 },
      { namespace: 'platform-hatchet', port: 7070 },
    ]));
    expect(cutoverTenantSpec.allowPlatform.some(({ namespace }) => namespace === 'platform-nats')).toBe(false);
    // typecast: secrets composition JSON spec checked for ExternalSecret entries.
    const cutoverSecrets = rivetCutover.plan.resources.find(({ id }) => id === 'product.secrets')?.configuration.spec as {
      secrets: Array<{ name: string; remoteKey: string; keys: string[] }>;
    };
    expect(cutoverSecrets.secrets.filter(({ name }) => name === 'guestbook-platform-rivet')).toHaveLength(1);
    expect(cutoverSecrets.secrets.some(({ name }) => name === 'guestbook-platform-nats')).toBe(false);

    // 3. Fail-closed checks: legacy booleans/keys, EventLog.rivet without ActorRuntime.rivet, missing pool, missing service.
    // typecast: deliberately passes removed legacy boolean flag to verify fail-closed runtime rejection.
    const legacyBooleanUses = { eventLog: true } as unknown as { eventLog: 'jetstream' };
    expect(() => compileApplicationEksProductPlan(
      withRivetOutputs,
      neutralProductSpec({ uses: legacyBooleanUses }),
    )).toThrow('PRODUCT_PLATFORM_SERVICE_INVALID');
    // typecast: deliberately passes removed legacy vendor key to verify fail-closed runtime rejection.
    const legacyVendorUses = { rivet: true } as unknown as { actorRuntime: 'rivet' };
    expect(() => compileApplicationEksProductPlan(
      withRivetOutputs,
      neutralProductSpec({ uses: legacyVendorUses }),
    )).toThrow('PRODUCT_PLATFORM_SERVICE_INVALID');
    expect(() => compileApplicationEksProductPlan(
      withRivetOutputs,
      neutralProductSpec({ uses: { eventLog: 'rivet' } }),
    )).toThrow("uses.eventLog 'rivet' requires uses.actorRuntime 'rivet'");
    expect(() => compileApplicationEksProductPlan(
      withRivetOutputs,
      neutralProductSpec({ product: 'invoices', uses: { eventLog: 'rivet', actorRuntime: 'rivet' } }),
    )).toThrow("PRODUCT_PLATFORM_RIVET_POOL_NOT_PUBLISHED: platform Rivet tenant invoices/staging does not publish pool 'events'");
    expect(() => compileApplicationEksProductPlan(
      original,
      neutralProductSpec({ uses: { actorRuntime: 'rivet' } }),
    )).toThrow('PRODUCT_PLATFORM_SERVICE_NOT_PUBLISHED');

    // Leaves bindings.actorRuntime undefined when the tenant is not published on the platform.
    const unpublished = compileApplicationEksProductPlan(
      withRivetOutputs,
      neutralProductSpec({ product: 'reports', uses: { actorRuntime: 'rivet' } }),
    );
    expect(unpublished.bindings.actorRuntime).toBeUndefined();
    expect(() => readApplicationEksProductBindings(JSON.stringify({
      ...rivetCutover.bindings,
      rivet: { endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420', namespace: 'guestbook-staging', pools: ['actors'], tokenSecret: { name: 'guestbook-platform-rivet', key: 'token' } },
    }))).toThrow('PRODUCT_PLATFORM_BINDINGS_INVALID');
  });

  test('awsPlanEdges fails closed on unknown references, skips self-references, and deduplicates identical edges', () => {
    const resource = (id: string, configuration: ApplicationAwsPlanResource['configuration']): ApplicationAwsPlanResource => ({
      id,
      service: 'iam',
      resourceType: 'role',
      physicalName: id,
      network: 'none',
      configuration,
      lifecycle: { ownership: 'application', deletion: 'delete', adoption: 'createOnly', tier: 'disposable' },
      outputs: [{ name: 'arn', sensitivity: 'public', persistence: 'reference' }],
      provenance: {},
    });
    expect(awsPlanEdges([
      resource('product.base', { selfResourceId: 'product.base' }),
      resource('product.consumer', {
        firstRef: 'output://product.base/arn',
        duplicateRef: 'output://product.base/arn',
        afterResourceIds: ['product.base', 'product.base'],
      }),
    ], 'EKS product')).toEqual([
      { from: 'product.base', to: 'product.consumer', relationship: 'requiresOutput', output: 'arn' },
      { from: 'product.base', to: 'product.consumer', relationship: 'requiresReady' },
    ]);
    expect(() => awsPlanEdges([
      resource('product.consumer', { afterResourceIds: ['product.missing'] }),
    ], 'EKS product')).toThrow('EKS product resource product.consumer references unknown resource product.missing.');
  });

  test('singleZoneCoLocation pins stateless placement to one availability zone and omits cross-AZ spread', () => {
    const platformOutputs = neutralPlatformOutputs();
    const pinned = compileApplicationEksProductPlan(
      platformOutputs,
      neutralProductSpec({ singleZoneCoLocation: { availabilityZone: `${platformOutputs.platform.region}a` } }),
    );
    expect(pinned.bindings.placement.stateless).toEqual({
      nodeSelector: { 'topology.kubernetes.io/zone': `${platformOutputs.platform.region}a` },
      topologySpreadConstraints: [
        { maxSkew: 1, topologyKey: 'kubernetes.io/hostname', whenUnsatisfiable: 'ScheduleAnyway' },
        { maxSkew: 1, topologyKey: 'karpenter.sh/capacity-type', whenUnsatisfiable: 'ScheduleAnyway' },
      ],
    });
    expect(pinned.bindings.placement.stateful?.nodeSelector).toMatchObject({
      'topology.kubernetes.io/zone': `${platformOutputs.platform.region}a`,
    });
    expect(readApplicationEksProductBindings(JSON.stringify(pinned.bindings))?.placement.stateless).toEqual(
      pinned.bindings.placement.stateless,
    );
    expect(() => compileApplicationEksProductPlan(
      platformOutputs,
      neutralProductSpec({ singleZoneCoLocation: { availabilityZone: 'eu-west-1a' } }),
    )).toThrow(/must be an availability zone in/u);
  });

  test('projects prefix-scoped object store retention into product lifecycleRules and validates scope', () => {
    // typecast: minimal neutral ApplicationGraph fixture containing only objectStore nodes for lifecycle rule projection.
    const graph = {
      schemaVersion: '1',
      metadata: { name: 'neutral-app', version: '1.0.0' },
      nodes: [
        {
          id: 'objectStore:ephemeral-payloads',
          kind: 'objectStore',
          name: 'ephemeral-payloads',
          provider: { nodeId: 'provider:objects' },
          objectMode: 'immutable',
          maxObjectBytes: 1_000_000,
          contentTypes: ['application/json'],
          browserAccess: { upload: 'none', download: 'none', downloadAccess: 'owner', ttlSeconds: 300 },
          deletion: 'explicit',
          credentials: 'server-only',
          compression: 'zstd',
          retention: { expireAfterDays: 14 },
        },
        {
          id: 'objectStore:permanent-assets',
          kind: 'objectStore',
          name: 'permanent-assets',
          provider: { nodeId: 'provider:objects' },
          objectMode: 'immutable',
          maxObjectBytes: 1_000_000,
          contentTypes: ['image/png'],
          browserAccess: { upload: 'none', download: 'none', downloadAccess: 'owner', ttlSeconds: 300 },
          deletion: 'retained',
          credentials: 'server-only',
        },
      ],
      edges: [],
    } as never;

    const rules = applicationObjectStoreLifecycleRules(graph, {
      prefix: 'staging',
      abortIncompleteMultipartUploadDays: 3,
    });
    expect(rules).toEqual([
      {
        id: 'archimancy-expire-staging-ephemeral-payloads',
        prefix: 'staging/ephemeral-payloads/',
        expireAfterDays: 14,
        abortIncompleteMultipartUploadDays: 3,
      },
    ]);

    const baseOutputs = neutralPlatformOutputs();
    const platformOutputs = {
      ...baseOutputs,
      retained: {
        ...baseOutputs.retained,
        buckets: baseOutputs.retained.buckets.map((bucket) =>
          bucket.id === 'objects-alpha' ? { ...bucket, name: 'example-objects-123456789012' } : bucket,
        ),
      },
    };
    const compiled = compileApplicationEksProductPlan(
      platformOutputs,
      neutralProductSpec({
        objects: {
          bucket: 'objects-alpha',
          workloads: [{ serviceAccount: 'worker', provisionServiceAccount: true, operations: ['get', 'head', 'put'] }],
          lifecycleRules: rules,
        },
      }),
    );
    expect(compiled.bindings.objects?.lifecycleRules).toEqual(rules);
    expect(readApplicationEksProductBindings(JSON.stringify(compiled.bindings))?.objects?.lifecycleRules).toEqual(rules);

    expect(() => compileApplicationEksProductPlan(
      platformOutputs,
      neutralProductSpec({
        objects: {
          bucket: 'objects-alpha',
          workloads: [{ serviceAccount: 'worker', provisionServiceAccount: true, operations: ['get'] }],
          lifecycleRules: [{ id: 'cross-env', prefix: 'prod/ephemeral-payloads/', expireAfterDays: 7 }],
        },
      }),
    )).toThrow('PRODUCT_OBJECT_LIFECYCLE_PREFIX_OUT_OF_SCOPE');
  });

  test('defaults oidcCallbackBasePath to /auth on identity and identity-routes plans and normalizes overrides', () => {
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(neutralIdentityPlatformOutputs()));
    const defaultPlan = compileApplicationEksProductPlan(outputs, neutralProductSpec({ identity: neutralIdentity }));
    expect(defaultPlan.plan.resources.find(({ id }) => id === 'product.identity')?.configuration.spec)
      .toMatchObject({ oidcCallbackBasePath: '/auth' });
    expect(defaultPlan.plan.resources.find(({ id }) => id === 'product.identity-routes')?.configuration.spec)
      .toMatchObject({ oidcCallbackBasePath: '/auth' });

    const customPlan = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({ identity: { ...neutralIdentity, oidcCallbackBasePath: '/sign-in/' } }),
    );
    expect(customPlan.plan.resources.find(({ id }) => id === 'product.identity')?.configuration.spec)
      .toMatchObject({ oidcCallbackBasePath: '/sign-in' });
    expect(customPlan.plan.resources.find(({ id }) => id === 'product.identity-routes')?.configuration.spec)
      .toMatchObject({ oidcCallbackBasePath: '/sign-in' });

    for (const invalidPath of ['/', 'auth', '//auth', '/auth?next=/', '/auth/../admin', '/..', '/auth/..', '/auth%2fcallback', '/auth%2Fcallback']) {
      expect(() => compileApplicationEksProductPlan(
        outputs,
        neutralProductSpec({ identity: { ...neutralIdentity, oidcCallbackBasePath: invalidPath } }),
      )).toThrow('PRODUCT_IDENTITY_OIDC_INVALID');
    }

    // Without oidcProviders, product.identity-routes does not enable callback routes.
    expect(defaultPlan.plan.resources.find(({ id }) => id === 'product.identity-routes')?.configuration.spec)
      .not.toHaveProperty('oidcProviders');
  });

  test('validates OIDC provider IDs against reserved/normalized collisions and emits JSON-safe toJson templates', () => {
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(neutralIdentityPlatformOutputs()));

    // Reserved provider ID collides with aggregate secret identity-oidc-providers.
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: {
          ...neutralIdentity,
          oidcProviders: [{ id: 'providers', provider: 'google' }],
        },
      }),
    )).toThrow(/reserved/u);

    // Normalized env-var / resource ID collisions ('my-idp' vs 'my--idp').
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: {
          ...neutralIdentity,
          oidcProviders: [
            { id: 'my-idp', provider: 'generic', issuerUrl: 'https://idp-a.example.test' },
            { id: 'my--idp', provider: 'generic', issuerUrl: 'https://idp-b.example.test' },
          ],
        },
      }),
    )).toThrow(/collides/u);

    // Valid providers emit unquoted ExternalSecrets Go template `toJson` expressions
    // so client IDs/secrets containing quotes, backslashes, or newlines remain valid JSON.
    const plan = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: {
          ...neutralIdentity,
          oidcProviders: [
            { id: 'google', provider: 'google' },
            { id: 'corp-sso', provider: 'generic', issuerUrl: 'https://idp.example.test' },
          ],
        },
      }),
    );
    // typecast: test inspects the JSON configuration spec emitted by the compiler for product.secrets.
    const secretsSpec = plan.plan.resources.find(({ id }) => id === 'product.secrets')?.configuration.spec as {
      secrets: { id?: string; name: string; templateData?: Record<string, string> }[];
    };
    const providersSecret = secretsSpec.secrets.find(({ name }) => name === 'identity-oidc-providers');
    const template = providersSecret?.templateData?.['providers.json'] ?? '';
    expect(template).toContain('"client_id":{{ .P0_CLIENT_ID | toJson }}');
    expect(template).toContain('"client_secret":{{ .P0_CLIENT_SECRET | toJson }}');
    expect(template).toContain('"client_id":{{ .P1_CLIENT_ID | toJson }}');
    expect(template).toContain('"client_secret":{{ .P1_CLIENT_SECRET | toJson }}');
    expect(template).not.toContain('"{{ .P0_CLIENT_ID }}"');
    expect(template).not.toContain('"{{ .P0_CLIENT_SECRET }}"');

    // Substituting values containing quotes, backslashes, and newlines yields valid JSON.
    const rendered = template
      .replace('{{ .P0_CLIENT_ID | toJson }}', JSON.stringify('id-"quoted"\\slash\nline'))
      .replace('{{ .P0_CLIENT_SECRET | toJson }}', JSON.stringify('secret-"quoted"\\slash\nline'))
      .replace('{{ .P1_CLIENT_ID | toJson }}', JSON.stringify('corp-id'))
      .replace('{{ .P1_CLIENT_SECRET | toJson }}', JSON.stringify('corp-secret'));
    // typecast: asserts the parsed providers.json template output structure in this test.
    const parsed = JSON.parse(rendered) as { id: string; client_id: string; client_secret: string }[];
    expect(parsed[0]).toMatchObject({
      id: 'google',
      client_id: 'id-"quoted"\\slash\nline',
      client_secret: 'secret-"quoted"\\slash\nline',
    });

    // product.identity-routes receives oidcProviders so the callback rule is emitted.
    expect(plan.plan.resources.find(({ id }) => id === 'product.identity-routes')?.configuration.spec)
      .toMatchObject({
        oidcProviders: [
          expect.objectContaining({ id: 'google' }),
          expect.objectContaining({ id: 'corp-sso' }),
        ],
      });
  });

  test('propagates per-provider secret store on OIDC identity providers with default inheritance and validation', () => {
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(neutralIdentityPlatformOutputs()));
    type SecretEntry = {
      name: string;
      store?: string;
      dataEntries?: { secretKey: string; remoteKey: string; property: string; store?: string }[];
    };
    const secretsOf = (plan: ReturnType<typeof compileApplicationEksProductPlan>) =>
      // typecast: test reads emitted product.secrets JSON configuration spec.
      (plan.plan.resources.find(({ id }) => id === 'product.secrets')?.configuration.spec as { secrets: SecretEntry[] }).secrets;
    const readerStatementsOf = (plan: ReturnType<typeof compileApplicationEksProductPlan>) =>
      // typecast: test reads emitted product.secrets-reader IAM statements array.
      (plan.plan.resources.find(({ id }) => id === 'product.secrets-reader')?.configuration.statements as { actions?: string[]; resources?: string[] }[]);

    // 1. Default inherits 'secrets-manager' and emits no SSM IAM grant.
    const defaultPlan = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: {
          ...neutralIdentity,
          oidcProviders: [{ id: 'google', provider: 'google' }],
        },
      }),
    );
    expect(secretsOf(defaultPlan).find(({ name }) => name === 'identity-oidc-google')).toMatchObject({ store: 'secrets-manager' });
    expect(secretsOf(defaultPlan).find(({ name }) => name === 'identity-oidc-providers')).toMatchObject({ store: 'secrets-manager' });
    expect(readerStatementsOf(defaultPlan).some((stmt) => stmt.actions?.includes('ssm:GetParameter'))).toBe(false);

    // 2. Inherits workloadSecretStore: 'ssm-parameter-store' and adds scoped SSM IAM grant.
    const ssmPlan = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        workloadSecretStore: 'ssm-parameter-store',
        identity: {
          ...neutralIdentity,
          oidcProviders: [{ id: 'google', provider: 'google', secretPath: '/custom/sso/google' }],
        },
      }),
    );
    expect(secretsOf(ssmPlan).find(({ name }) => name === 'identity-oidc-google')).toMatchObject({ store: 'ssm-parameter-store' });
    expect(secretsOf(ssmPlan).find(({ name }) => name === 'identity-oidc-providers')).toMatchObject({ store: 'ssm-parameter-store' });
    expect(readerStatementsOf(ssmPlan)).toContainEqual(expect.objectContaining({
      actions: ['ssm:GetParameter', 'ssm:GetParameters'],
      resources: expect.arrayContaining([
        'arn:aws:ssm:us-east-1:123456789012:parameter/custom/sso/google',
      ]),
    }));

    // 3. Explicit 'secrets-manager' override when workloadSecretStore is 'ssm-parameter-store'.
    const overridePlan = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        workloadSecretStore: 'ssm-parameter-store',
        identity: {
          ...neutralIdentity,
          oidcProviders: [{ id: 'google', provider: 'google', store: 'secrets-manager' }],
        },
      }),
    );
    expect(secretsOf(overridePlan).find(({ name }) => name === 'identity-oidc-google')).toMatchObject({ store: 'secrets-manager' });
    expect(secretsOf(overridePlan).find(({ name }) => name === 'identity-oidc-providers')).toMatchObject({ store: 'secrets-manager' });
    // workloadSecretStore: 'ssm-parameter-store' still grants SSM read for identity keys while Secrets Manager holds the overridden OIDC provider.
    expect(readerStatementsOf(overridePlan).some((stmt) => stmt.actions?.includes('secretsmanager:GetSecretValue'))).toBe(true);
    expect(readerStatementsOf(overridePlan).some((stmt) => stmt.actions?.includes('ssm:GetParameter'))).toBe(true);

    // 4. Mixed stores annotate each aggregate dataEntry without a conflicting top-level store.
    const mixedPlan = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        workloadSecretStore: 'ssm-parameter-store',
        identity: {
          ...neutralIdentity,
          oidcProviders: [
            { id: 'google', provider: 'google', store: 'secrets-manager' },
            { id: 'corp-sso', provider: 'generic', issuerUrl: 'https://idp.example.test' },
          ],
        },
      }),
    );
    expect(secretsOf(mixedPlan).find(({ name }) => name === 'identity-oidc-google')).toMatchObject({ store: 'secrets-manager' });
    expect(secretsOf(mixedPlan).find(({ name }) => name === 'identity-oidc-corp-sso')).toMatchObject({ store: 'ssm-parameter-store' });
    const mixedAggregate = secretsOf(mixedPlan).find(({ name }) => name === 'identity-oidc-providers');
    expect(mixedAggregate?.store).toBeUndefined();
    expect(mixedAggregate?.dataEntries).toEqual([
      expect.objectContaining({ secretKey: 'P0_CLIENT_ID', store: 'secrets-manager' }),
      expect.objectContaining({ secretKey: 'P0_CLIENT_SECRET', store: 'secrets-manager' }),
      expect.objectContaining({ secretKey: 'P1_CLIENT_ID', store: 'ssm-parameter-store' }),
      expect.objectContaining({ secretKey: 'P1_CLIENT_SECRET', store: 'ssm-parameter-store' }),
    ]);

    // 5. Rejects invalid store values.
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: {
          ...neutralIdentity,
          // typecast: negative test passes an invalid secret store string to verify runtime rejection.
          oidcProviders: [{ id: 'google', provider: 'google', store: 'vault' as 'secrets-manager' }],
        },
      }),
    )).toThrow('PRODUCT_IDENTITY_OIDC_INVALID');
    expect(() => compileApplicationEksProductPlan(
      outputs,
      // typecast: negative test passes an invalid workloadSecretStore string to verify runtime rejection.
      neutralProductSpec({ workloadSecretStore: 'vault' as 'secrets-manager' }),
    )).toThrow('PRODUCT_SECRET_STORE_INVALID');

    // 6. Custom Secrets Manager secretPath outside /{product}/{environment}/ adds exact IAM ARN (deduped when inside prefix).
    const customSmPlan = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: {
          ...neutralIdentity,
          oidcProviders: [
            { id: 'google', provider: 'google', secretPath: '/shared/oidc/google' },
            { id: 'apple', provider: 'apple', secretPath: 'shared-oidc-apple' },
            { id: 'github', provider: 'github', secretPath: '/guestbook/staging/identity/oidc/github' },
          ],
        },
      }),
    );
    const customSmStatements = readerStatementsOf(customSmPlan);
    expect(customSmStatements[0]?.resources).toEqual([
      'arn:aws:secretsmanager:us-east-1:123456789012:secret:/guestbook/staging/*',
      'arn:aws:secretsmanager:us-east-1:123456789012:secret:/shared/oidc/google-??????',
      'arn:aws:secretsmanager:us-east-1:123456789012:secret:shared-oidc-apple-??????',
    ]);
    // Providers aggregate ExternalSecret uses templateMergePolicy: 'Replace' so P0_*/P1_* keys are not projected alongside providers.json.
    // typecast: test checks emitted templateMergePolicy on the identity-oidc-providers secret entry.
    const providersSecret = secretsOf(customSmPlan).find(({ name }) => name === 'identity-oidc-providers') as { templateMergePolicy?: string } | undefined;
    expect(providersSecret?.templateMergePolicy).toBe('Replace');

    // 7. Invalid OIDC secretPath values fail closed to prevent malformed ARNs or IAM wildcard expansion.
    for (const invalidPath of ['', '   ', '/*', '/foo?bar', '/foo/../bar', '/trailing/']) {
      expect(() => compileApplicationEksProductPlan(
        outputs,
        neutralProductSpec({
          identity: {
            ...neutralIdentity,
            oidcProviders: [{ id: 'google', provider: 'google', secretPath: invalidPath }],
          },
        }),
      )).toThrow('PRODUCT_IDENTITY_OIDC_INVALID');
    }
  });

  test('supports opt-in resilience (preferStable placement, hostname spread, and PDBs) with strict validation', () => {
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(neutralIdentityPlatformOutputs()));

    // Omitting resilience emits no extra resource or binding field.
    const baseline = compileApplicationEksProductPlan(outputs, neutralProductSpec({ identity: neutralIdentity }));
    expect(baseline.plan.resources.find(({ id }) => id === 'product.resilience')).toBeUndefined();
    expect(baseline.bindings.resilience).toBeUndefined();
    expect(baseline.plan.resources.find(({ id }) => id === 'product.identity')?.configuration.spec).not.toHaveProperty('preferStable');

    // Enabling preferStable + podDisruptionBudgets emits product.resilience, forwards preferStable to identity, and round-trips bindings.
    const resilient = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: neutralIdentity,
        resilience: {
          preferStable: { workloads: ['web', 'worker'], identity: true },
          podDisruptionBudgets: [
            { workload: 'web', minAvailable: 1 },
            { workload: 'api', maxUnavailable: '25%', selectorLabels: { app: 'guestbook-api' } },
          ],
        },
      }),
    );
    expect(resilient.plan.resources.find(({ id }) => id === 'product.identity')?.configuration.spec).toMatchObject({
      preferStable: true,
    });
    expect(resilient.plan.resources.find(({ id }) => id === 'product.resilience')?.configuration.spec).toEqual({
      namespace: 'guestbook-staging',
      podDisruptionBudgets: [
        { workload: 'web', minAvailable: 1, selectorLabels: { 'app.kubernetes.io/name': 'web' } },
        { workload: 'api', maxUnavailable: '25%', selectorLabels: { app: 'guestbook-api' } },
      ],
    });
    expect(readApplicationEksProductBindings(JSON.stringify(resilient.bindings))?.resilience).toEqual({
      preferStable: {
        workloads: ['web', 'worker'],
        identity: true,
        toleration: {
          key: outputs.capacity.stableTaint.key,
          operator: 'Equal',
          value: outputs.capacity.stableTaint.value,
          effect: 'NoSchedule',
        },
        nodeAffinity: { key: outputs.capacity.stableTaint.key, value: outputs.capacity.stableTaint.value, weight: 100 },
        topologySpreadConstraints: [{ topologyKey: 'kubernetes.io/hostname', maxSkew: 1, whenUnsatisfiable: 'ScheduleAnyway' }],
      },
      podDisruptionBudgets: [
        { workload: 'web', minAvailable: 1 },
        { workload: 'api', maxUnavailable: '25%', selectorLabels: { app: 'guestbook-api' } },
      ],
    });

    // Strict input validation.
    for (const invalid of [
      { preferStable: { workloads: ['Bad_Name'] } },
      { preferStable: { workloads: ['web', 'web'] } },
      { podDisruptionBudgets: [{ workload: 'web', minAvailable: -1 }] },
      { podDisruptionBudgets: [{ workload: 'web', minAvailable: '101%' }] },
      { podDisruptionBudgets: [{ workload: 'web' }] },
      { podDisruptionBudgets: [{ workload: 'web', minAvailable: 1, maxUnavailable: 1 }] },
      { podDisruptionBudgets: [{ workload: 'my-web', minAvailable: 1 }, { workload: 'my--web', minAvailable: 1 }] },
      { podDisruptionBudgets: [{ workload: 'web', minAvailable: 1, selectorLabels: {} }] },
    ]) {
      expect(() => compileApplicationEksProductPlan(
        outputs,
        neutralProductSpec({ resilience: invalid }),
      )).toThrow('PRODUCT_RESILIENCE_INVALID');
    }
  });

  test('rejects duplicate or overlapping PodDisruptionBudget selectors with PRODUCT_RESILIENCE_DUPLICATE_PDB', () => {
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(neutralIdentityPlatformOutputs()));

    // Exact duplicate selector across two distinct declared workloads.
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        resilience: {
          podDisruptionBudgets: [
            { workload: 'web', minAvailable: 1, selectorLabels: { 'app.kubernetes.io/name': 'application-host' } },
            { workload: 'host', maxUnavailable: 1, selectorLabels: { 'app.kubernetes.io/name': 'application-host' } },
          ],
        },
      }),
    )).toThrow('PRODUCT_RESILIENCE_DUPLICATE_PDB');

    // Subset/superset selector overlap across two declared workloads.
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        resilience: {
          podDisruptionBudgets: [
            { workload: 'web', minAvailable: 1 },
            { workload: 'web-api', maxUnavailable: 1, selectorLabels: { 'app.kubernetes.io/name': 'web', 'app.kubernetes.io/component': 'api' } },
          ],
        },
      }),
    )).toThrow('PRODUCT_RESILIENCE_DUPLICATE_PDB');

    // Overlap against a compiler-emitted PDB selector passed in pass-2 context.
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        resilience: {
          podDisruptionBudgets: [
            { workload: 'application-host', maxUnavailable: 1 },
          ],
        },
      }),
      [],
      [],
      {
        compiledPodDisruptionBudgets: [
          { name: 'application-host', selectorLabels: { 'app.kubernetes.io/name': 'application-host' } },
        ],
      },
    )).toThrow(/PRODUCT_RESILIENCE_DUPLICATE_PDB.*application-host/u);

    // Overlap detected via shared emitted Deployment pod labels even when label keys differ.
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        resilience: {
          podDisruptionBudgets: [
            { workload: 'gateway', minAvailable: 1, selectorLabels: { role: 'http' } },
          ],
        },
      }),
      [],
      [],
      {
        compiledPodDisruptionBudgets: [
          { name: 'application-host', selectorLabels: { 'app.kubernetes.io/name': 'application-host' } },
        ],
        compiledDeploymentPodLabels: [
          { 'app.kubernetes.io/name': 'application-host', role: 'http' },
        ],
      },
    )).toThrow('PRODUCT_RESILIENCE_DUPLICATE_PDB');

    // Disjoint selectors (different workload name / value) remain admitted cleanly.
    const disjoint = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        resilience: {
          podDisruptionBudgets: [
            { workload: 'single-replica-worker', minAvailable: 1 },
          ],
        },
      }),
      [],
      [],
      {
        compiledPodDisruptionBudgets: [
          { name: 'application-host', selectorLabels: { 'app.kubernetes.io/name': 'application-host' } },
        ],
        compiledDeploymentPodLabels: [
          { 'app.kubernetes.io/name': 'application-host' },
          { 'app.kubernetes.io/name': 'single-replica-worker' },
        ],
      },
    );
    expect(disjoint.plan.resources.find(({ id }) => id === 'product.resilience')?.configuration.spec).toEqual({
      namespace: 'guestbook-staging',
      podDisruptionBudgets: [
        { workload: 'single-replica-worker', minAvailable: 1, selectorLabels: { 'app.kubernetes.io/name': 'single-replica-worker' } },
      ],
    });

    // Compiler-emitted PDB with overlapping matchExpressions fails closed.
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        resilience: {
          podDisruptionBudgets: [
            { workload: 'application-host', maxUnavailable: 1 },
          ],
        },
      }),
      [],
      [],
      {
        compiledPodDisruptionBudgets: [
          {
            name: 'shared-http',
            selector: { matchExpressions: [{ key: 'app.kubernetes.io/name', operator: 'In', values: ['application-host', 'proxy'] }] },
          },
        ],
      },
    )).toThrow(/PRODUCT_RESILIENCE_DUPLICATE_PDB.*shared-http/u);

    // Compiler-emitted PDB with empty selector {} matches all pods and fails closed.
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        resilience: {
          podDisruptionBudgets: [
            { workload: 'application-host', maxUnavailable: 1 },
          ],
        },
      }),
      [],
      [],
      {
        compiledPodDisruptionBudgets: [{ name: 'catch-all', selector: {} }],
      },
    )).toThrow(/PRODUCT_RESILIENCE_DUPLICATE_PDB.*catch-all/u);

    // Compiler-emitted PDB with disjoint matchExpressions (NotIn / DoesNotExist) passes cleanly.
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        resilience: {
          podDisruptionBudgets: [
            { workload: 'single-replica-worker', minAvailable: 1 },
          ],
        },
      }),
      [],
      [],
      {
        compiledPodDisruptionBudgets: [
          {
            name: 'non-worker',
            selector: { matchExpressions: [{ key: 'app.kubernetes.io/name', operator: 'NotIn', values: ['single-replica-worker'] }] },
          },
        ],
      },
    )).not.toThrow();

    // Disjoint label keys across distinct known Deployments are admitted without false positives.
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        resilience: {
          podDisruptionBudgets: [
            { workload: 'web', minAvailable: 1, selectorLabels: { 'app.kubernetes.io/name': 'web' } },
            { workload: 'worker', minAvailable: 1, selectorLabels: { role: 'background' } },
          ],
        },
      }),
      [],
      [],
      {
        compiledDeploymentPodLabels: [
          { 'app.kubernetes.io/name': 'web' },
          { role: 'background' },
        ],
      },
    )).not.toThrow();
  });

  test('supports opt-in publicIngress (AWS ALB Ingress + VPC NetworkPolicy allowance) with strict validation', () => {
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(neutralIdentityPlatformOutputs()));
    const splitOutputs = {
      ...outputs,
      cluster: {
        ...outputs.cluster,
        publicSubnetCidrs: ['10.80.0.0/20', '10.80.16.0/20'],
        privateSubnetCidrs: ['10.80.128.0/20', '10.80.144.0/20'],
        controlPlaneCidrs: ['10.80.128.0/20', '10.80.144.0/20'],
        albIngressEnabled: true,
      },
    };
    const validCert = 'arn:aws:acm:us-east-1:123456789012:certificate/01234567-89ab-cdef-0123-456789abcdef';

    // Omitting publicIngress emits no extra resource or NetworkPolicy allowance.
    const baseline = compileApplicationEksProductPlan(splitOutputs, neutralProductSpec());
    expect(baseline.plan.resources.find(({ id }) => id === 'product.public-ingress')).toBeUndefined();
    expect(baseline.plan.resources.find(({ id }) => id === 'product.tenant')?.configuration.spec).not.toHaveProperty('publicIngress');
    expect(baseline.bindings.publicIngress).toBeUndefined();

    // internet-facing defaults select PUBLIC subnet CIDRs (never private controlPlaneCidrs),
    // and propagate public origin + all hosts into Kratos/Hydra identity config.
    const defaultIngress = compileApplicationEksProductPlan(
      splitOutputs,
      neutralProductSpec({
        identity: {
          ...neutralIdentity,
          oidcProviders: [{ id: 'google', provider: 'google' }],
        },
        publicIngress: {
          hosts: ['app.example.com', 'www.example.com'],
          certificateArn: validCert,
          servicePort: 80,
          targetPort: 3000,
        },
      }),
    );
    expect(defaultIngress.plan.resources.find(({ id }) => id === 'product.public-ingress')?.configuration.spec).toEqual({
      namespace: 'guestbook-staging',
      name: 'guestbook-public',
      hosts: ['app.example.com', 'www.example.com'],
      certificateArn: validCert,
      scheme: 'internet-facing',
      ingressClassName: 'alb',
      serviceName: 'guestbook-web',
      servicePort: 80,
      targetPort: 3000,
      healthCheckPath: '/',
      sslRedirect: true,
      identity: {
        kratosPrefix: '/__archimancy/ory/kratos',
        oidcCallbackBasePath: '/auth',
        hasOidcProviders: true,
      },
    });
    expect(defaultIngress.plan.resources.find(({ id }) => id === 'product.public-ingress')?.configuration.afterResourceIds).toEqual([
      'product.tenant',
      'product.identity',
    ]);
    expect(defaultIngress.plan.resources.find(({ id }) => id === 'product.tenant')?.configuration.spec).toMatchObject({
      publicIngress: {
        cidrs: ['10.80.0.0/20', '10.80.16.0/20'],
        port: 3000,
        podSelectorLabels: { 'app.kubernetes.io/name': 'guestbook-web' },
        identity: true,
      },
    });
    expect(defaultIngress.plan.resources.find(({ id }) => id === 'product.identity')?.configuration.spec).toMatchObject({
      issuer: 'https://app.example.com',
      browserOrigin: 'https://app.example.com',
      additionalBrowserOrigins: ['https://www.example.com'],
    });
    expect(defaultIngress.plan.resources.find(({ id }) => id === 'product.identity-routes')?.configuration.spec).not.toHaveProperty('extraHostnames');
    expect(defaultIngress.bindings.identity?.issuer).toBe('https://app.example.com');
    expect(defaultIngress.bindings.identity?.hydra.publicUrl).toBe('https://app.example.com');
    expect(readApplicationEksProductBindings(JSON.stringify(defaultIngress.bindings))?.identity).toMatchObject({
      issuer: 'https://app.example.com',
      hydra: { publicUrl: 'https://app.example.com' },
    });
    expect(() => readApplicationEksProductBindings(JSON.stringify({
      ...defaultIngress.bindings,
      identity: {
        ...defaultIngress.bindings.identity,
        hydra: {
          ...defaultIngress.bindings.identity?.hydra,
          publicUrl: 'https://guestbook.staging.example.test',
        },
      },
    }))).toThrow(/PRODUCT_PLATFORM_BINDINGS_INVALID/u);
    expect(readApplicationEksProductBindings(JSON.stringify(defaultIngress.bindings))?.publicIngress).toEqual({
      hosts: ['app.example.com', 'www.example.com'],
      publicOrigin: 'https://app.example.com',
      scheme: 'internet-facing',
      serviceName: 'guestbook-web',
      servicePort: 80,
      targetPort: 3000,
    });

    // CDN routes through the internal Envoy Gateway, so product.identity-routes keeps extraHostnames: [cdn.domain].
    const cdnProduct = compileApplicationEksProductPlan(
      splitOutputs,
      neutralProductSpec({
        identity: neutralIdentity,
        cdn: {
          domain: 'cdn.example.com',
          acmCertificateArn: validCert,
          origin: {
            kind: 'vpc-origin',
            albArn: 'arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/net/example/0123456789abcdef',
          },
          viewerAccess: { mode: 'public' },
        },
      }),
    );
    expect(cdnProduct.plan.resources.find(({ id }) => id === 'product.identity-routes')?.configuration.spec).toMatchObject({
      extraHostnames: ['cdn.example.com'],
    });

    // internal scheme selects PRIVATE subnet CIDRs when vpcCidrs is omitted.
    const internalIngress = compileApplicationEksProductPlan(
      splitOutputs,
      neutralProductSpec({
        publicIngress: {
          hosts: ['internal.example.com'],
          certificateArn: validCert,
          scheme: 'internal',
        },
      }),
    );
    expect(internalIngress.plan.resources.find(({ id }) => id === 'product.public-ingress')?.configuration.afterResourceIds).toEqual([
      'product.tenant',
    ]);
    expect(internalIngress.plan.resources.find(({ id }) => id === 'product.tenant')?.configuration.spec).toMatchObject({
      publicIngress: {
        cidrs: ['10.80.128.0/20', '10.80.144.0/20'],
        port: 3000,
        podSelectorLabels: { 'app.kubernetes.io/name': 'guestbook-web' },
      },
    });

    // Rejects declaring both cdn and publicIngress simultaneously.
    expect(() => compileApplicationEksProductPlan(
      splitOutputs,
      neutralProductSpec({
        cdn: {
          domain: 'cdn.example.com',
          acmCertificateArn: validCert,
          origin: {
            kind: 'vpc-origin',
            albArn: 'arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/net/example/0123456789abcdef',
          },
          viewerAccess: { mode: 'public' },
        },
        publicIngress: { hosts: ['app.example.com'], certificateArn: validCert },
      }),
    )).toThrow('PRODUCT_PUBLIC_ORIGIN_CONFLICT');

    // Full explicit options forward cleanly (custom subnets paired with explicit vpcCidrs).
    const customIngress = compileApplicationEksProductPlan(
      splitOutputs,
      neutralProductSpec({
        publicIngress: {
          hosts: ['api.example.com'],
          certificateArn: validCert,
          scheme: 'internal',
          ingressClassName: 'alb-internal',
          serviceName: 'guestbook-api',
          servicePort: 443,
          targetPort: 8080,
          healthCheckPath: '/healthz',
          sslRedirect: false,
          subnets: ['subnet-0123456789abcdef0', 'subnet-fedcba98765432100'],
          loadBalancerName: 'guestbook-api-alb',
          vpcCidrs: ['10.16.0.0/16'],
          podSelectorLabels: { app: 'guestbook-api' },
        },
      }),
    );
    expect(customIngress.plan.resources.find(({ id }) => id === 'product.public-ingress')?.configuration.spec).toEqual({
      namespace: 'guestbook-staging',
      name: 'guestbook-public',
      hosts: ['api.example.com'],
      certificateArn: validCert,
      scheme: 'internal',
      ingressClassName: 'alb-internal',
      serviceName: 'guestbook-api',
      servicePort: 443,
      targetPort: 8080,
      healthCheckPath: '/healthz',
      sslRedirect: false,
      subnets: ['subnet-0123456789abcdef0', 'subnet-fedcba98765432100'],
      loadBalancerName: 'guestbook-api-alb',
    });
    expect(customIngress.plan.resources.find(({ id }) => id === 'product.tenant')?.configuration.spec).toMatchObject({
      publicIngress: { cidrs: ['10.16.0.0/16'], port: 8080, podSelectorLabels: { app: 'guestbook-api' } },
    });

    // Custom subnets without explicit vpcCidrs fail closed.
    expect(() => compileApplicationEksProductPlan(
      splitOutputs,
      neutralProductSpec({
        publicIngress: {
          hosts: ['app.example.com'],
          certificateArn: validCert,
          subnets: ['subnet-0123456789abcdef0'],
        },
      }),
    )).toThrow('PRODUCT_PUBLIC_INGRESS_INVALID');

    // Rejects publicIngress when the platform explicitly reports albIngressEnabled=false.
    expect(() => compileApplicationEksProductPlan(
      { ...splitOutputs, cluster: { ...splitOutputs.cluster, albIngressEnabled: false } },
      neutralProductSpec({
        publicIngress: { hosts: ['app.example.com'], certificateArn: validCert },
      }),
    )).toThrow('PRODUCT_PUBLIC_INGRESS_INVALID');

    // End-to-end check: a freshly compiled platform plan without albIngress emits explicit albIngressEnabled: false,
    // which rejects product publicIngress with PRODUCT_PUBLIC_INGRESS_INVALID.
    const rawPlatformPlan = compileApplicationAwsPlatformPlan(neutralPlatformSpec());
    // typecast: test extracts the emitted outputs document structure from the compiled platform plan.
    const rawDocument = rawPlatformPlan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document as {
      cluster: Record<string, unknown>;
    };
    expect(rawDocument.cluster.albIngressEnabled).toBe(false);
    expect(typeof rawDocument.cluster.albIngressEnabled).toBe('boolean');
    expect(() => compileApplicationEksProductPlan(
      {
        ...splitOutputs,
        cluster: {
          ...splitOutputs.cluster,
          albIngressEnabled: rawDocument.cluster.albIngressEnabled === true,
        },
      },
      neutralProductSpec({
        publicIngress: { hosts: ['app.example.com'], certificateArn: validCert },
      }),
    )).toThrow('PRODUCT_PUBLIC_INGRESS_INVALID');

    // Accepts publicIngress when the platform reports albIngressEnabled=true.
    expect(() => compileApplicationEksProductPlan(
      { ...splitOutputs, cluster: { ...splitOutputs.cluster, albIngressEnabled: true } },
      neutralProductSpec({
        publicIngress: { hosts: ['app.example.com'], certificateArn: validCert },
      }),
    )).not.toThrow();

    // internet-facing fails closed when publicSubnetCidrs is missing (never falls back to private controlPlaneCidrs).
    const { publicSubnetCidrs: _omittedPublic, privateSubnetCidrs: _omittedPrivate, ...clusterWithoutSubnetCidrs } = outputs.cluster;
    const outputsWithoutSubnetCidrs = {
      ...outputs,
      cluster: clusterWithoutSubnetCidrs,
    };
    expect(() => compileApplicationEksProductPlan(
      outputsWithoutSubnetCidrs,
      neutralProductSpec({
        publicIngress: { hosts: ['app.example.com'], certificateArn: validCert },
      }),
    )).toThrow('PRODUCT_PUBLIC_INGRESS_INVALID');

    // Strict validation rejects unsafe/invalid inputs.
    for (const invalid of [
      { hosts: [], certificateArn: validCert },
      { hosts: ['localhost'], certificateArn: validCert },
      { hosts: ['app.example.com', 'app.example.com'], certificateArn: validCert },
      { hosts: [outputs.platform.parentDomain], certificateArn: validCert },
      { hosts: ['app.example.com'], certificateArn: 'not-an-arn' },
      { hosts: ['app.example.com'], certificateArn: 'arn:aws:acm:eu-west-1:123456789012:certificate/01234567-89ab-cdef-0123-456789abcdef' },
      // typecast: intentionally passes an invalid scheme to assert runtime rejection.
      { hosts: ['app.example.com'], certificateArn: validCert, scheme: 'public' as 'internal' },
      { hosts: ['app.example.com'], certificateArn: validCert, targetPort: 70000 },
      { hosts: ['app.example.com'], certificateArn: validCert, servicePort: 0 },
      { hosts: ['app.example.com'], certificateArn: validCert, healthCheckPath: 'healthz' },
      { hosts: ['app.example.com'], certificateArn: validCert, healthCheckPath: '/health/../secret' },
      { hosts: ['app.example.com'], certificateArn: validCert, subnets: ['bad-subnet'] },
      { hosts: ['app.example.com'], certificateArn: validCert, loadBalancerName: 'a'.repeat(33) },
      { hosts: ['app.example.com'], certificateArn: validCert, vpcCidrs: ['999.0.0.0/16'] },
      { hosts: ['app.example.com'], certificateArn: validCert, vpcCidrs: [] },
      { hosts: ['app.example.com'], certificateArn: validCert, podSelectorLabels: {} },
    ]) {
      expect(() => compileApplicationEksProductPlan(
        splitOutputs,
        neutralProductSpec({ publicIngress: invalid }),
      )).toThrow('PRODUCT_PUBLIC_INGRESS_INVALID');
    }
  });

  test('supports opt-in satelliteBrokerRoutes (TLSRoute passthrough + scoped NetworkPolicy) with strict validation', () => {
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(neutralIdentityPlatformOutputs()));
    const baseline = compileApplicationEksProductPlan(outputs, neutralProductSpec());
    expect(baseline.plan.resources.find(({ id }) => id === 'product.satellite-broker-routes')).toBeUndefined();

    const withBroker = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        satelliteBrokerRoutes: [{
          name: 'edge-relay',
          hostname: 'broker.example.com',
          serviceName: 'guestbook-edge-relay-hub',
          brokerPort: 8443,
          gatewayName: 'public',
          gatewayNamespace: 'edge-gateway',
          gatewaySectionName: 'tls-passthrough',
        }],
      }),
    );
    expect(withBroker.plan.resources.find(({ id }) => id === 'product.satellite-broker-routes')?.configuration.spec).toEqual({
      namespace: 'guestbook-staging',
      routes: [{
        name: 'edge-relay',
        hostname: 'broker.example.com',
        serviceName: 'guestbook-edge-relay-hub',
        brokerPort: 8443,
        gatewayName: 'public',
        gatewayNamespace: 'edge-gateway',
        gatewaySectionName: 'tls-passthrough',
        podSelectorLabels: { 'app.kubernetes.io/name': 'guestbook-edge-relay-hub' },
      }],
    });

    for (const invalid of [
      [{ name: 'Bad_Name', hostname: 'broker.example.com', serviceName: 'hub', brokerPort: 8443 }],
      [{ name: 'a', hostname: outputs.platform.parentDomain, serviceName: 'hub', brokerPort: 8443 }],
      [{ name: 'a', hostname: 'broker.example.com', serviceName: 'hub', brokerPort: 0 }],
      [{ name: 'a', hostname: 'broker.example.com', serviceName: 'hub', brokerPort: 8443, podSelectorLabels: {} }],
      [
        { name: 'my-hub', hostname: 'a.example.com', serviceName: 'hub-a', brokerPort: 8443 },
        { name: 'my--hub', hostname: 'b.example.com', serviceName: 'hub-b', brokerPort: 8443 },
      ],
    ]) {
      expect(() => compileApplicationEksProductPlan(
        outputs,
        neutralProductSpec({ satelliteBrokerRoutes: invalid }),
      )).toThrow('PRODUCT_SATELLITE_BROKER_ROUTE_INVALID');
    }
  });

  test('supports opt-in satelliteHttpRoutes scoped to allowedPublicHostnames and explicit subpaths without rewriting product.identity', () => {
    const baseOutputs = neutralIdentityPlatformOutputs();
    const outputsWithoutPublic = readApplicationAwsPlatformOutputs(JSON.stringify(baseOutputs));
    const baseline = compileApplicationEksProductPlan(
      outputsWithoutPublic,
      neutralProductSpec({ identity: neutralIdentity }),
    );
    expect(baseline.plan.resources.find(({ id }) => id === 'product.satellite-http-routes')).toBeUndefined();

    // Missing publicGateway / unauthorized hostname fails closed.
    expect(() => compileApplicationEksProductPlan(
      outputsWithoutPublic,
      neutralProductSpec({
        identity: neutralIdentity,
        satelliteHttpRoutes: [{
          name: 'edge-http',
          hostname: 'satellites.example.test',
          pathPrefixes: ['/v1/satellite'],
          serviceName: 'guestbook-edge-http-hub',
        }],
      }),
    )).toThrow('PRODUCT_SATELLITE_HTTP_ROUTE_INVALID');

    const withAllowedHost = readApplicationAwsPlatformOutputs(JSON.stringify({
      ...baseOutputs,
      gateways: [
        ...baseOutputs.gateways.filter((g) => g.name !== 'public'),
        {
          name: 'public',
          namespace: 'platform-gateway',
          environments: [],
          enabled: true,
          tlsEnabled: true,
          allowedPublicHostnames: [{
            product: 'guestbook',
            environment: 'staging',
            hostnames: ['satellites.example.test'],
          }],
        },
      ],
    }));

    const withSatelliteHttp = compileApplicationEksProductPlan(
      withAllowedHost,
      neutralProductSpec({
        identity: neutralIdentity,
        satelliteHttpRoutes: [{
          name: 'edge-http',
          hostname: 'satellites.example.test',
          pathPrefixes: ['/v1/satellite', '/satellite/install.sh', '/satellite/activate', '/v1/public/satellite-network'],
          serviceName: 'guestbook-edge-http-hub',
        }],
      }),
    );

    // product.identity stays byte-identical to the baseline without satelliteHttpRoutes.
    expect(withSatelliteHttp.plan.resources.find(({ id }) => id === 'product.identity'))
      .toEqual(baseline.plan.resources.find(({ id }) => id === 'product.identity'));
    expect(withSatelliteHttp.plan.resources.find(({ id }) => id === 'product.public-ingress')).toBeUndefined();
    expect(withSatelliteHttp.bindings.hostname).toBe(baseline.bindings.hostname);
    expect(withSatelliteHttp.bindings.gateway).toEqual(baseline.bindings.gateway);
    expect(baseline.bindings.publicGateway).toEqual({
      name: 'public',
      namespace: 'platform-gateway',
      allowedPublicHostnames: [],
      protectedDomain: baseOutputs.platform.parentDomain.toLowerCase(),
    });
    expect(readApplicationEksProductBindings(JSON.stringify(baseline.bindings))?.publicGateway).toEqual(
      baseline.bindings.publicGateway,
    );
    const noPublicGatewayPlan = compileApplicationEksProductPlan(
      readApplicationAwsPlatformOutputs(JSON.stringify({
        ...baseOutputs,
        gateways: baseOutputs.gateways.filter((g) => g.name !== 'public'),
      })),
      neutralProductSpec({ identity: neutralIdentity }),
    );
    expect(noPublicGatewayPlan.bindings.publicGateway).toBeUndefined();
    expect(readApplicationEksProductBindings(JSON.stringify(noPublicGatewayPlan.bindings))?.publicGateway).toBeUndefined();
    expect(withSatelliteHttp.bindings.publicGateway).toEqual({
      name: 'public',
      namespace: 'platform-gateway',
      listener: 'https',
      allowedPublicHostnames: ['satellites.example.test'],
      protectedDomain: baseOutputs.platform.parentDomain.toLowerCase(),
    });
    expect(readApplicationEksProductBindings(JSON.stringify(withSatelliteHttp.bindings))?.publicGateway).toEqual(
      withSatelliteHttp.bindings.publicGateway,
    );
    expect(() => readApplicationEksProductBindings(JSON.stringify({
      ...withSatelliteHttp.bindings,
      publicGateway: {
        ...withSatelliteHttp.bindings.publicGateway,
        allowedPublicHostnames: ['*.example.test'],
      },
    }))).toThrow('PRODUCT_PLATFORM_BINDINGS_INVALID');
    expect(() => readApplicationEksProductBindings(JSON.stringify({
      ...withSatelliteHttp.bindings,
      publicGateway: {
        ...withSatelliteHttp.bindings.publicGateway,
        allowedPublicHostnames: ['satellites.example.test', 'satellites.example.test'],
      },
    }))).toThrow('PRODUCT_PLATFORM_BINDINGS_INVALID');

    expect(withSatelliteHttp.plan.resources.find(({ id }) => id === 'product.satellite-http-routes')?.configuration).toMatchObject({
      composition: 'eks-product-satellite-http-routes',
      spec: {
        namespace: 'guestbook-staging',
        routes: [{
          name: 'edge-http',
          hostname: 'satellites.example.test',
          pathPrefixes: ['/v1/satellite', '/satellite/install.sh', '/satellite/activate', '/v1/public/satellite-network'],
          serviceName: 'guestbook-edge-http-hub',
          httpPort: 8090,
          gatewayName: 'public',
          gatewayNamespace: 'platform-gateway',
          gatewaySectionName: 'https',
          podSelectorLabels: { 'app.kubernetes.io/name': 'guestbook-edge-http-hub' },
        }],
      },
    });

    for (const invalid of [
      [{ name: 'Bad_Name', hostname: 'satellites.example.test', pathPrefixes: ['/v1/satellite'], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'unlisted.example.test', pathPrefixes: ['/v1/satellite'], serviceName: 'hub' }],
      [{ name: 'a', hostname: withAllowedHost.platform.parentDomain, pathPrefixes: ['/v1/satellite'], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: [], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: ['/'], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: ['/v1'], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: ['/v1/internal'], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: ['/v1/internal/admin'], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: ['/V1/INTERNAL'], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: ['/v1/%69nternal'], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: ['/v1/foo\\bar'], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: ['/v1/./satellite'], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: ['/__archimancy'], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: ['/__archimancy/v1/readyz'], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: ['/v1/satellite/'], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: ['/v1/../admin'], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: ['/v1/satellite?x=1'], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: ['/v1/satellite', '/V1/SATELLITE'], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: ['/v1/satellite', '/v1/satellite'], serviceName: 'hub' }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: ['/v1/satellite'], serviceName: 'hub', httpPort: 0 }],
      [{ name: 'a', hostname: 'satellites.example.test', pathPrefixes: ['/v1/satellite'], serviceName: 'hub', podSelectorLabels: {} }],
    ]) {
      expect(() => compileApplicationEksProductPlan(
        withAllowedHost,
        neutralProductSpec({ identity: neutralIdentity, satelliteHttpRoutes: invalid }),
      )).toThrow('PRODUCT_SATELLITE_HTTP_ROUTE_INVALID');
    }
  });

  test('rejects combining publicIngress with active cross-product inbound machineIdentity.grants', () => {
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(neutralIdentityPlatformOutputs()));
    const splitOutputs = {
      ...outputs,
      cluster: {
        ...outputs.cluster,
        publicSubnetCidrs: ['10.80.0.0/20', '10.80.16.0/20'],
        privateSubnetCidrs: ['10.80.128.0/20', '10.80.144.0/20'],
        controlPlaneCidrs: ['10.80.128.0/20', '10.80.144.0/20'],
        albIngressEnabled: true,
      },
    };
    const validCert = 'arn:aws:acm:us-east-1:123456789012:certificate/01234567-89ab-cdef-0123-456789abcdef';
    const producer = neutralProductSpec({
      identity: neutralIdentity,
      machineIdentity: {
        grants: [{
          consumer: 'portal',
          client: 'catalog-reader',
          revision: 1,
          role: 'reader',
          scopes: ['catalog:read'],
        }],
      },
      publicIngress: {
        hosts: ['app.example.com'],
        certificateArn: validCert,
      },
    });
    const consumer = {
      product: 'portal',
      environment: 'staging',
      machineIdentity: {
        clients: [{ producer: 'guestbook', client: 'catalog-reader', revision: 1 }],
      },
    };
    expect(() => compileApplicationEksProductPlan(splitOutputs, producer, [consumer]))
      .toThrow(/PRODUCT_PUBLIC_INGRESS_MACHINE_GRANT_CONFLICT.*identityIssuer/u);

    // Explicit identityIssuer: 'internal' allows publicIngress alongside active inbound machineIdentity.grants,
    // keeping Hydra's issuer and publicUrl on the internal origin while browser flows use publicOrigin.
    const internalIssuerPlan = compileApplicationEksProductPlan(
      splitOutputs,
      {
        ...producer,
        publicIngress: {
          hosts: ['app.example.com'],
          certificateArn: validCert,
          identityIssuer: 'internal',
        },
      },
      [consumer],
    );
    const internalHostname = internalIssuerPlan.bindings.hostname;
    expect(internalIssuerPlan.bindings.identity?.issuer).toBe(`https://${internalHostname}`);
    expect(internalIssuerPlan.bindings.identity?.hydra.publicUrl).toBe(`https://${internalHostname}`);
    expect(internalIssuerPlan.bindings.publicIngress?.identityIssuer).toBe('internal');
    expect(internalIssuerPlan.bindings.publicIngress?.publicOrigin).toBe('https://app.example.com');
    const identitySpec = internalIssuerPlan.plan.resources.find(({ id }) => id === 'product.identity')?.configuration.spec;
    expect(identitySpec).toMatchObject({
      issuer: `https://${internalHostname}`,
      browserOrigin: 'https://app.example.com',
    });
    const identityClientsSpec = internalIssuerPlan.plan.resources.find(({ id }) => id === 'product.identity-clients')?.configuration.spec;
    expect(identityClientsSpec).toMatchObject({
      audience: `https://${internalHostname}`,
    });
    expect(readApplicationEksProductBindings(JSON.stringify(internalIssuerPlan.bindings))?.publicIngress?.identityIssuer).toBe('internal');

    // Invalid identityIssuer value or setting identityIssuer without identity fails closed.
    expect(() => compileApplicationEksProductPlan(
      splitOutputs,
      {
        ...producer,
        publicIngress: {
          hosts: ['app.example.com'],
          certificateArn: validCert,
          // typecast: intentionally passes an unsupported identityIssuer value to assert runtime rejection.
          identityIssuer: 'hybrid' as unknown as 'public',
        },
      },
      [consumer],
    )).toThrow(/PRODUCT_PUBLIC_INGRESS_INVALID.*identityIssuer/u);
    expect(() => compileApplicationEksProductPlan(
      splitOutputs,
      neutralProductSpec({
        publicIngress: {
          hosts: ['app.example.com'],
          certificateArn: validCert,
          identityIssuer: 'internal',
        },
      }),
    )).toThrow(/PRODUCT_PUBLIC_INGRESS_INVALID.*requires product identity/u);
  });

  test('supports publicIngress.routes with and without identity and enforces strict validation', () => {
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(neutralIdentityPlatformOutputs()));
    const splitOutputs = {
      ...outputs,
      cluster: {
        ...outputs.cluster,
        publicSubnetCidrs: ['10.80.0.0/20', '10.80.16.0/20'],
        privateSubnetCidrs: ['10.80.128.0/20', '10.80.144.0/20'],
        controlPlaneCidrs: ['10.80.128.0/20', '10.80.144.0/20'],
        albIngressEnabled: true,
      },
    };
    const validCert = 'arn:aws:acm:us-east-1:123456789012:certificate/01234567-89ab-cdef-0123-456789abcdef';

    const routes = [
      {
        name: 'api-v1',
        paths: [{ path: '/api/v1' }, { path: '/healthz', pathType: 'Exact' as const }],
        serviceName: 'guestbook-api',
        servicePort: 80,
        targetPort: 8080,
        healthCheckSuccessCodes: '200-299',
        podSelectorLabels: { app: 'guestbook-api' },
      },
      {
        name: 'ws',
        paths: [{ path: '/ws', pathType: 'Prefix' as const }],
        serviceName: 'guestbook-ws',
        targetPort: 8090,
        order: 40,
        healthCheckPath: '/ws/ready',
      },
    ];

    for (const withIdentity of [false, true]) {
      const compiled = compileApplicationEksProductPlan(
        splitOutputs,
        neutralProductSpec({
          ...(withIdentity ? { identity: neutralIdentity } : {}),
          publicIngress: {
            hosts: ['app.example.com', 'www.example.com'],
            certificateArn: validCert,
            routes,
          },
        }),
      );
      expect(compiled.plan.resources.find(({ id }) => id === 'product.public-ingress')?.configuration.spec).toMatchObject({
        name: 'guestbook-public',
        ...(withIdentity ? { identity: expect.any(Object) } : {}),
        routes: [
          {
            name: 'api-v1',
            paths: [{ path: '/api/v1', pathType: 'Prefix' }, { path: '/healthz', pathType: 'Exact' }],
            serviceName: 'guestbook-api',
            servicePort: 80,
            targetPort: 8080,
            order: 30,
            healthCheckPath: '/ready',
            healthCheckSuccessCodes: '200-299',
          },
          {
            name: 'ws',
            paths: [{ path: '/ws', pathType: 'Prefix' }],
            serviceName: 'guestbook-ws',
            servicePort: 8090,
            targetPort: 8090,
            order: 40,
            healthCheckPath: '/ws/ready',
          },
        ],
      });
      expect(compiled.plan.resources.find(({ id }) => id === 'product.tenant')?.configuration.spec).toMatchObject({
        publicIngress: {
          cidrs: ['10.80.0.0/20', '10.80.16.0/20'],
          port: 3000,
          podSelectorLabels: { 'app.kubernetes.io/name': 'guestbook-web' },
          ...(withIdentity ? { identity: true } : {}),
          extraBackends: [
            { name: 'api-v1', port: 8080, podSelectorLabels: { app: 'guestbook-api' } },
            { name: 'ws', port: 8090, podSelectorLabels: { 'app.kubernetes.io/name': 'guestbook-ws' } },
          ],
        },
      });
    }

    // Mixed explicit + default orders skip already-claimed values cleanly (31, 30, 32).
    const mixedOrders = compileApplicationEksProductPlan(
      splitOutputs,
      neutralProductSpec({
        publicIngress: {
          hosts: ['app.example.com'],
          certificateArn: validCert,
          routes: [
            { name: 'explicit', paths: [{ path: '/explicit' }], serviceName: 'guestbook-explicit', targetPort: 8081, order: 31 },
            { name: 'first-default', paths: [{ path: '/first' }], serviceName: 'guestbook-first', targetPort: 8082 },
            { name: 'second-default', paths: [{ path: '/second' }], serviceName: 'guestbook-second', targetPort: 8083 },
          ],
        },
      }),
    );
    // typecast: plan resource configuration spec is inspected structurally in assertions below.
    const mixedRouteOrders = (mixedOrders.plan.resources.find(({ id }) => id === 'product.public-ingress')?.configuration.spec as {
      routes: { name: string; order: number }[];
    }).routes.map(({ name, order }) => ({ name, order }));
    expect(mixedRouteOrders).toEqual([
      { name: 'explicit', order: 31 },
      { name: 'first-default', order: 30 },
      { name: 'second-default', order: 32 },
    ]);

    // Empty routes array is omitted cleanly.
    const emptyRoutes = compileApplicationEksProductPlan(
      splitOutputs,
      neutralProductSpec({
        publicIngress: { hosts: ['app.example.com'], certificateArn: validCert, routes: [] },
      }),
    );
    expect(emptyRoutes.plan.resources.find(({ id }) => id === 'product.public-ingress')?.configuration.spec).not.toHaveProperty('routes');
    // typecast: plan resource configuration spec is inspected structurally in assertions below.
    expect((emptyRoutes.plan.resources.find(({ id }) => id === 'product.tenant')?.configuration.spec as { publicIngress?: Record<string, unknown> })?.publicIngress).not.toHaveProperty('extraBackends');

    const baseRoute = { name: 'api', paths: [{ path: '/api' }], serviceName: 'guestbook-api', targetPort: 8080 };
    const invalidRoutesCases: unknown[] = [
      'not-an-array',
      [{ ...baseRoute, name: '' }],
      [{ ...baseRoute, name: 'Bad_Name' }],
      [{ ...baseRoute, name: 'identity-kratos' }],
      [{ ...baseRoute, name: 'identity-hydra' }],
      [baseRoute, { ...baseRoute, serviceName: 'other' }],
      [{ ...baseRoute, paths: [] }],
      [{ ...baseRoute, paths: [{ path: 'api' }] }],
      [{ ...baseRoute, paths: [{ path: '/api?foo=1' }] }],
      [{ ...baseRoute, paths: [{ path: '/api#frag' }] }],
      [{ ...baseRoute, paths: [{ path: '/api/../admin' }] }],
      [{ ...baseRoute, paths: [{ path: '/api path' }] }],
      [{ ...baseRoute, paths: [{ path: '/api', pathType: 'ImplementationSpecific' }] }],
      [{ ...baseRoute, serviceName: 'Invalid_Svc' }],
      [{ ...baseRoute, targetPort: 0 }],
      [{ ...baseRoute, targetPort: 70000 }],
      [{ ...baseRoute, servicePort: 0 }],
      [{ ...baseRoute, order: 0 }],
      [{ ...baseRoute, order: 10 }],
      [{ ...baseRoute, order: 20 }],
      [{ ...baseRoute, order: 100 }],
      [{ ...baseRoute, order: 101 }],
      [{ ...baseRoute, order: 30.5 }],
      [{ ...baseRoute, name: 'a', order: 45 }, { ...baseRoute, name: 'b', order: 45 }],
      [{ ...baseRoute, name: 'a', order: 30 }, { ...baseRoute, name: 'b', order: 30 }],
      [{ ...baseRoute, healthCheckPath: 'ready' }],
      [{ ...baseRoute, healthCheckSuccessCodes: 'ok' }],
      [{ ...baseRoute, healthCheckSuccessCodes: '399-200' }],
      [{ ...baseRoute, healthCheckSuccessCodes: '500' }],
      [{ ...baseRoute, podSelectorLabels: {} }],
    ];
    for (const invalidRoutes of invalidRoutesCases) {
      expect(() => compileApplicationEksProductPlan(
        splitOutputs,
        neutralProductSpec({
          publicIngress: {
            hosts: ['app.example.com'],
            certificateArn: validCert,
            // typecast: intentionally supplies malformed routes to verify validation rejection.
            routes: invalidRoutes as never,
          },
        }),
      )).toThrow('PRODUCT_PUBLIC_INGRESS_INVALID');
    }

    // Reserved NetworkPolicy names 'kratos'/'hydra' are rejected when identity is enabled.
    for (const reservedName of ['kratos', 'hydra']) {
      expect(() => compileApplicationEksProductPlan(
        splitOutputs,
        neutralProductSpec({
          identity: neutralIdentity,
          publicIngress: {
            hosts: ['app.example.com'],
            certificateArn: validCert,
            routes: [{ ...baseRoute, name: reservedName }],
          },
        }),
      )).toThrow('PRODUCT_PUBLIC_INGRESS_INVALID');
    }
  });

  test('propagates optional iamPermissionsBoundaryArn to every emitted product IAM role and rejects invalid ARNs', () => {
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(neutralIdentityPlatformOutputs()));
    const productSpec = neutralProductSpec({
      objects: {
        bucket: 'objects-alpha',
        workloads: [{ serviceAccount: 'objects-worker', provisionServiceAccount: true, operations: ['get'] }],
      },
      email: { zone: { domain: 'entries.test', hostedZoneId: 'ZNEUTRAL1' }, senderLocalPart: 'notices' },
    });

    const withoutBoundary = compileApplicationEksProductPlan(outputs, productSpec);
    const baseRoles = withoutBoundary.plan.resources.filter((entry) => entry.service === 'iam' && entry.resourceType === 'role');
    expect(baseRoles.length).toBeGreaterThanOrEqual(3);
    for (const role of baseRoles) {
      expect(role.configuration).not.toHaveProperty('permissionsBoundary');
    }

    const boundaryArn = 'arn:aws:iam::123456789012:policy/boundaries/product-boundary';
    const withBoundary = compileApplicationEksProductPlan(outputs, {
      ...productSpec,
      iamPermissionsBoundaryArn: boundaryArn,
    });
    const boundedRoles = withBoundary.plan.resources.filter((entry) => entry.service === 'iam' && entry.resourceType === 'role');
    expect(boundedRoles.length).toBe(baseRoles.length);
    for (const role of boundedRoles) {
      expect(role.configuration.permissionsBoundary).toBe(boundaryArn);
    }

    for (const invalidArn of [
      '',
      'arn:aws:iam::123456789012:role/not-a-policy',
      'arn:aws:iam::123456789012:policy/has space',
    ]) {
      expect(() => compileApplicationEksProductPlan(outputs, {
        ...productSpec,
        iamPermissionsBoundaryArn: invalidArn,
      })).toThrow(/AWS_IAM_PERMISSIONS_BOUNDARY_INVALID/u);
    }
  });

  test('scopes cross-product machine-client reader IAM to exact ARNs instead of own-product wildcards', () => {
    const outputs = neutralIdentityPlatformOutputs();
    const key = { client: 'event-reader', revision: 1 };
    const { clientId } = applicationEksProductMachineCredential(
      { producer: 'guestbook', consumer: 'reports', ...key },
      'staging',
    );
    const readStatements = (plan: ReturnType<typeof compileApplicationEksProductPlan>['plan']) =>
      // typecast: test reads emitted product.secrets-reader IAM statements array.
      (plan.resources.find(({ id }) => id === 'product.secrets-reader')?.configuration.statements ?? []) as readonly {
        readonly actions?: readonly string[];
        readonly resources?: readonly string[];
        readonly conditions?: unknown;
      }[];

    // 1) SSM producer, consumer with NO local SSM secrets -> exact SSM parameter ARN only (no wildcard).
    const ssmProducer = neutralProductSpec({
      identity: neutralIdentity,
      workloadSecretStore: 'ssm-parameter-store',
      machineIdentity: {
        grants: [{ ...key, consumer: 'reports', role: 'entry-reader', scopes: ['entries:read'] }],
      },
    });
    const ssmOnlyConsumer = neutralProductSpec({
      product: 'reports',
      databases: [],
      secrets: [],
      workloadSecretStore: 'ssm-parameter-store',
      machineIdentity: { clients: [{ ...key, producer: 'guestbook' }] },
    });
    const ssmOnlyPlan = compileApplicationEksProductPlan(outputs, ssmOnlyConsumer, [ssmProducer]);
    const ssmOnlyStatements = readStatements(ssmOnlyPlan.plan);
    expect(ssmOnlyStatements).toContainEqual({
      effect: 'Allow',
      actions: ['ssm:GetParameter', 'ssm:GetParameters'],
      resources: [`arn:aws:ssm:${outputs.platform.region}:${outputs.platform.accountId}:parameter/reports/staging/identity/${clientId}`],
    });
    expect(ssmOnlyStatements).toContainEqual({
      effect: 'Allow',
      actions: ['kms:Decrypt'],
      resources: [outputs.retained.encryptionKeyArn],
      conditions: { StringEquals: { 'kms:ViaService': `ssm.${outputs.platform.region}.amazonaws.com` } },
    });
    expect(JSON.stringify(ssmOnlyStatements)).not.toContain('/reports/staging/*');

    // 2) Secrets Manager producer, consumer with NO local Secrets Manager secrets -> exact secret ARN only (no wildcard).
    const smProducer = neutralProductSpec({
      identity: neutralIdentity,
      workloadSecretStore: 'secrets-manager',
      machineIdentity: {
        grants: [{ ...key, consumer: 'reports', role: 'entry-reader', scopes: ['entries:read'] }],
      },
    });
    const smOnlyConsumer = neutralProductSpec({
      product: 'reports',
      databases: [],
      secrets: [],
      workloadSecretStore: 'ssm-parameter-store',
      machineIdentity: { clients: [{ ...key, producer: 'guestbook' }] },
    });
    const smOnlyPlan = compileApplicationEksProductPlan(outputs, smOnlyConsumer, [smProducer]);
    const smOnlyStatements = readStatements(smOnlyPlan.plan);
    expect(smOnlyStatements).toContainEqual({
      effect: 'Allow',
      actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
      resources: [`arn:aws:secretsmanager:${outputs.platform.region}:${outputs.platform.accountId}:secret:/reports/staging/identity/${clientId}-??????`],
    });
    expect(smOnlyStatements).toContainEqual({
      effect: 'Allow',
      actions: ['kms:Decrypt'],
      resources: [outputs.retained.encryptionKeyArn],
      conditions: { StringEquals: { 'kms:ViaService': `secretsmanager.${outputs.platform.region}.amazonaws.com` } },
    });
    expect(JSON.stringify(smOnlyStatements)).not.toContain('/reports/staging/*');

    // 3) Consumer WITH local secrets in its own store still receives its own-product prefix cleanly.
    const ownSsmConsumer = neutralProductSpec({
      product: 'reports',
      databases: [],
      secrets: [{ id: 'api', keys: ['token'], store: 'ssm-parameter-store' }],
      workloadSecretStore: 'ssm-parameter-store',
      machineIdentity: { clients: [{ ...key, producer: 'guestbook' }] },
    });
    const ownSsmPlan = compileApplicationEksProductPlan(outputs, ownSsmConsumer, [ssmProducer]);
    expect(readStatements(ownSsmPlan.plan)).toContainEqual({
      effect: 'Allow',
      actions: ['ssm:GetParameter', 'ssm:GetParameters'],
      resources: [`arn:aws:ssm:${outputs.platform.region}:${outputs.platform.accountId}:parameter/reports/staging/*`],
    });

    const ownSmConsumer = neutralProductSpec({
      product: 'reports',
      databases: [],
      secrets: [{ id: 'api', keys: ['token'], store: 'secrets-manager' }],
      workloadSecretStore: 'secrets-manager',
      machineIdentity: { clients: [{ ...key, producer: 'guestbook' }] },
    });
    const ownSmPlan = compileApplicationEksProductPlan(outputs, ownSmConsumer, [smProducer]);
    expect(readStatements(ownSmPlan.plan)).toContainEqual({
      effect: 'Allow',
      actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
      resources: [`arn:aws:secretsmanager:${outputs.platform.region}:${outputs.platform.accountId}:secret:/reports/staging/*`],
    });
  });

  test('validates and forwards optional identity.selfServiceUiPaths cleanly', () => {
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(neutralIdentityPlatformOutputs()));

    // Omitting selfServiceUiPaths leaves the plan spec minimal (composition applies canonical defaults).
    const defaultPlan = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({ identity: neutralIdentity }),
    );
    expect(defaultPlan.plan.resources.find(({ id }) => id === 'product.identity')?.configuration.spec)
      .not.toHaveProperty('selfServiceUiPaths');

    // Custom relative paths are normalized and forwarded to product.identity.
    const customPlan = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: {
          ...neutralIdentity,
          selfServiceUiPaths: {
            login: '/login/',
            registration: '/register/',
            recovery: '/reset-password',
            verification: '/confirm-email',
            settings: '/profile/settings/',
            error: '/auth-error',
          },
        },
      }),
    );
    expect(customPlan.plan.resources.find(({ id }) => id === 'product.identity')?.configuration.spec)
      .toMatchObject({
        selfServiceUiPaths: {
          login: '/login',
          registration: '/register',
          recovery: '/reset-password',
          verification: '/confirm-email',
          settings: '/profile/settings',
          error: '/auth-error',
        },
      });

    // Rejects invalid path formats and unknown flow keys fail-closed.
    for (const invalidPaths of [
      { login: '' },
      { login: 'sign-in' },
      { registration: 'https://evil.example/sign-up' },
      { recovery: '//evil.example/recover' },
      { verification: '/verify?next=/' },
      { settings: '/account#security' },
      { error: '/auth/../escape' },
      { login: '/sign in' },
      { login: '/sign%2fin' },
      { unknownFlow: '/custom' },
      // typecast: intentionally supplies non-string value to verify runtime rejection.
      { login: 123 as never },
    ]) {
      expect(() => compileApplicationEksProductPlan(
        outputs,
        neutralProductSpec({
          identity: {
            ...neutralIdentity,
            // typecast: intentionally supplies malformed overrides to verify validation rejection.
            selfServiceUiPaths: invalidPaths as never,
          },
        }),
      )).toThrow('PRODUCT_IDENTITY_UI_PATH_INVALID');
    }
  });

  test('validates OIDC nameTraitKey and rejects identitySchema trait mismatches at compile time', () => {
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(neutralIdentityPlatformOutputs()));
    const strictDisplayNameSchema = JSON.stringify({
      $id: 'https://schemas.example.test/account-display-name',
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        traits: {
          type: 'object',
          properties: {
            email: { type: 'string', format: 'email' },
            displayName: { type: 'string' },
          },
          required: ['email'],
          additionalProperties: false,
        },
      },
    });
    const strictEmailOnlySchema = JSON.stringify({
      $id: 'https://schemas.example.test/account-email-only',
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        traits: {
          type: 'object',
          properties: {
            email: { type: 'string', format: 'email' },
          },
          required: ['email'],
          additionalProperties: false,
        },
      },
    });
    const strictNoEmailSchema = JSON.stringify({
      $id: 'https://schemas.example.test/account-no-email',
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        traits: {
          type: 'object',
          properties: {
            name: { type: 'string' },
          },
          additionalProperties: false,
        },
      },
    });

    // Default mapName (true -> 'name') against strict schema lacking 'name' fails closed at compile time.
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: {
          identitySchema: strictDisplayNameSchema,
          oidcProviders: [{ id: 'google', provider: 'google' }],
        },
      }),
    )).toThrow(/IDENTITY_OIDC_TRAIT_SCHEMA_MISMATCH.*traits\.name/u);

    // Explicit nameTraitKey: 'displayName' passes compile-time check and forwards nameTraitKey.
    const mapped = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: {
          identitySchema: strictDisplayNameSchema,
          oidcProviders: [{ id: 'google', provider: 'google', nameTraitKey: 'displayName' }],
        },
      }),
    );
    expect(mapped.plan.resources.find(({ id }) => id === 'product.identity')?.configuration.spec)
      .toMatchObject({
        oidcProviders: [expect.objectContaining({ id: 'google', nameTraitKey: 'displayName' })],
      });

    // mapName: false against strict schema lacking 'name' passes cleanly.
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: {
          identitySchema: strictEmailOnlySchema,
          oidcProviders: [{ id: 'google', provider: 'google', mapName: false }],
        },
      }),
    )).not.toThrow();

    // Missing 'email' trait under additionalProperties: false fails closed.
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: {
          identitySchema: strictNoEmailSchema,
          oidcProviders: [{ id: 'google', provider: 'google' }],
        },
      }),
    )).toThrow(/IDENTITY_OIDC_TRAIT_SCHEMA_MISMATCH.*traits\.email/u);

    // Invalid nameTraitKey syntax (hyphens, empty, Jsonnet injection, duplicate email) fails closed.
    for (const invalidKey of ['', 'display-name', '1name', 'name; evil', 'name\': 1', 'email']) {
      expect(() => compileApplicationEksProductPlan(
        outputs,
        neutralProductSpec({
          identity: {
            identitySchema: strictDisplayNameSchema,
            oidcProviders: [{ id: 'google', provider: 'google', nameTraitKey: invalidKey }],
          },
        }),
      )).toThrow('PRODUCT_IDENTITY_OIDC_INVALID');
    }

    // patternProperties matching the target trait key under additionalProperties: false is admitted cleanly.
    const patternPropertiesSchema = JSON.stringify({
      $id: 'https://schemas.example.test/account-pattern-props',
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        traits: {
          type: 'object',
          properties: {
            email: { type: 'string', format: 'email' },
          },
          patternProperties: {
            '^display[A-Za-z]+$': { type: 'string' },
          },
          additionalProperties: false,
        },
      },
    });
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: {
          identitySchema: patternPropertiesSchema,
          oidcProviders: [{ id: 'google', provider: 'google', nameTraitKey: 'displayName' }],
        },
      }),
    )).not.toThrow();
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: {
          identitySchema: patternPropertiesSchema,
          oidcProviders: [{ id: 'google', provider: 'google', nameTraitKey: 'fullName' }],
        },
      }),
    )).toThrow(/IDENTITY_OIDC_TRAIT_SCHEMA_MISMATCH.*traits\.fullName/u);

    // Non-string object-typed name trait fails closed even when additionalProperties is not false.
    const objectNameSchema = JSON.stringify({
      $id: 'https://schemas.example.test/account-object-name',
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        traits: {
          type: 'object',
          properties: {
            email: { type: 'string', format: 'email' },
            name: {
              type: 'object',
              properties: {
                first: { type: 'string' },
                last: { type: 'string' },
              },
            },
          },
        },
      },
    });
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: {
          identitySchema: objectNameSchema,
          oidcProviders: [{ id: 'google', provider: 'google' }],
        },
      }),
    )).toThrow(/IDENTITY_OIDC_TRAIT_SCHEMA_MISMATCH.*traits\.name/u);
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: {
          identitySchema: objectNameSchema,
          oidcProviders: [{ id: 'google', provider: 'google', mapName: false }],
        },
      }),
    )).not.toThrow();
  });

  test('emits declarative Route 53 ALIAS records for publicIngress.dns with adoption and validation', () => {
    const baseOutputs = neutralPlatformOutputs();
    const outputs = {
      ...baseOutputs,
      cluster: { ...baseOutputs.cluster, publicSubnetCidrs: ['10.20.0.0/24', '10.20.1.0/24'], albIngressEnabled: true },
    };
    const validCert = `arn:aws:acm:${outputs.platform.region}:123456789012:certificate/11111111-1111-1111-1111-111111111111`;

    // Verified official AWS ALB canonical hosted zone IDs across classic, opt-in, GovCloud, and China regions.
    expect(albAliasHostedZoneIdForRegion('us-east-1')).toBe('Z35SXDOTRQ7X7K');
    expect(albAliasHostedZoneIdForRegion('eu-south-2')).toBe('Z0956581394HF5D5LXGAP');
    expect(albAliasHostedZoneIdForRegion('ap-southeast-5')).toBe('Z06010284QMVVW7WO5J');
    expect(albAliasHostedZoneIdForRegion('mx-central-1')).toBe('Z023552324OKD1BB28BH5');
    expect(albAliasHostedZoneIdForRegion('us-gov-east-1')).toBe('Z166TLBEWOO7G0');
    expect(albAliasHostedZoneIdForRegion('cn-north-1')).toBe('Z1GDH35T77C1KE');
    expect(albAliasHostedZoneIdForRegion('unknown-region-9')).toBeUndefined();
    expect(albAliasHostedZoneIdForRegion('__proto__')).toBeUndefined();
    expect(albAliasHostedZoneIdForRegion('toString')).toBeUndefined();

    // Baseline without dns: zero Route 53 alias records, no loadBalancerHostname output, no waitForLoadBalancer.
    const withoutDns = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        publicIngress: {
          hosts: ['app.example.com', 'www.example.com'],
          certificateArn: validCert,
        },
      }),
    );
    expect(withoutDns.plan.resources.filter(({ service }) => service === 'route53')).toEqual([]);
    const baselineIngress = withoutDns.plan.resources.find(({ id }) => id === 'product.public-ingress');
    expect(baselineIngress?.outputs.map(({ name }) => name)).toEqual(['ready']);
    expect(baselineIngress?.configuration.spec).not.toHaveProperty('waitForLoadBalancer');
    expect(withoutDns.bindings.publicIngress).not.toHaveProperty('dns');

    // Default dns options: A records only, evaluateTargetHealth=true, createOrAdoptExact lifecycle.
    const withDnsDefault = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        publicIngress: {
          hosts: ['app.example.com', 'www.example.com'],
          certificateArn: validCert,
          dns: { hostedZoneId: 'Z0123456789ABC' },
        },
      }),
    );
    const ingressWithDns = withDnsDefault.plan.resources.find(({ id }) => id === 'product.public-ingress');
    expect(ingressWithDns?.outputs.map(({ name }) => name)).toEqual(['ready', 'loadBalancerHostname']);
    expect(ingressWithDns?.configuration.spec).toMatchObject({ waitForLoadBalancer: true });

    const defaultAliases = withDnsDefault.plan.resources.filter(
      ({ service, resourceType }) => service === 'route53' && resourceType === 'alias-record',
    );
    expect(defaultAliases).toHaveLength(2);
    for (const host of ['app.example.com', 'www.example.com']) {
      const id = `product.public-ingress.dns.a.${host}`;
      expect(defaultAliases.find((entry) => entry.id === id)).toMatchObject({
        id,
        service: 'route53',
        resourceType: 'alias-record',
        physicalName: host,
        lifecycle: { ownership: 'application', deletion: 'delete', adoption: 'createOrAdoptExact' },
        configuration: {
          hostedZoneId: 'Z0123456789ABC',
          recordName: host,
          recordType: 'A',
          aliasTargetDomainName: 'output://product.public-ingress/loadBalancerHostname',
          aliasTargetHostedZoneId: 'Z35SXDOTRQ7X7K',
          evaluateTargetHealth: true,
          afterResourceIds: ['product.public-ingress'],
        },
      });
      expect(withDnsDefault.plan.edges).toContainEqual({
        from: 'product.public-ingress',
        to: id,
        relationship: 'requiresOutput',
        output: 'loadBalancerHostname',
      });
    }
    expect(readApplicationEksProductBindings(JSON.stringify(withDnsDefault.bindings))?.publicIngress?.dns).toEqual({
      hostedZoneId: 'Z0123456789ABC',
      evaluateTargetHealth: true,
      records: [
        { name: 'app.example.com', type: 'A', resourceId: 'product.public-ingress.dns.a.app.example.com' },
        { name: 'www.example.com', type: 'A', resourceId: 'product.public-ingress.dns.a.www.example.com' },
      ],
    });

    // Explicit evaluateTargetHealth=false propagates cleanly across all hosts (IPv4 A records only).
    const withEvalFalse = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        publicIngress: {
          hosts: ['app.example.com', 'www.example.com'],
          certificateArn: validCert,
          dns: { hostedZoneId: 'Z0123456789ABC', evaluateTargetHealth: false },
        },
      }),
    );
    const evalFalseAliases = withEvalFalse.plan.resources.filter(
      ({ service, resourceType }) => service === 'route53' && resourceType === 'alias-record',
    );
    expect(evalFalseAliases.map(({ id, configuration }) => ({
      id,
      type: configuration.recordType,
      evalHealth: configuration.evaluateTargetHealth,
    }))).toEqual([
      { id: 'product.public-ingress.dns.a.app.example.com', type: 'A', evalHealth: false },
      { id: 'product.public-ingress.dns.a.www.example.com', type: 'A', evalHealth: false },
    ]);
    expect(readApplicationEksProductBindings(JSON.stringify(withEvalFalse.bindings))?.publicIngress?.dns).toMatchObject({
      hostedZoneId: 'Z0123456789ABC',
      evaluateTargetHealth: false,
    });

    // Invalid dns specs fail closed with PRODUCT_PUBLIC_INGRESS_INVALID.
    for (const invalidDns of [
      null,
      [],
      'Z0123456789ABC',
      {},
      { hostedZoneId: '' },
      { hostedZoneId: 'z0123456789abc' },
      { hostedZoneId: 'A0123456789ABC' },
      { hostedZoneId: 'Z0123-456' },
      { hostedZoneId: 12345 },
      { hostedZoneId: 'Z0123456789ABC', evaluateTargetHealth: 'true' },
    ]) {
      expect(() => compileApplicationEksProductPlan(
        outputs,
        neutralProductSpec({
          publicIngress: {
            hosts: ['app.example.com'],
            certificateArn: validCert,
            // typecast: intentionally supplies malformed dns configs to verify rejection.
            dns: invalidDns as never,
          },
        }),
      )).toThrow('PRODUCT_PUBLIC_INGRESS_INVALID');
    }

    // Unknown platform region fails closed when dns requires an ALB canonical hosted zone ID.
    const unknownRegionOutputs = {
      ...outputs,
      platform: { ...outputs.platform, region: 'xx-unknown-1' },
    };
    expect(() => compileApplicationEksProductPlan(
      unknownRegionOutputs,
      neutralProductSpec({
        publicIngress: {
          hosts: ['app.example.com'],
          certificateArn: 'arn:aws:acm:xx-unknown-1:123456789012:certificate/11111111-1111-1111-1111-111111111111',
          dns: { hostedZoneId: 'Z0123456789ABC' },
        },
      }),
    )).toThrow('PRODUCT_PUBLIC_INGRESS_INVALID');
  });

  test('compiles declarative Kratos courier SMTP secrets, IAM grants, and recovery/verification flow flags', () => {
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify(neutralIdentityPlatformOutputs()));

    // Default (no courier): flows explicitly disabled, no courier ExternalSecret emitted.
    const withoutCourier = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({ identity: neutralIdentity }),
    );
    expect(withoutCourier.bindings.identity?.flows).toEqual({
      recovery: false,
      verification: false,
    });
    const withoutCourierIdentity = withoutCourier.plan.resources.find(({ id }) => id === 'product.identity');
    expect(withoutCourierIdentity?.configuration.spec).not.toHaveProperty('courier');
    const withoutCourierSecrets = withoutCourier.plan.resources.find(({ id }) => id === 'product.secrets');
    expect(JSON.stringify(withoutCourierSecrets?.configuration)).not.toContain('identity-courier-smtp');

    // Configured SMTP courier defaults verification to true and recovery to false (opt-in) and projects secret from default path.
    const withCourier = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: {
          ...neutralIdentity,
          courier: {
            smtp: {
              fromAddress: 'no-reply@example.test',
              fromName: 'Example Identity',
            },
          },
        },
      }),
    );
    expect(withCourier.bindings.identity?.flows).toEqual({
      recovery: false,
      verification: true,
    });
    const withCourierIdentity = withCourier.plan.resources.find(({ id }) => id === 'product.identity');
    expect(withCourierIdentity?.configuration.spec).toMatchObject({
      courier: {
        smtp: {
          secretName: 'identity-courier-smtp',
          connectionUriKey: 'CONNECTION_URI',
          fromAddress: 'no-reply@example.test',
          fromName: 'Example Identity',
        },
        recoveryEnabled: false,
        verificationEnabled: true,
      },
    });
    const withCourierSecrets = withCourier.plan.resources.find(({ id }) => id === 'product.secrets');
    expect(JSON.stringify(withCourierSecrets?.configuration)).toContain('identity-courier-smtp');
    expect(JSON.stringify(withCourierSecrets?.configuration)).toContain('/guestbook/staging/identity/courier');
    expect(JSON.stringify(withCourierSecrets?.configuration)).toContain('CONNECTION_URI');

    // Custom SSM secretPath outside product prefix receives an exact least-privilege IAM ARN grant and supports explicit recovery opt-in / verification opt-out.
    const customSsmCourier = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        identity: {
          ...neutralIdentity,
          courier: {
            smtp: {
              secretPath: '/shared/mail/smtp',
              store: 'ssm-parameter-store',
              connectionUriKey: 'SMTP_URI',
              fromAddress: 'auth@example.test',
            },
            recovery: true,
            verification: false,
          },
        },
      }),
    );
    expect(customSsmCourier.bindings.identity?.flows).toEqual({
      recovery: true,
      verification: false,
    });
    const readerStatements = customSsmCourier.plan.resources.find(({ id }) => id === 'product.secrets-reader')?.configuration.statements;
    expect(JSON.stringify(readerStatements)).toContain('parameter/shared/mail/smtp');

    // Invalid courier configs fail closed with PRODUCT_IDENTITY_COURIER_INVALID.
    for (const invalidCourier of [
      { recovery: true },
      { verification: true },
      { smtp: { fromAddress: 'not-an-email' } },
      { smtp: { fromAddress: 'no-reply@example.test', fromName: 'bad\nname' } },
      { smtp: { fromAddress: 'no-reply@example.test', connectionUriKey: 'bad key!' } },
      { smtp: { fromAddress: 'no-reply@example.test', secretPath: '/bad/../path' } },
      { smtp: { fromAddress: 'no-reply@example.test', store: 'vault' } },
      { smtp: { fromAddress: 'no-reply@example.test', extra: true } },
    ]) {
      expect(() => compileApplicationEksProductPlan(
        outputs,
        neutralProductSpec({
          identity: {
            ...neutralIdentity,
            // typecast: intentionally supplies invalid courier specs to verify fail-closed diagnostics.
            courier: invalidCourier as never,
          },
        }),
      )).toThrow('PRODUCT_IDENTITY_COURIER_INVALID');
    }
  });

  test('supports publicIngress mode "gateway" with Envoy HTTPRoutes, NLB Route 53 Alias, and fail-closed validation', () => {
    const baseRaw = neutralIdentityPlatformOutputs();
    const publicGatewayOutputs = (overrides?: {
      enabled?: boolean;
      tlsEnabled?: boolean | undefined;
      loadBalancer?: { dnsName: string; hostedZoneId: string } | undefined;
    }) =>
      readApplicationAwsPlatformOutputs(JSON.stringify({
        ...baseRaw,
        cluster: { ...baseRaw.cluster, albIngressEnabled: false },
        gateways: [
          { name: 'internal', namespace: 'platform-gateway', environments: ['staging'] },
          {
            name: 'public',
            namespace: 'platform-gateway',
            environments: [],
            enabled: overrides?.enabled ?? true,
            ...(overrides && 'tlsEnabled' in overrides
              ? (overrides.tlsEnabled !== undefined ? { tlsEnabled: overrides.tlsEnabled } : {})
              : { tlsEnabled: true }),
            ...(overrides && 'loadBalancer' in overrides
              ? (overrides.loadBalancer !== undefined ? { loadBalancer: overrides.loadBalancer } : {})
              : {
                  loadBalancer: {
                    dnsName: 'public-gw-lb-123456.elb.us-east-1.amazonaws.com',
                    hostedZoneId: 'Z26RNL4JYFTOTI',
                  },
                }),
            allowedPublicHostnames: [
              { product: 'guestbook', environment: 'staging', hostnames: ['app.example.org'] },
            ],
          },
        ],
      }));

    // Works even with cluster.albIngressEnabled=false!
    const compiled = compileApplicationEksProductPlan(
      publicGatewayOutputs(),
      neutralProductSpec({
        identity: neutralIdentity,
        publicIngress: {
          mode: 'gateway',
          hosts: ['app.example.org'],
          serviceName: 'guestbook-web',
          servicePort: 80,
          targetPort: 3000,
          identityIssuer: 'internal',
          routes: [
            {
              name: 'webhooks',
              paths: [{ path: '/webhooks', pathType: 'Prefix' }],
              serviceName: 'guestbook-webhooks',
              targetPort: 8080,
            },
          ],
          dns: { hostedZoneId: 'Z0123456789ABC' },
        },
      }),
    );

    // typecast: narrows the compiled plan's untyped JSON composition spec for field assertions.
    const tenantSpec = compiled.plan.resources.find(({ id }) => id === 'product.tenant')?.configuration.spec as {
      publicIngress?: Record<string, unknown>;
    };
    expect(tenantSpec.publicIngress).toEqual({
      mode: 'gateway',
      gatewayName: 'public',
      port: 3000,
      podSelectorLabels: { 'app.kubernetes.io/name': 'guestbook-web' },
      identity: true,
      extraBackends: [
        { name: 'webhooks', port: 8080, podSelectorLabels: { 'app.kubernetes.io/name': 'guestbook-webhooks' } },
      ],
    });
    expect(tenantSpec.publicIngress).not.toHaveProperty('cidrs');

    const ingressResource = compiled.plan.resources.find(({ id }) => id === 'product.public-ingress');
    expect(ingressResource?.outputs.map(({ name }) => name)).toEqual(['ready']);
    expect(ingressResource?.configuration.spec).toMatchObject({
      namespace: 'guestbook-staging',
      name: 'guestbook-public',
      mode: 'gateway',
      gatewayName: 'public',
      gatewayNamespace: 'platform-gateway',
      gatewaySectionName: 'https',
      hosts: ['app.example.org'],
      serviceName: 'guestbook-web',
      servicePort: 80,
      targetPort: 3000,
      routes: [{
        name: 'webhooks',
        paths: [{ path: '/webhooks', pathType: 'Prefix' }],
        serviceName: 'guestbook-webhooks',
        servicePort: 8080,
        targetPort: 8080,
      }],
    });
    expect(ingressResource?.configuration.spec).not.toHaveProperty('certificateArn');
    expect(ingressResource?.configuration.spec).not.toHaveProperty('ingressClassName');
    expect(ingressResource?.configuration.spec).not.toHaveProperty('waitForLoadBalancer');

    const aliasRecord = compiled.plan.resources.find(({ id }) => id === 'product.public-ingress.dns.a.app.example.org');
    expect(aliasRecord?.configuration).toEqual({
      hostedZoneId: 'Z0123456789ABC',
      recordName: 'app.example.org',
      recordType: 'A',
      aliasTargetDomainName: 'public-gw-lb-123456.elb.us-east-1.amazonaws.com',
      aliasTargetHostedZoneId: 'Z26RNL4JYFTOTI',
      evaluateTargetHealth: true,
      afterResourceIds: ['product.public-ingress'],
    });
    expect(readApplicationEksProductBindings(JSON.stringify(compiled.bindings))?.publicIngress).toEqual({
      mode: 'gateway',
      hosts: ['app.example.org'],
      publicOrigin: 'https://app.example.org',
      scheme: 'internet-facing',
      serviceName: 'guestbook-web',
      servicePort: 80,
      targetPort: 3000,
      identityIssuer: 'internal',
      dns: {
        hostedZoneId: 'Z0123456789ABC',
        evaluateTargetHealth: true,
        records: [{ name: 'app.example.org', type: 'A', resourceId: 'product.public-ingress.dns.a.app.example.org' }],
      },
    });

    // Omits gatewaySectionName when the platform public Gateway does not report tlsEnabled=true.
    const withoutTls = compileApplicationEksProductPlan(
      publicGatewayOutputs({ tlsEnabled: undefined }),
      neutralProductSpec({
        publicIngress: {
          mode: 'gateway',
          hosts: ['app.example.org'],
        },
      }),
    );
    expect(withoutTls.plan.resources.find(({ id }) => id === 'product.public-ingress')?.configuration.spec)
      .not.toHaveProperty('gatewaySectionName');

    // Fail-closed: disabled public Gateway.
    expect(() => compileApplicationEksProductPlan(
      publicGatewayOutputs({ enabled: false }),
      neutralProductSpec({ publicIngress: { mode: 'gateway', hosts: ['app.example.org'] } }),
    )).toThrow('PRODUCT_PUBLIC_INGRESS_INVALID');

    // Fail-closed: unauthorized hostname not in allowedPublicHostnames.
    expect(() => compileApplicationEksProductPlan(
      publicGatewayOutputs(),
      neutralProductSpec({ publicIngress: { mode: 'gateway', hosts: ['unlisted.example.org'] } }),
    )).toThrow(/not authorized on the platform "public" Gateway/u);

    // Fail-closed: DNS requires public Gateway loadBalancer output.
    expect(() => compileApplicationEksProductPlan(
      publicGatewayOutputs({ loadBalancer: undefined }),
      neutralProductSpec({ publicIngress: { mode: 'gateway', hosts: ['app.example.org'], dns: { hostedZoneId: 'Z0123456789ABC' } } }),
    )).toThrow(/loadBalancer\.dnsName and loadBalancer\.hostedZoneId/u);

    // Fail-closed: internal scheme and ALB-only fields rejected in mode "gateway".
    for (const invalid of [
      { mode: 'nlb', hosts: ['app.example.org'] },
      { mode: 'gateway', hosts: ['app.example.org'], scheme: 'internal' },
      { mode: 'gateway', hosts: ['app.example.org'], certificateArn: 'arn:aws:acm:us-east-1:123456789012:certificate/11111111-1111-1111-1111-111111111111' },
      { mode: 'gateway', hosts: ['app.example.org'], ingressClassName: 'alb' },
      { mode: 'gateway', hosts: ['app.example.org'], healthCheckPath: '/ready' },
      { mode: 'gateway', hosts: ['app.example.org'], sslRedirect: true },
      { mode: 'gateway', hosts: ['app.example.org'], subnets: ['subnet-0123456789abcdef0'] },
      { mode: 'gateway', hosts: ['app.example.org'], loadBalancerName: 'my-alb' },
      { mode: 'gateway', hosts: ['app.example.org'], vpcCidrs: ['10.0.0.0/16'] },
      {
        mode: 'gateway',
        hosts: ['app.example.org'],
        routes: [{ name: 'webhooks', paths: [{ path: '/webhooks' }], serviceName: 'webhooks', targetPort: 8080, order: 30 }],
      },
      {
        mode: 'gateway',
        hosts: ['app.example.org'],
        routes: [{ name: 'webhooks', paths: [{ path: '/webhooks' }], serviceName: 'webhooks', targetPort: 8080, healthCheckPath: '/health' }],
      },
      {
        mode: 'gateway',
        hosts: ['app.example.org'],
        routes: [{ name: 'webhooks', paths: [{ path: '/webhooks' }], serviceName: 'webhooks', targetPort: 8080, healthCheckSuccessCodes: '200' }],
      },
    ]) {
      expect(() => compileApplicationEksProductPlan(
        publicGatewayOutputs(),
        neutralProductSpec({
          // typecast: intentionally supplies invalid mode/ALB-only fields to verify fail-closed rejection.
          publicIngress: invalid as never,
        }),
      )).toThrow('PRODUCT_PUBLIC_INGRESS_INVALID');
    }
  });

  test('projects Rivet token from SSM Parameter Store when outputs.services.rivet.secretStore is ssm-parameter-store', () => {
    const original = neutralPlatformOutputs();
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify({
      ...original,
      services: {
        ...original.services,
        rivet: {
          namespace: 'platform-rivet',
          service: 'rivet',
          port: 6420,
          pools: ['actors', 'events'],
          credentialsPath: '/example-platform/retained/rivet/admin',
          secretStore: 'ssm-parameter-store',
          tenants: [{
            product: 'guestbook',
            environment: 'staging',
            namespace: 'guestbook-staging',
            pools: ['actors', 'events'],
            credentialsPath: '/example-platform/retained/rivet/admin',
          }],
        },
      },
    }));
    const compiled = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({
        uses: { actorRuntime: 'rivet' },
      }),
    );
    // typecast: narrows untyped plan JSON IAM statements for assertion.
    const readerStatements = compiled.plan.resources.find(({ id }) => id === 'product.secrets-reader')?.configuration.statements as {
      actions: string[];
      resources: string[];
      conditions?: Record<string, Record<string, string>>;
    }[];
    expect(readerStatements.some((s) =>
      s.actions.includes('ssm:GetParameter')
      && s.resources.includes(`arn:aws:ssm:${outputs.platform.region}:${outputs.platform.accountId}:parameter/example-platform/retained/rivet/admin`))).toBe(true);
    expect(readerStatements.some((s) =>
      s.actions.some((a) => a.startsWith('secretsmanager:'))
      && s.resources.some((r) => r.includes('rivet/admin')))).toBe(false);
    // typecast: narrows untyped plan JSON composition spec for assertion.
    const secretsSpec = compiled.plan.resources.find(({ id }) => id === 'product.secrets')?.configuration.spec as {
      ssmStoreName?: string;
      secrets: { remoteKey?: string; store?: string }[];
    };
    expect(secretsSpec.ssmStoreName).toBe('guestbook-ssm');
    expect(secretsSpec.secrets.find((entry) => entry.remoteKey === '/example-platform/retained/rivet/admin')?.store)
      .toBe('ssm-parameter-store');
  });

});
