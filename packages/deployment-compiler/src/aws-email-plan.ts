import type { ApplicationAwsService, DeploymentJsonObject } from '@archimancy/deployment-contract';

type AddEmailResource = (id: string, service: ApplicationAwsService, type: string, name: string,
  configuration: DeploymentJsonObject, outputs: readonly string[]) => string;

/** Shared Easy DKIM identity and DNS lowering for the platform inbox and product senders. */
export function addApplicationAwsSesDomainIdentity(add: AddEmailResource, options: {
  readonly prefix: string;
  readonly domain: string;
  readonly zone: DeploymentJsonObject;
  readonly configurationSetResourceId?: string;
  readonly mailFromDomain?: string;
}): string {
  const identity = add(`${options.prefix}.identity`, 'ses', 'email-identity', options.domain, {
    identity: options.domain,
    dkimSigningKeyLength: 'RSA_2048_BIT',
    ...(options.configurationSetResourceId ? { configurationSetResourceId: options.configurationSetResourceId } : {}),
    ...(options.mailFromDomain ? { mailFromDomain: options.mailFromDomain } : {}),
  }, ['identityArn', 'dkimTokens']);
  add(`${options.prefix}.dkim-records`, 'route53', 'ses-dkim-records', `_domainkey.${options.domain}`, {
    ...options.zone, identityResourceId: identity, domain: options.domain, ttlSeconds: 1800,
  }, []);
  return identity;
}

export interface ApplicationAwsProductEmailSpec {
  readonly zone: { readonly domain: string; readonly hostedZoneId: string };
  readonly senderLocalPart: string;
}

export function addApplicationAwsProductEmail(add: AddEmailResource, options: {
  readonly product: string;
  readonly environment: string;
  readonly region: string;
  readonly accountId: string;
  readonly protectedDomain: string;
  readonly platformZones: readonly string[];
  readonly email: ApplicationAwsProductEmailSpec;
}) {
  const { product, environment, region, accountId, email } = options;
  const { domain, hostedZoneId } = email.zone;
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u.test(domain)
    || domain === options.protectedDomain || domain.endsWith(`.${options.protectedDomain}`)
    || !/^Z[A-Z0-9]{6,31}$/u.test(hostedZoneId) || options.platformZones.includes(hostedZoneId)
    || !/^[a-z0-9][a-z0-9._-]{0,62}$/u.test(email.senderLocalPart)) {
    throw new Error('PRODUCT_EMAIL_ZONE_INVALID: SES sending needs a sender and a product-owned public hosted zone outside the platform domain.');
  }
  // SES owns one configuration and one MAIL FROM setting per domain identity.
  // Keep production at the product apex and give each other environment its own identity.
  const sendingDomain = environment === 'prod' ? domain : `${environment}.${domain}`;
  const sender = `${email.senderLocalPart}@${sendingDomain}`;
  const mailFrom = `bounce.${sendingDomain}`;
  const configurationSet = `${product}-${environment}`;
  const name = `${configurationSet}-ses-feedback`;
  if (name.length > 64 || mailFrom.length > 253) throw new Error('PRODUCT_EMAIL_NAME_INVALID: SES identity or configuration name is too long.');
  const ruleArn = `arn:aws:events:${region}:${accountId}:rule/${name}`;
  const queueArn = `arn:aws:sqs:${region}:${accountId}:${name}`;
  const queue = add('product.email.feedback-queue', 'sqs', 'queue', name, {
    encrypted: true, receiveWaitTimeSeconds: 20, visibilityTimeoutSeconds: 60, retentionSeconds: 604800,
    eventRuleArn: ruleArn,
  }, ['queueArn', 'queueUrl']);
  const rule = add('product.email.feedback-rule', 'eventbridge', 'rule', name, {
    targetResourceId: queue,
    eventPattern: {
      source: ['aws.ses'], account: [accountId], region: [region],
      'detail-type': ['Email Bounced', 'Email Complaint Received'],
      detail: { mail: { tags: { 'ses:configuration-set': [configurationSet] } } },
    },
  }, ['ruleArn']);
  const configurationSetResourceId = add('product.email.configuration-set', 'ses', 'configuration-set', configurationSet, {
    suppressedReasons: ['BOUNCE', 'COMPLAINT'],
  }, ['configurationSetArn', 'configurationSetName']);
  const destination = add('product.email.event-destination', 'ses', 'configuration-set-event-destination', 'feedback', {
    configurationSetResourceId, afterResourceIds: [rule],
    eventBusArn: `arn:aws:events:${region}:${accountId}:event-bus/default`,
    matchingEventTypes: ['BOUNCE', 'COMPLAINT'],
  }, []);
  const zone = { hostedZoneId, zoneName: domain };
  const record = (id: string, recordName: string, recordType: string, value: string) => add(
    `product.email.${id}`, 'route53', 'record', recordName,
    { ...zone, recordName, recordType, ttlSeconds: 300, values: [value] }, [],
  );
  const mx = record('mail-from-mx', mailFrom, 'MX', `10 feedback-smtp.${region}.amazonses.com`);
  const spf = record('mail-from-spf', mailFrom, 'TXT', '"v=spf1 include:amazonses.com -all"');
  record('dmarc', `_dmarc.${sendingDomain}`, 'TXT', '"v=DMARC1; p=quarantine; adkim=s"');
  const identity = addApplicationAwsSesDomainIdentity(add, {
    prefix: 'product.email', domain: sendingDomain, configurationSetResourceId, mailFromDomain: mailFrom,
    zone: { ...zone, afterResourceIds: [mx, spf, destination] },
  });
  return {
    sender,
    configurationSet,
    region,
    sendingDomain,
    identity,
    queueArn,
    queueUrl: `https://sqs.${region}.amazonaws.com/${accountId}/${name}`,
  };
}
