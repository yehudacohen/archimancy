// typecast-file-boundary: the offline test reads Alchemy's compiled stack and destroy plan records.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationAwsDeploymentPlan } from '@archimancy/deployment-contract';
import * as AWS from 'alchemy/AWS';
import { Stack } from 'alchemy/Stack';
import { Stage } from 'alchemy/Stage';
import type { CreatedResourceState } from 'alchemy/State/ResourceState';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest';
import { compileApplicationAwsPlatformPlan } from '../../deployment-compiler/src/aws-platform-plan.js';
import { neutralInbox, neutralPlatformSpec } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import {
  applicationAwsNativeProviders,
  applicationAwsNativeResourceDeclarations,
  materializeApplicationAwsNativeResources,
} from '../src/aws-native-resources.js';
import {
  type ApplicationAwsSesReceiptApi,
  deleteApplicationAwsSesReceiptRuleSet,
  reconcileApplicationAwsSesReceiptRuleSet,
} from '../src/aws-ses-receipt-rule-set.js';
import {
  type ApplicationAwsInstanceRefreshApi,
  applicationAwsLaunchTemplateDigestTag,
  isInstanceProfilePropagationError,
  refreshApplicationAwsAutoScalingGroupInstances,
  retryInstanceProfilePropagation,
} from '../src/aws-autoscaling-group-retry.js';
import { readApplicationAwsEksNodeAccessEntry, reconcileApplicationAwsEksNodeAccessEntry } from '../src/aws-eks-node-access-entry.js';
import { classifyGeneratedSecretValue, holdsGeneratedSecretValue, keepGeneratedSecretValue, reconcileKeepingGeneratedSecret } from '../src/aws-generated-secret-once.js';
import { createApplicationAwsDeployment } from '../src/aws-deployment.js';
import { runApplicationAlchemyEffect } from '../src/runtime.js';
import { applicationAlchemyState, applicationAlchemyStateService } from '../src/state.js';

vi.mock('alchemy/AlchemyContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists this factory before ordinary imports; load Layer here to avoid an uninitialized namespace.
  const [layer, os, path] = await Promise.all([import('effect/Layer'), import('node:os'), import('node:path')]);
  // The deployment's runtime logs under dotAlchemy: a temporary directory, removed after the file.
  const dotAlchemy = path.join(os.tmpdir(), `archimancy-inert-platform-plan-${process.pid}`);
  return { ...actual, AlchemyContextLive: layer.succeed(actual.AlchemyContext, { dotAlchemy, dev: false, adopt: false }) };
});
afterAll(async () => { await rm(join(tmpdir(), `archimancy-inert-platform-plan-${process.pid}`), { recursive: true, force: true }); });
// The deployment's runtime asks for configuration: an inert one, never the ambient environment.
vi.mock('alchemy/Util/ConfigProvider', async () => {
  // static-import-exception: Vitest hoists this factory before ordinary imports.
  const [effect, config] = await Promise.all([import('effect/Effect'), import('effect/ConfigProvider')]);
  return { loadConfigProvider: () => effect.succeed(config.fromUnknown({})) };
});

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const stackName = 'example-platform-offline';
const stage = 'aws';

// Offline only: fake credentials and an endpoint nothing listens on, so any
// accidental provider call fails locally instead of reaching an AWS account.
function offlineProviders(plan: ApplicationAwsDeploymentPlan) {
  return applicationAwsNativeProviders({
    accountId: plan.accountId ?? '000000000000',
    region: plan.region,
    endpoint: 'http://127.0.0.1:9',
    environment: { AWS_ACCESS_KEY_ID: 'offline', AWS_SECRET_ACCESS_KEY: 'offline' },
  });
}

interface CompiledPlatformStack {
  readonly resources: Readonly<Record<string, { readonly FQN: string; readonly LogicalId: string; readonly Type: string; readonly RemovalPolicy: string; readonly Props: Readonly<Record<string, unknown>> }>>;
  readonly services: never;
}

async function compileStack(plan: ApplicationAwsDeploymentPlan, root: string): Promise<CompiledPlatformStack> {
  const state = applicationAlchemyState({ root });
  return runApplicationAlchemyEffect<CompiledPlatformStack>(Effect.gen(function* () {
    const compiled = yield* Stack(stackName, { providers: offlineProviders(plan), state } as never, Effect.gen(function* () {
      yield* materializeApplicationAwsNativeResources(plan, { environment: {}, phase: 'foundation' });
    }) as never);
    return compiled as unknown as CompiledPlatformStack;
  }).pipe(Effect.provideService(Stage, stage)) as never, { state, configuration: ConfigProvider.fromUnknown({}) });
}

function tierOf(plan: ApplicationAwsDeploymentPlan, logicalId: string): string | undefined {
  // Supporting declarations (for example a database's subnet group) share their resource's tier.
  const owner = [...plan.resources].sort((left, right) => right.id.length - left.id.length)
    .find(({ id }) => logicalId === id || logicalId.startsWith(`${id}.`));
  return owner?.lifecycle.tier;
}

describe('AWS platform tiers in the Alchemy graph', () => {
  test('every platform resource lowers to one native Alchemy constructor', () => {
    const plan = compileApplicationAwsPlatformPlan(neutralPlatformSpec());
    const declarations = applicationAwsNativeResourceDeclarations(plan);
    const types = Object.fromEntries(declarations.map(({ id, type }) => [id, type]));
    expect(types).toMatchObject({
      cluster: 'AWS.EKS.Cluster',
      'cluster.nodegroup.stable': 'AWS.EKS.Nodegroup',
      'addon.vpc-cni': 'AWS.EKS.Addon',
      'karpenter.pod-identity': 'AWS.EKS.PodIdentityAssociation',
      'karpenter.node-access-entry': 'Archimancy.AWS.EKS.NodeAccessEntry',
      'karpenter.interruption-queue': 'AWS.SQS.Queue',
      'karpenter.rule.spot-interruption': 'AWS.EventBridge.Rule',
      'foundation.nat.group': 'AWS.AutoScaling.AutoScalingGroup',
      'foundation.nat.launch-template': 'AWS.AutoScaling.LaunchTemplate',
      'foundation.nat.interface': 'AWS.EC2.NetworkInterface',
      'retained.zone.prod.public': 'AWS.Route53.HostedZone',
      'retained.encryption-key': 'AWS.KMS.Key',
    });
    expect(declarations.some(({ type }) => type.includes('CloudFormation'))).toBe(false);
  });

  test('the NAT group create is retried while EC2 has not yet seen the new instance profile, and only then', async () => {
    const propagation = { _tag: 'ValidationError', message: 'You must use a valid fully-formed launch template. Value (example-nat) for parameter iamInstanceProfile.name is invalid. Invalid IAM Instance Profile name' };
    let attempts = 0;
    const flaky = Effect.suspend(() => (++attempts < 3 ? Effect.fail(propagation) : Effect.succeed('created')));
    expect(await Effect.runPromise(retryInstanceProfilePropagation(flaky, { times: 5, spacing: '1 millis' }))).toBe('created');
    expect(attempts).toBe(3);
    let other = 0;
    const refused = Effect.suspend(() => { other++; return Effect.fail({ _tag: 'ValidationError', message: 'MaxSize must be at least MinSize' }); });
    await expect(Effect.runPromise(retryInstanceProfilePropagation(refused, { times: 5, spacing: '1 millis' }))).rejects.toBeDefined();
    expect(other).toBe(1);
    expect(isInstanceProfilePropagationError(new Error('Invalid IAM Instance Profile name'))).toBe(true);
  });

  test('a changed launch template replaces the NAT instance; an unchanged one, a create or another change does not', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-platform-nat-'));
    roots.push(root);
    const digestOf = async (spec: ReturnType<typeof neutralPlatformSpec>) => {
      const compiled = await compileStack(compileApplicationAwsPlatformPlan(spec), root);
      const group = Object.values(compiled.resources).find(({ LogicalId }) => LogicalId === 'foundation.nat.group');
      return (group?.Props.tags as Record<string, string>)[applicationAwsLaunchTemplateDigestTag];
    };
    const base = neutralPlatformSpec();
    const digest = await digestOf(base);
    expect(digest).toMatch(/^sha256:[0-9a-f]{32}$/u);
    expect(await digestOf({ ...base, network: { ...base.network, nat: { ...base.network.nat, imageId: 'ami-0123456789abcdef1' } } })).not.toBe(digest);
    // A change elsewhere in the plan leaves the template, and so the instance, alone.
    expect(await digestOf({ ...base, buckets: [...base.buckets, { id: 'objects-extra', purpose: 'objects' }] })).toBe(digest);

    const calls: string[] = [];
    const statuses = ['Pending', 'InProgress', 'Successful'];
    const api: ApplicationAwsInstanceRefreshApi = {
      start: (group) => Effect.sync(() => { calls.push(`start ${group}`); return 'refresh-1'; }),
      status: (_group, id) => Effect.sync(() => { calls.push(`status ${id}`); return statuses.shift(); }),
    };
    const tags = (value: string) => ({ tags: { [applicationAwsLaunchTemplateDigestTag]: value } });
    const roll = (input: Parameters<typeof refreshApplicationAwsAutoScalingGroupInstances>[1]) =>
      Effect.runPromise(refreshApplicationAwsAutoScalingGroupInstances(api, input, 'example-nat', { spacing: '1 millis', times: 10 }));
    expect(await roll({ news: tags('b'), olds: tags('a'), output: {} })).toBe('refreshed');
    expect(calls).toEqual(['start example-nat', 'status refresh-1', 'status refresh-1', 'status refresh-1']);
    calls.length = 0;
    expect(await roll({ news: tags('b'), olds: tags('b'), output: {} })).toBe('unchanged');
    expect(await roll({ news: tags('b') })).toBe('unchanged');
    expect(calls).toEqual([]);
    statuses.push('Failed');
    await expect(roll({ news: tags('c'), olds: tags('b'), output: {} })).rejects.toThrow(/ended Failed/u);
  });

  test('a re-apply after a plan change passes the launch template ownership check: its tags do not change with the plan', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-platform-lt-'));
    roots.push(root);
    const templateTags = async (spec: ReturnType<typeof neutralPlatformSpec>) => {
      const plan = compileApplicationAwsPlatformPlan(spec);
      const compiled = await compileStack(plan, root);
      const template = Object.values(compiled.resources).find(({ LogicalId }) => LogicalId === 'foundation.nat.launch-template');
      return { digest: plan.digest, tags: template?.Props.tags as Record<string, string> };
    };
    const base = neutralPlatformSpec();
    const first = await templateTags(base);
    const second = await templateTags({ ...base, buckets: [...base.buckets, { id: 'objects-extra', purpose: 'objects' }] });
    expect(second.digest).not.toBe(first.digest);
    // Alchemy's reconcile refuses an existing template unless it already carries every desired tag:
    // the second apply's tags must all be on the template the first apply created.
    expect(Object.entries(second.tags).filter(([key, value]) => first.tags[key] !== value)).toEqual([]);
    expect(first.tags).not.toHaveProperty('archimancy.com/plan-digest');
    expect(first.tags).toMatchObject({ 'archimancy.com/resource-id': 'foundation.nat.launch-template', 'archimancy.com/nat': 'example-platform' });
  });

  test('a generated secret is generated only when it is created: a later reconcile keeps its value', async () => {
    const generated = { PasswordLength: 64, generateStringKey: 'value' };
    const seen: unknown[] = [];
    const inspected: string[] = [];
    // Live values by name: a well-formed generated value, and one an earlier defect left empty.
    const live: Record<string, 'generated' | 'incomplete'> = { 'example/existing': 'generated', 'example/recorded-AbCdEf': 'generated', 'example/emptied': 'incomplete' };
    const reconcile = reconcileKeepingGeneratedSecret(
      (input) => Effect.sync(() => { seen.push(input.news); return 'reconciled'; }),
      (name) => Effect.sync(() => { inspected.push(name); return live[name.replace(/^arn:.*:secret:/u, '')] ?? 'absent'; }),
    );
    const news = (name: string) => ({ name, tags: { owner: 'example' }, generateSecretString: generated });
    // A create generates the value.
    await Effect.runPromise(reconcile({ news: news('example/new') }));
    // An update of a recorded secret that holds its generated value keeps it.
    await Effect.runPromise(reconcile({ news: news('example/recorded'), output: { secretArn: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:example/recorded-AbCdEf' } }));
    // A secret that exists without a record (state lost, a raced create) keeps it too.
    await Effect.runPromise(reconcile({ news: news('example/existing') }));
    // A secret whose stored value lost its generated shape is regenerated once, recorded or not.
    await Effect.runPromise(reconcile({ news: news('example/emptied') }));
    expect(seen).toEqual([
      news('example/new'),
      { name: 'example/recorded', tags: { owner: 'example' } },
      { name: 'example/existing', tags: { owner: 'example' } },
      news('example/emptied'),
    ]);
    expect(inspected).toEqual(['example/new', 'arn:aws:secretsmanager:us-east-1:123456789012:secret:example/recorded-AbCdEf', 'example/existing', 'example/emptied']);
    // The shape check: template fields with their declared values and a non-empty generated key.
    const login = { secretStringTemplate: JSON.stringify({ username: 'example_runtime' }), generateStringKey: 'password' };
    expect(holdsGeneratedSecretValue(JSON.stringify({ username: 'example_runtime', password: 'x'.repeat(48) }), login)).toBe(true);
    expect(holdsGeneratedSecretValue('{}', login)).toBe(false);
    expect(holdsGeneratedSecretValue(JSON.stringify({ username: 'other', password: 'x' }), login)).toBe(false);
    expect(classifyGeneratedSecretValue(JSON.stringify({ username: 'other', password: 'x' }), login)).toBe('template-drift');
    expect(classifyGeneratedSecretValue('{}', login)).toBe('incomplete');
    // Live template drift fails closed without calling reconcile (never rotates AWSCURRENT mid-deploy).
    const driftSeen: unknown[] = [];
    const driftReconcile = reconcileKeepingGeneratedSecret(
      (input) => Effect.sync(() => { driftSeen.push(input.news); }),
      () => Effect.succeed('template-drift' as const),
    );
    await expect(Effect.runPromise(driftReconcile({ news: { name: 'example/role', generateSecretString: login } }))).rejects.toThrow(/RETAINED_SECRET_TEMPLATE_DRIFT/u);
    expect(driftSeen).toEqual([]);
    expect(holdsGeneratedSecretValue(JSON.stringify({ username: 'example_runtime', password: '' }), login)).toBe(false);
    expect(holdsGeneratedSecretValue('not json', generated)).toBe(false);
    expect(holdsGeneratedSecretValue(JSON.stringify({ value: 'y'.repeat(64) }), generated)).toBe(true);
    // A secret whose value is supplied is never looked up and passes through unchanged.
    const supplied = { news: { name: 'example/supplied', secretString: 'from-the-environment' } };
    expect(keepGeneratedSecretValue(supplied, true)).toBe(supplied);
  });

  test('the NAT instance survives a reboot and a replacement, and forwards traffic arriving on its second interface', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-platform-nat-'));
    roots.push(root);
    const compiled = await compileStack(compileApplicationAwsPlatformPlan(neutralPlatformSpec()), root);
    const userData = String(Object.values(compiled.resources).find(({ LogicalId }) => LogicalId === 'foundation.nat.launch-template')?.Props.userData);
    // The masquerade is loaded by the nftables service from its file, not only into the running kernel.
    expect(userData).toContain('> /etc/sysconfig/nftables.conf');
    expect(userData).toContain('systemctl enable nftables');
    expect(userData).not.toMatch(/^nft add/mu);
    expect(userData).toContain('net.ipv4.ip_forward = 1');
    expect(userData).toContain('net.ipv4.conf.all.rp_filter = 2');
    // The fixed interface is retried while a replaced instance still holds it.
    expect(userData).toMatch(/for attempt in \$\(seq 1 60\); do aws ec2 attach-network-interface .* && break;/u);
    // EC2 refuses the instance's source/dest check once a second interface is attached.
    expect(userData.indexOf('--no-source-dest-check')).toBeLessThan(userData.indexOf('attach-network-interface'));
  });

  test('a node access entry is created, read and recovered without the access-policy calls EKS refuses for node entries', async () => {
    const entries = new Map<string, string>();
    const calls: string[] = [];
    const api = {
      describe: (clusterName: string, principalArn: string) => Effect.sync(() => { calls.push('describe'); return entries.get(`${clusterName}/${principalArn}`); }),
      create: (props: { clusterName: string; principalArn: string; type: string }) => Effect.sync(() => {
        calls.push(`create ${props.type}`);
        entries.set(`${props.clusterName}/${props.principalArn}`, `arn:entry/${props.principalArn}`);
      }),
      delete: () => Effect.void,
    };
    const props = { clusterName: 'example-cluster', principalArn: 'arn:role/nodes', type: 'EC2_LINUX' };
    expect(await Effect.runPromise(readApplicationAwsEksNodeAccessEntry(api, props))).toBeUndefined();
    const created = await Effect.runPromise(reconcileApplicationAwsEksNodeAccessEntry(api, props));
    expect(created).toEqual({ ...props, accessEntryArn: 'arn:entry/arn:role/nodes' });
    // An interrupted apply recovers the entry by reading it, and a second reconcile creates nothing.
    expect(await Effect.runPromise(readApplicationAwsEksNodeAccessEntry(api, props))).toEqual(created);
    await Effect.runPromise(reconcileApplicationAwsEksNodeAccessEntry(api, props));
    expect(calls.filter((call) => call.startsWith('create'))).toEqual(['create EC2_LINUX']);
    // A record whose cluster name was stripped reads as nothing instead of crashing.
    expect(await Effect.runPromise(readApplicationAwsEksNodeAccessEntry(api, { ...props, clusterName: undefined as never }))).toBeUndefined();
  });

  test('the compiled stack retains exactly the retained tier', async () => {
    const plan = compileApplicationAwsPlatformPlan(neutralPlatformSpec());
    const root = await mkdtemp(join(tmpdir(), 'archimancy-platform-plan-'));
    roots.push(root);
    const compiled = await compileStack(plan, root);
    const declared = Object.values(compiled.resources);
    expect(declared.length).toBeGreaterThanOrEqual(plan.resources.length);
    const policies = declared.map(({ LogicalId, RemovalPolicy }) => ({ id: LogicalId, tier: tierOf(plan, LogicalId), policy: RemovalPolicy }));
    expect(policies.filter(({ tier }) => tier === undefined)).toEqual([]);
    for (const { id, tier, policy } of policies) {
      expect({ id, policy }).toEqual({ id, policy: tier === 'retained' ? 'retain' : 'destroy' });
    }
    // The retained tier holds the kinds the design names and nothing that runs.
    const retainedTypes = new Set(declared.filter(({ RemovalPolicy }) => RemovalPolicy === 'retain').map(({ Type }) => Type));
    expect([...retainedTypes].sort()).toEqual([AWS.EC2.Vpc, AWS.ECR.Repository, AWS.KMS.Key, AWS.Route53.HostedZone, AWS.S3.Bucket].map((resource) => resource.Type).sort());

  });

  test('a teardown deletes only the disposable tier: every retained record stays, so the next apply finds it', async () => {
    const plan = compileApplicationAwsPlatformPlan(neutralPlatformSpec());
    const root = await mkdtemp(join(tmpdir(), 'archimancy-platform-teardown-'));
    roots.push(root);
    const declared = Object.values((await compileStack(plan, root)).resources);
    const deployment = createApplicationAwsDeployment({
      plan, stateRoot: root, endpoint: 'http://127.0.0.1:9', environment: { AWS_ACCESS_KEY_ID: 'offline', AWS_SECRET_ACCESS_KEY: 'offline' },
    });
    // Record the whole platform as applied, under the deployment's own stack.
    const stateService = applicationAlchemyStateService({ root });
    for (const resource of declared) {
      const row: CreatedResourceState = {
        resourceType: resource.Type, namespace: undefined, fqn: resource.FQN, logicalId: resource.LogicalId,
        instanceId: `applied-${resource.LogicalId}`, providerVersion: 1, status: 'created', downstream: [], bindings: [],
        props: {} as never, attr: {} as never, removalPolicy: resource.RemovalPolicy as never,
      } as CreatedResourceState;
      await Effect.runPromise(stateService.set({ stack: deployment.stack.key, stage: deployment.stage, fqn: resource.FQN, value: row }));
    }
    const { changes } = await deployment.plan({ retainedOnly: true });
    const retained = declared.filter(({ RemovalPolicy }) => RemovalPolicy === 'retain').map(({ LogicalId }) => LogicalId).sort();
    const disposable = declared.filter(({ RemovalPolicy }) => RemovalPolicy !== 'retain').map(({ LogicalId }) => LogicalId).sort();
    expect(retained.length).toBeGreaterThan(0);
    expect(changes.filter(({ action }) => action === 'delete').map(({ id }) => id).sort()).toEqual(disposable);
    // The retained tier stays declared, so Alchemy neither deletes its resources nor drops their records.
    expect(changes.filter(({ action }) => action !== 'delete').map(({ id }) => id).sort()).toEqual(retained);
    expect(changes.filter(({ action }) => action === 'create')).toEqual([]);
  });

  test('the backups bucket carries a rule expiring noncurrent versions; other buckets carry none', async () => {
    const plan = compileApplicationAwsPlatformPlan(neutralPlatformSpec());
    const root = await mkdtemp(join(tmpdir(), 'archimancy-platform-plan-'));
    roots.push(root);
    const compiled = await compileStack(plan, root);
    const props = (id: string) => Object.values(compiled.resources).find(({ LogicalId }) => LogicalId === id)?.Props;
    expect(props('retained.bucket.backups')?.versioning).toBe('Enabled');
    expect(props('retained.bucket.backups')?.lifecycleRules).toEqual([{
      ID: 'archimancy-expire-noncurrent-versions',
      Status: 'Enabled',
      Filter: {},
      NoncurrentVersionExpiration: { NoncurrentDays: 30 },
      Expiration: { ExpiredObjectDeleteMarker: true },
    }]);
    expect(props('retained.bucket.objects-alpha')).toBeDefined();
    expect(props('retained.bucket.objects-alpha')?.lifecycleRules).toBeUndefined();

    // Explicit versioning: false lowers to S3 Versioning "Suspended" while leaving other buckets "Enabled".
    const specWithSuspended = neutralPlatformSpec();
    const suspendedPlan = compileApplicationAwsPlatformPlan({
      ...specWithSuspended,
      buckets: specWithSuspended.buckets.map((bucket) =>
        bucket.id === 'objects-alpha' ? { ...bucket, versioning: false } : bucket,
      ),
    });
    const suspendedRoot = await mkdtemp(join(tmpdir(), 'archimancy-platform-plan-suspended-'));
    roots.push(suspendedRoot);
    const suspendedCompiled = await compileStack(suspendedPlan, suspendedRoot);
    const suspendedProps = (id: string) => Object.values(suspendedCompiled.resources).find(({ LogicalId }) => LogicalId === id)?.Props;
    expect(suspendedProps('retained.bucket.backups')?.versioning).toBe('Enabled');
    expect(suspendedProps('retained.bucket.objects-alpha')?.versioning).toBe('Suspended');
  });
});

describe('the shared inbox in the Alchemy graph', () => {
  const inboxPlan = () => compileApplicationAwsPlatformPlan(neutralPlatformSpec({ inbox: neutralInbox }));

  test('renders a retained zone, identity, DKIM and MX records, bucket policy and rule, and never the account\'s active-set pointer', async () => {
    const plan = inboxPlan();
    const root = await mkdtemp(join(tmpdir(), 'archimancy-platform-inbox-'));
    roots.push(root);
    const compiled = await compileStack(plan, root);
    const declared = Object.values(compiled.resources);
    const inbox = declared.filter(({ LogicalId }) => LogicalId.includes('inbox'));
    expect(inbox.map(({ LogicalId, Type, RemovalPolicy }) => `${LogicalId} ${Type} ${RemovalPolicy}`).sort()).toEqual([
      'inbox.reader.role AWS.IAM.Role destroy',
      'retained.inbox.bucket AWS.S3.Bucket retain',
      'retained.inbox.dkim-records.1 AWS.Route53.Record retain',
      'retained.inbox.dkim-records.2 AWS.Route53.Record retain',
      'retained.inbox.dkim-records.3 AWS.Route53.Record retain',
      'retained.inbox.identity AWS.SES.EmailIdentity retain',
      'retained.inbox.mx AWS.Route53.Record retain',
      'retained.inbox.rule AWS.SES.ReceiptRule retain',
      'retained.inbox.rule-set Archimancy.AWS.SES.ReceiptRuleSet retain',
      'retained.inbox.zone AWS.Route53.HostedZone retain',
    ]);
    expect(declared.some(({ Type }) => Type === AWS.SES.ActiveReceiptRuleSet.Type || Type === AWS.SES.ReceiptRuleSet.Type)).toBe(false);
    const props = (id: string) => declared.find(({ LogicalId }) => LogicalId === id)?.Props ?? {};
    expect(props('retained.inbox.bucket').policy).toEqual([{
      Sid: 'AllowSesDelivery',
      Effect: 'Allow',
      Principal: { Service: 'ses.amazonaws.com' },
      Action: ['s3:PutObject'],
      Resource: 'arn:aws:s3:::example-platform-inbox-123456789012/incoming/*',
      Condition: {
        StringEquals: { 'aws:SourceAccount': '123456789012' },
        ArnLike: { 'aws:SourceArn': 'arn:aws:ses:us-east-1:123456789012:receipt-rule-set/*:receipt-rule/example-platform-inbox-mail' },
      },
    }]);
    // SSE-S3: SES writes as its service principal, which the retained KMS key does not grant.
    expect(props('retained.inbox.bucket').encryption).toEqual({ sseAlgorithm: 'AES256' });
    expect(props('retained.inbox.mx')).toMatchObject({ name: 'mail.example.test', type: 'MX', ttl: '300 seconds', records: ['10 inbound-smtp.us-east-1.amazonaws.com'] });
    expect(props('retained.inbox.dkim-records.1')).toMatchObject({ type: 'CNAME', ttl: '1800 seconds' });
    expect(props('retained.inbox.identity')).toMatchObject({ emailIdentity: 'mail.example.test', dkimSigningKeyLength: 'RSA_2048_BIT' });
    expect(props('retained.inbox.rule-set')).toEqual({ ruleSetName: 'example-platform-inbox' });
    expect(props('retained.inbox.rule')).toMatchObject({
      ruleName: 'example-platform-inbox-mail', enabled: true, scanEnabled: true, tlsPolicy: 'Require', recipients: ['mail.example.test'],
    });
    const action = (props('retained.inbox.rule').actions as { S3Action: Record<string, unknown> }[])[0]?.S3Action;
    expect(action?.ObjectKeyPrefix).toBe('incoming/');
    // Nothing rendered names the parent domain.
    const rendered = JSON.stringify(inbox.map(({ Props }) => Props), (_key, value) => typeof value === 'function' ? undefined : value);
    expect(rendered).not.toMatch(/"example\.test"|@example\.test"/u);
  });

  function fakeSes(active: string | undefined) {
    const calls: string[] = [];
    let current = active;
    const sets = new Set(active ? [active] : []);
    const api: ApplicationAwsSesReceiptApi = {
      activeRuleSet: () => Effect.sync(() => { calls.push('describe-active'); return current; }),
      createRuleSet: (name) => Effect.sync(() => { calls.push(`create ${name}`); sets.add(name); }),
      setActiveRuleSet: (name) => Effect.sync(() => { calls.push(`set-active ${name ?? '<none>'}`); current = name; }),
      deleteRuleSet: (name) => Effect.sync(() => { calls.push(`delete ${name}`); sets.delete(name); }),
    };
    return { api, calls, active: () => current };
  }

  test('an existing active rule set gets the rule; it is never replaced or deactivated', async () => {
    const ses = fakeSes('existing-receiving');
    const state = await Effect.runPromise(reconcileApplicationAwsSesReceiptRuleSet(ses.api, { ruleSetName: 'example-platform-inbox' }));
    expect(state).toEqual({ ruleSetName: 'existing-receiving', created: false });
    expect(ses.calls).toEqual(['describe-active']);
    await Effect.runPromise(deleteApplicationAwsSesReceiptRuleSet(ses.api, state));
    expect(ses.calls).toEqual(['describe-active']);
    expect(ses.active()).toBe('existing-receiving');
  });

  test('a product can only borrow an active set and cannot claim ownership even if its name matches', async () => {
    const props = { ruleSetName: 'current', requireActive: true };
    const ses = fakeSes('current');
    const state = await Effect.runPromise(reconcileApplicationAwsSesReceiptRuleSet(ses.api, props));
    expect(state).toEqual({ ruleSetName: 'current', created: false });
    await Effect.runPromise(deleteApplicationAwsSesReceiptRuleSet(ses.api, state));
    expect(ses.calls).toEqual(['describe-active']);
    const empty = fakeSes(undefined);
    await expect(Effect.runPromise(reconcileApplicationAwsSesReceiptRuleSet(empty.api, props))).rejects.toThrow(/no active shared/u);
    expect(empty.calls).toEqual(['describe-active']);
  });

  test('with no active rule set, the platform creates its own and makes it active; removing it deactivates only its own', async () => {
    const ses = fakeSes(undefined);
    const state = await Effect.runPromise(reconcileApplicationAwsSesReceiptRuleSet(ses.api, { ruleSetName: 'example-platform-inbox' }));
    expect(state).toEqual({ ruleSetName: 'example-platform-inbox', created: true });
    expect(ses.calls).toEqual(['describe-active', 'create example-platform-inbox', 'set-active example-platform-inbox']);
    // A second apply finds its own set active and changes nothing.
    ses.calls.length = 0;
    expect(await Effect.runPromise(reconcileApplicationAwsSesReceiptRuleSet(ses.api, { ruleSetName: 'example-platform-inbox' }))).toEqual(state);
    expect(ses.calls).toEqual(['describe-active']);
    ses.calls.length = 0;
    await Effect.runPromise(deleteApplicationAwsSesReceiptRuleSet(ses.api, state));
    expect(ses.calls).toEqual(['describe-active', 'set-active <none>', 'delete example-platform-inbox']);
  });

  test('if another set became active since, the next apply moves the rule there instead of re-pointing', async () => {
    const ses = fakeSes('someone-else');
    expect(await Effect.runPromise(reconcileApplicationAwsSesReceiptRuleSet(ses.api, { ruleSetName: 'example-platform-inbox' })))
      .toEqual({ ruleSetName: 'someone-else', created: false });
    expect(ses.calls.filter((call) => call.startsWith('set-active'))).toEqual([]);
  });
});
