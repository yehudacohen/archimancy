// typecast-file-boundary: the test reads plan configuration JSON as the shapes the compiler writes.
import {
  type ApplicationAwsDeploymentPlan,
  normalizeApplicationAwsDeploymentPlan,
  readApplicationAwsPlatformOutputs,
  validateApplicationAwsDeploymentPlan,
} from '@archimancy/deployment-contract';
import { describe, expect, test } from 'vitest';
import { compileApplicationAwsPlatformPlan } from '../src/aws-platform-plan.js';
import { renderApplicationAwsPlatformPlanSummary } from '../src/aws-platform-summary.js';
import { neutralInbox, neutralInClusterPlatformSpec, neutralPlatformSpec, resolveFixtureOutputs } from './fixtures/aws-platform-spec.js';

const inboxPlan = () => compileApplicationAwsPlatformPlan(neutralPlatformSpec({ inbox: neutralInbox }));
const resource = (plan: ApplicationAwsDeploymentPlan, id: string) => {
  const found = plan.resources.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`fixture resource ${id} missing`);
  return found;
};
const strings = (value: unknown): string[] => typeof value === 'string'
  ? [value]
  : Array.isArray(value) ? value.flatMap(strings) : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];

describe('AWS platform shared inbox', () => {
  test('is its own retained component in its own zone, with a disposable reader role', () => {
    const plan = inboxPlan();
    const inbox = plan.resources.filter(({ id }) => id.startsWith('retained.inbox.') || id.startsWith('inbox.'));
    expect(inbox.map(({ id, service, resourceType, physicalName, lifecycle }) => `${lifecycle.tier} ${service}/${resourceType} ${id} ${physicalName}`).sort()).toEqual([
      'disposable iam/role inbox.reader.role example-platform-inbox-reader',
      'retained route53/hosted-zone retained.inbox.zone mail.example.test',
      'retained route53/record retained.inbox.mx mail.example.test',
      'retained route53/ses-dkim-records retained.inbox.dkim-records _domainkey.mail.example.test',
      'retained s3/bucket retained.inbox.bucket example-platform-inbox-123456789012',
      'retained ses/email-identity retained.inbox.identity mail.example.test',
      'retained ses/receipt-rule retained.inbox.rule example-platform-inbox-mail',
      'retained ses/receipt-rule-set retained.inbox.rule-set example-platform-inbox',
    ]);
    expect(resource(plan, 'retained.inbox.zone').configuration).toEqual({ zoneName: 'mail.example.test', visibility: 'public', purpose: 'mail', forceDestroy: false });
    expect(resource(plan, 'retained.inbox.mx').configuration).toMatchObject({ recordName: 'mail.example.test', recordType: 'MX', values: ['10 inbound-smtp.us-east-1.amazonaws.com'] });
    expect(resource(plan, 'retained.inbox.identity').configuration).toEqual({ identity: 'mail.example.test', dkimSigningKeyLength: 'RSA_2048_BIT' });
    expect(resource(plan, 'retained.inbox.rule').configuration).toEqual({
      ruleSetResourceId: 'retained.inbox.rule-set',
      recipients: ['mail.example.test'],
      bucketResourceId: 'retained.inbox.bucket',
      objectKeyPrefix: 'incoming/',
      identityResourceId: 'retained.inbox.identity',
      mxResourceId: 'retained.inbox.mx',
      scanEnabled: true,
      tlsPolicy: 'Require',
    });
    // The rule waits for its rule set, bucket (and its SES policy), identity and MX record.
    expect(plan.edges.filter(({ to }) => to === 'retained.inbox.rule').map(({ from }) => from).sort())
      .toEqual(['retained.inbox.bucket', 'retained.inbox.identity', 'retained.inbox.mx', 'retained.inbox.rule-set']);
    expect(validateApplicationAwsDeploymentPlan(plan).filter(({ severity }) => severity === 'error')).toEqual([]);
  });

  test('the bucket lets only SES write, only under incoming/, only for this account\'s rule; the reader only reads incoming/', () => {
    const plan = inboxPlan();
    expect(resource(plan, 'retained.inbox.bucket').configuration).toEqual({
      purpose: 'inbox',
      versioning: true,
      noncurrentVersionExpirationDays: 30,
      publicAccessBlock: true,
      forceDestroy: false,
      sesDelivery: {
        prefix: 'incoming/',
        sourceAccount: '123456789012',
        sourceArn: 'arn:aws:ses:us-east-1:123456789012:receipt-rule-set/*:receipt-rule/example-platform-inbox-mail',
      },
    });
    expect(resource(plan, 'inbox.reader.role').configuration).toEqual({
      assumeService: 'pods.eks.amazonaws.com',
      assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
      statements: [
        { effect: 'Allow', actions: ['s3:GetObject'], resources: ['arn:aws:s3:::example-platform-inbox-123456789012/incoming/*'] },
        { effect: 'Allow', actions: ['s3:ListBucket'], resources: ['output://retained.inbox.bucket/bucketArn'], conditions: { StringLike: { 's3:prefix': ['incoming/*'] } } },
      ],
    });
  });

  test('nothing names the parent domain or writes its zone', () => {
    const plan = inboxPlan();
    expect(plan.protectedDnsNames).toEqual(['example.test']);
    const mail = plan.resources.filter(({ id }) => id.includes('inbox'));
    for (const { id, physicalName, configuration } of mail) {
      expect({ id, physicalName }).not.toEqual({ id, physicalName: 'example.test' });
      expect(strings(configuration).filter((value) => value.replace(/\.$/u, '') === 'example.test' || value.endsWith('@example.test'))).toEqual([]);
    }
    // Every record is in the inbox zone, at or under its name.
    for (const record of plan.resources.filter(({ service, resourceType }) => service === 'route53' && resourceType !== 'hosted-zone' && resourceType !== 'zone-vpc-association')) {
      expect(record.configuration.hostedZoneResourceId).toBe('retained.inbox.zone');
      expect(record.physicalName.endsWith('mail.example.test')).toBe(true);
    }
    // No role in the plan may change the inbox zone either.
    const route53Writers = plan.resources.filter(({ service, configuration }) => service === 'iam'
      && strings(configuration.statements).some((value) => /^route53:/u.test(value) && value !== 'route53:GetChange' && !/^route53:(List|Get)/u.test(value)));
    for (const writer of route53Writers) expect(strings(writer.configuration.statements)).not.toContain('output://retained.inbox.zone/hostedZoneArn');
  });

  test('the contract refuses an SES identity, rule or MX record at the parent domain', () => {
    const plan = inboxPlan();
    const refused = (id: string, configuration: Record<string, unknown>) => validateApplicationAwsDeploymentPlan(normalizeApplicationAwsDeploymentPlan({
      ...plan,
      resources: plan.resources.map((candidate) => candidate.id === id ? { ...candidate, configuration: { ...candidate.configuration, ...configuration } as never } : candidate),
    })).filter(({ code }) => code === 'AWS_PROTECTED_DNS_WRITE').map(({ subjectId }) => subjectId);
    expect(refused('retained.inbox.identity', { identity: 'example.test' })).toEqual(['retained.inbox.identity']);
    expect(refused('retained.inbox.rule', { recipients: ['someone@example.test'] })).toEqual(['retained.inbox.rule']);
    expect(refused('retained.inbox.rule', { recipients: ['Example.Test.'] })).toEqual(['retained.inbox.rule']);
    expect(refused('retained.inbox.mx', { recordName: 'example.test' })).toEqual(['retained.inbox.mx']);
  });

  test('the compiler refuses a subdomain that is an environment, a taken bucket id and bad addresses', () => {
    expect(() => compileApplicationAwsPlatformPlan(neutralPlatformSpec({ inbox: { ...neutralInbox, subdomain: 'prod' } }))).toThrow(/also an environment name/u);
    expect(() => compileApplicationAwsPlatformPlan(neutralPlatformSpec({ inbox: neutralInbox, buckets: [{ id: 'inbox', purpose: 'objects' }] }))).toThrow(/reserved for the inbox/u);
    expect(() => compileApplicationAwsPlatformPlan(neutralPlatformSpec({ inbox: { subdomain: 'mail', addresses: [] } }))).toThrow(/at least one address/u);
    expect(() => compileApplicationAwsPlatformPlan(neutralPlatformSpec({ inbox: { subdomain: 'mail', addresses: [{ localPart: 'a@b', purpose: 'x' }] } }))).toThrow(/local part/u);
    expect(() => compileApplicationAwsPlatformPlan(neutralPlatformSpec({ inbox: { subdomain: 'mail', addresses: [{ localPart: 'a', purpose: 'x' }, { localPart: 'a', purpose: 'y' }] } }))).toThrow(/declared twice/u);
  });

  test('an ACME contact at the inbox domain must be one of its addresses', () => {
    const base = neutralInClusterPlatformSpec({ inbox: neutralInbox });
    const inCluster = base.inCluster;
    if (!inCluster) throw new Error('fixture in-cluster block missing');
    const withEmail = (acmeEmail: string) => ({ ...base, inCluster: { ...inCluster, certManager: { ...inCluster.certManager, acmeEmail } } });
    expect(() => compileApplicationAwsPlatformPlan(withEmail('platform@mail.example.test'))).not.toThrow();
    expect(() => compileApplicationAwsPlatformPlan(withEmail('nobody@mail.example.test'))).toThrow(/not one of its declared addresses/u);
  });

  test('the outputs document publishes the inbox, and plan-only lists its delegation and rule-set behaviour', () => {
    const plan = inboxPlan();
    const document = readApplicationAwsPlatformOutputs(JSON.stringify(resolveFixtureOutputs(resource(plan, 'platform.outputs-document').configuration.document)));
    expect(document.inbox).toEqual({
      domain: 'mail.example.test',
      hostedZoneId: 'Z19FIXTURE',
      nameServers: ['ns-1.example.net', 'ns-2.example.net'],
      bucket: { name: 'retained.inbox.bucket:bucketName', arn: 'retained.inbox.bucket:bucketArn', prefix: 'incoming/' },
      readerRoleArn: 'arn:aws:iam::123456789012:role/inbox.reader.role',
      addresses: [
        { address: 'platform@mail.example.test', purpose: 'certificate authority contact' },
        { address: 'agent@mail.example.test', purpose: 'reserved for an application' },
      ],
    });
    const summary = renderApplicationAwsPlatformPlanSummary(plan, neutralPlatformSpec({ inbox: neutralInbox, awsProfile: 'example-profile' }), 'aws-platform');
    expect(summary.split('\n')[0]).toBe('Platform example-platform, profile aws-platform: account 123456789012, region us-east-1, AWS CLI profile example-profile.');
    expect(summary).toContain('NS delegations the human adds in example.test, once, from the name servers in /archimancy/example-platform/outputs: mail.example.test, prod.example.test, staging.example.test.');
    expect(summary).toContain('only when no set is active does the apply create example-platform-inbox and make it active.');
    expect(summary).toMatch(/SES receiving at the inbox \(about 1,000 messages under 256 KB; usage-based\) +\$0\.19 +\$0\.19 +\$0\.19/u);
    expect(summary).toMatch(/Hosted zones \(4\) +\$2 +\$2 +\$2/u);
  });
});
