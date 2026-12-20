import { type ApplicationAwsPlanResource, type ApplicationAwsPlatformOutputs, type ApplicationEksProductSesInboxBinding, type DeploymentJsonObject, sha256Hex } from '@archimancy/deployment-contract';

/** Receipt rules for one environment on an existing, separately owned product zone. */
export interface ApplicationEksProductSesInbox {
  readonly hostedZone: { readonly id: string; readonly name: string };
  readonly domain: string;
  readonly region: string;
  /** Exact envelope recipients. A domain catch-all would intercept unrelated mail. */
  readonly recipients: readonly string[];
  /** The fixed schedule whose generated workload receives the inbox role. */
  readonly scheduleId: string;
  /** Named store in the selected product objects bucket for materialized attachments. */
  readonly attachmentStore?: string;
  /** The generated schedule's existing service account, when observed by the compiler. */
  readonly workloadServiceAccount?: string;
}

type AddResource = (
  id: string, service: ApplicationAwsPlanResource['service'], kind: string, name: string,
  config: DeploymentJsonObject, outputs: readonly string[],
) => string;

const dnsName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;
const localPart = /^[a-z0-9](?:[a-z0-9_+-]|\.(?=[a-z0-9_+-])){0,63}$/u;

export function compileApplicationEksProductSesInbox(
  outputs: ApplicationAwsPlatformOutputs,
  inbox: ApplicationEksProductSesInbox,
  product: string,
  environment: string,
  add: AddResource,
  access?: {
    readonly attachments?: { readonly bucketArn: string; readonly prefix: string };
    readonly sender?: { readonly email: string; readonly identityOutput: string };
  },
): ApplicationEksProductSesInboxBinding {
  const { region, accountId, parentDomain } = outputs.platform;
  const { domain, hostedZone: zone } = inbox;
  const platformInbox = outputs.inbox;
  if (!platformInbox) throw new Error('A product inbox requires the platform’s retained inbox bucket.');
  if (inbox.region !== region) throw new Error('A product inbox must use the platform inbox region.');
  if (!/^[a-z0-9][a-z0-9._-]{0,127}$/u.test(inbox.scheduleId)) throw new Error('A product inbox requires a named receiving schedule.');
  if (!dnsName.test(zone.name) || zone.name.length > 253 || !/^Z[A-Z0-9]+$/u.test(zone.id)
    || zone.name === parentDomain || zone.name.endsWith(`.${parentDomain}`)
    || zone.id === platformInbox.hostedZoneId || outputs.zones.some(({ hostedZoneId }) => hostedZoneId === zone.id)
    || !dnsName.test(domain) || domain.length > 253 || (domain !== zone.name && !domain.endsWith(`.${zone.name}`))) {
    throw new Error('A product inbox must name a domain in its own hosted zone outside the platform domain.');
  }
  const recipients = [...new Set(inbox.recipients)].sort();
  if (recipients.length === 0 || recipients.length > 100 || recipients.length !== inbox.recipients.length
    || recipients.some(address => !address.endsWith(`@${domain}`) || !localPart.test(address.slice(0, -(domain.length + 1))))) {
    throw new Error('A product inbox must declare unique, exact recipients at its mail domain.');
  }
  const namespace = `${product}-${environment}`;
  const name = `${namespace.slice(0, 35)}-${sha256Hex(`${product}/${environment}`).slice(0, 8)}-inbox`;
  // Outside the platform mail reader's incoming/ prefix, even when it lists all its own mail.
  const prefix = `products/${product}/${environment}/`;
  const bucket = platformInbox.bucket;
  const topicArn = `arn:aws:sns:${region}:${accountId}:${name}`;
  const queueArn = `arn:aws:sqs:${region}:${accountId}:${name}`;
  const serviceAccount = inbox.workloadServiceAccount ?? 'mail-inbox';
  if (!/^[a-z][a-z0-9-]{0,61}[a-z0-9]$/u.test(serviceAccount) || serviceAccount === 'default') {
    throw new Error('A product inbox requires a dedicated workload service account.');
  }
  if (inbox.attachmentStore && (!/^[a-z][a-z0-9-]{0,62}$/u.test(inbox.attachmentStore) || !access?.attachments)) {
    throw new Error('A product inbox attachment store requires the selected product objects bucket.');
  }
  const ruleSet = add('product.inbox.rule-set', 'ses', 'receipt-rule-set', name, {
    activation: 'require-active',
  }, ['ruleSetName', 'created']);
  const topic = add('product.inbox.topic', 'sns', 'topic', name, {
    encryptionKeyArn: outputs.retained.encryptionKeyArn,
  }, ['topicArn']);
  const deadLetterQueue = add('product.inbox.dead-letter', 'sqs', 'queue', `${name}-dead-letter`, {
    retentionSeconds: 1_209_600,
    deadLetterAllowedSourceArn: queueArn,
  }, ['queueArn', 'queueUrl']);
  const queue = add('product.inbox.queue', 'sqs', 'queue', name, {
    retentionSeconds: 1_209_600,
    visibilityTimeoutSeconds: 180,
    publishTopicArn: topicArn,
    deadLetterQueueResourceId: deadLetterQueue,
    maxReceiveCount: 5,
    afterResourceIds: [deadLetterQueue],
  }, ['queueArn', 'queueUrl']);
  const subscription = add('product.inbox.subscription', 'sns', 'sqs-subscription', name, {
    topicResourceId: topic,
    queueResourceId: queue,
    afterResourceIds: [topic, queue],
  }, ['subscriptionArn']);
  const deliveryRole = add('product.inbox.delivery-role', 'iam', 'role', `${name}-ses`, {
    assumeService: 'ses.amazonaws.com',
    assumeConditions: {
      StringEquals: { 'aws:SourceAccount': accountId },
      ArnLike: { 'aws:SourceArn': `arn:aws:ses:${region}:${accountId}:receipt-rule-set/*:receipt-rule/${name}` },
    },
    statements: [
      { effect: 'Allow', actions: ['s3:PutObject'], resources: [`${bucket.arn}/${prefix}*`] },
      { effect: 'Allow', actions: ['sns:Publish'], resources: [topicArn] },
      { effect: 'Allow', actions: ['kms:Decrypt', 'kms:GenerateDataKey'], resources: [outputs.retained.encryptionKeyArn],
        conditions: { StringEquals: { 'kms:ViaService': `sns.${region}.amazonaws.com`, 'kms:EncryptionContext:aws:sns:topicArn': topicArn } } },
    ],
  }, ['roleArn']);
  // The product sending-identity profile owns verification and DKIM for this
  // domain. The receipt rule targets that verified domain without adopting it.
  const rule = add('product.inbox.rule', 'ses', 'receipt-rule', name, {
    ruleSetResourceId: ruleSet,
    recipients,
    bucketName: bucket.name,
    objectKeyPrefix: prefix,
    topicResourceId: topic,
    subscriptionResourceId: subscription,
    deliveryRoleResourceId: deliveryRole,
    scanEnabled: true,
    tlsPolicy: 'Require',
    afterResourceIds: [ruleSet, topic, subscription, deliveryRole],
  }, ['ruleName', 'ruleSetName']);
  add('product.inbox.mx', 'route53', 'record', domain, {
    hostedZoneId: zone.id,
    zoneName: zone.name,
    recordName: domain,
    recordType: 'MX',
    ttlSeconds: 300,
    values: [`10 inbound-smtp.${region}.amazonaws.com`],
    receiptRuleResourceId: rule,
    afterResourceIds: [rule],
  }, []);
  const reader = add('product.inbox.reader-role', 'iam', 'role', `${name}-reader`, {
    assumeService: 'pods.eks.amazonaws.com',
    assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
    statements: [
      { effect: 'Allow', actions: ['s3:GetObject'], resources: [`${bucket.arn}/${prefix}*`] },
      { effect: 'Allow', actions: ['sqs:ReceiveMessage', 'sqs:DeleteMessage'], resources: [queueArn] },
      ...(access?.attachments && inbox.attachmentStore ? [
        { effect: 'Allow', actions: ['s3:GetObject', 's3:PutObject'],
          resources: [`${access.attachments.bucketArn}/${access.attachments.prefix}${inbox.attachmentStore}/*`] },
        { effect: 'Allow', actions: ['kms:Decrypt', 'kms:GenerateDataKey'], resources: [outputs.retained.encryptionKeyArn],
          conditions: { StringEquals: { 'kms:ViaService': `s3.${region}.amazonaws.com` } } },
      ] : []),
      ...(access?.sender ? [{
        effect: 'Allow', actions: ['ses:SendEmail'], resources: [access.sender.identityOutput],
        conditions: { StringEquals: { 'ses:FromAddress': access.sender.email } },
      }] : []),
    ],
  }, ['roleArn']);
  add('product.inbox.pod-identity', 'eks', 'pod-identity-association', `${name}-reader`, {
    clusterName: outputs.cluster.name,
    namespace,
    serviceAccount,
    roleResourceId: reader,
    afterResourceIds: ['product.tenant', reader],
  }, ['associationArn']);
  return { region, bucket: bucket.name, prefix, queueUrl: `https://sqs.${region}.amazonaws.com/${accountId}/${name}`,
    recipients, serviceAccount, scheduleId: inbox.scheduleId,
    ...(inbox.attachmentStore ? { attachmentStore: inbox.attachmentStore } : {}) };
}
