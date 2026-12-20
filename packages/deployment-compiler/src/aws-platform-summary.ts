import type { ApplicationAwsDeploymentPlan, ApplicationAwsPlanResource } from '@archimancy/deployment-contract';
import { applicationAwsPlatformFinalBackup, applicationAwsPlatformStateLocation } from './aws-platform-apply.js';
import { type ApplicationAwsPlatformSpec, applicationAwsPlatformInboxPrefix } from './aws-platform-plan.js';

/**
 * A platform application's source: one AWS platform spec per assembly
 * profile, for example `aws-platform` and a throwaway-account qualification
 * profile. `archimancy deploy --profile <name>` selects one; the profile is the
 * only selector.
 */
export interface ApplicationAwsPlatformDefinition {
  readonly apiVersion: 'archimancy.awsPlatformDefinition/v1alpha1';
  readonly profiles: Readonly<Record<string, ApplicationAwsPlatformSpec>>;
}

/** Types a platform definition; the CLI validates it again when it loads it. */
export function defineApplicationAwsPlatform(definition: ApplicationAwsPlatformDefinition): ApplicationAwsPlatformDefinition {
  return definition;
}

/** The spec a profile selects from a loaded platform definition module export. */
export function selectApplicationAwsPlatformProfile(definition: unknown, profile: string): ApplicationAwsPlatformSpec {
  if (!definition || typeof definition !== 'object' || Reflect.get(definition, 'apiVersion') !== 'archimancy.awsPlatformDefinition/v1alpha1') {
    throw new Error('PLATFORM_DEFINITION_INVALID: the platform module must export an archimancy.awsPlatformDefinition/v1alpha1 definition as its default export.');
  }
  const profiles = Reflect.get(definition, 'profiles');
  const spec = profiles && typeof profiles === 'object' && Object.hasOwn(profiles, profile) ? Reflect.get(profiles, profile) : undefined;
  if (!spec || typeof spec !== 'object') {
    const known = profiles && typeof profiles === 'object' ? Object.keys(profiles).sort().join(', ') : '';
    throw new Error(`PROFILE_NOT_SELECTED: the platform definition has no profile ${profile} (profiles: ${known || '<none>'}).`);
  }
  // typecast: compileApplicationAwsPlatformPlan validates every field it reads.
  return spec as ApplicationAwsPlatformSpec;
}

/** One cost line in USD per month. */
export interface ApplicationAwsPlatformCostLine {
  readonly item: string;
  readonly runningAllMonth: number;
  /** Up 40 hours a week (173 of 730 hours), destroyed otherwise. */
  readonly upFortyHoursAWeek: number;
  /** Only the retained tier left. */
  readonly destroyed: number;
  readonly note?: string;
}

/**
 * Assumed us-east-1 on-demand list prices (USD), November 2026. They are an
 * estimate to review, not a quote; check AWS pricing before the first apply.
 */
export const applicationAwsPlatformListPrices = {
  hours: 730,
  fortyHoursAWeek: (40 * 52) / 12,
  eksClusterHour: 0.1,
  // typecast: widened so a lookup by any instance type name returns number | undefined.
  instanceHour: { 'm7g.medium': 0.0408, 'm7g.large': 0.0816, 'm7g.xlarge': 0.1632, 't4g.nano': 0.0042, 't4g.micro': 0.0084, 't4g.small': 0.0168 } as Readonly<Record<string, number>>,
  publicIpv4Hour: 0.005,
  gp3GbMonth: 0.08,
  hostedZoneMonth: 0.5,
  kmsKeyMonth: 1,
  secretMonth: 0.4,
  natRootVolumeGb: 8,
  s3StandardGbMonth: 0.023,
  s3PutPerThousand: 0.005,
  /** Assumed compressed size of one Postgres base backup while the platform is new. */
  postgresBaseBackupGb: 1,
  /** Assumed archived WAL kept over the retention window at low traffic. */
  postgresWalGb: 5,
  /** WAL segments archived per hour at low traffic (CloudNativePG's 5-minute archive timeout). */
  postgresWalSegmentsPerHour: 12,
  sesReceivedPerThousand: 0.1,
  /** Each received message is billed per 256 KB chunk as well. */
  sesReceivedChunksPerThousand: 0.09,
  /** Assumed messages received a month at the inbox while it is new. */
  inboxMessagesPerMonth: 1000,
} as const;

const round = (value: number) => Math.round(value * 100) / 100;

/** A rough monthly estimate of the platform plan, line by line. */
export function estimateApplicationAwsPlatformMonthlyCost(plan: ApplicationAwsDeploymentPlan, spec: ApplicationAwsPlatformSpec): readonly ApplicationAwsPlatformCostLine[] {
  const price = applicationAwsPlatformListPrices;
  const share = price.fortyHoursAWeek / price.hours;
  const of = (type: string) => plan.resources.filter(({ service, resourceType }) => `${service}/${resourceType}` === type);
  const hourly = (item: string, perHour: number, note?: string): ApplicationAwsPlatformCostLine => ({
    item, runningAllMonth: round(perHour * price.hours), upFortyHoursAWeek: round(perHour * price.fortyHoursAWeek), destroyed: 0, ...(note ? { note } : {}),
  });
  const monthly = (item: string, perMonth: number, retained: boolean, note?: string): ApplicationAwsPlatformCostLine => ({
    item, runningAllMonth: round(perMonth), upFortyHoursAWeek: round(retained ? perMonth : perMonth * share), destroyed: retained ? round(perMonth) : 0, ...(note ? { note } : {}),
  });
  const instance = (type: string) => {
    const hour = price.instanceHour[type];
    if (hour === undefined) throw new Error(`No list price for instance type ${type}; add it to applicationAwsPlatformListPrices.`);
    return hour;
  };
  const lines: ApplicationAwsPlatformCostLine[] = [];
  if (of('eks/cluster').length > 0) lines.push(hourly('EKS control plane', price.eksClusterHour));
  const stable = spec.cluster.stableNodeGroup;
  const stableType = stable.instanceTypes[0] ?? '';
  lines.push(hourly(`Stable nodes, ${stable.desiredSize} × ${stableType} on-demand`, stable.desiredSize * instance(stableType)));
  lines.push(hourly(`Stable node disks, ${stable.desiredSize} × ${stable.diskSizeGiB ?? 20} GB gp3`, (stable.desiredSize * (stable.diskSizeGiB ?? 20) * price.gp3GbMonth) / price.hours));
  const nat = spec.network.nat;
  lines.push(hourly(`NAT instance, ${nat.instanceType} with disk and public IPv4`, instance(nat.instanceType) + price.publicIpv4Hour + (price.natRootVolumeGb * price.gp3GbMonth) / price.hours));
  const postgres = spec.inCluster?.postgres;
  if (postgres) {
    const gigabytes = Number.parseInt(postgres.storageSize, 10) * (postgres.storageSize.endsWith('Ti') ? 1024 : 1);
    const instances = postgres.instances ?? 2;
    lines.push(hourly(`Postgres volumes, ${instances} × ${postgres.storageSize} (gp3)`, (instances * gigabytes * price.gp3GbMonth) / price.hours, 'on the stable nodes; no extra node'));
  }
  const eventLog = spec.inCluster?.eventLog;
  if (eventLog) {
    const size = eventLog.storageSize ?? '5Gi';
    const servers = stable.minSize >= 3 ? 3 : 1;
    lines.push(hourly(`Event log volumes, ${servers} × ${size} (gp3)`, (servers * Number.parseInt(size, 10) * price.gp3GbMonth) / price.hours, 'NATS on the stable nodes; no extra node'));
  }
  const rivet = spec.inCluster?.rivet;
  if (rivet) {
    const size = rivet.storageSize ?? '50Gi';
    const replicas = rivet.replicas ?? 1;
    lines.push(hourly(`Rivet engine volumes, ${replicas} × ${size} (gp3)`, (replicas * Number.parseInt(size, 10) * price.gp3GbMonth) / price.hours, 'Rivet on the stable nodes; no extra node'));
  }
  if (postgres?.backup) {
    // A destroyed platform keeps its backups: they are what a recreate restores.
    const days = retentionDays(postgres.backup.retention);
    const gigabytes = days * price.postgresBaseBackupGb + price.postgresWalGb;
    const puts = (price.postgresWalSegmentsPerHour * price.hours) / 1000;
    const storage = gigabytes * price.s3StandardGbMonth;
    lines.push({
      item: `Postgres backups in the ${postgres.backup.bucket} bucket, ${postgres.backup.retention} retention`,
      runningAllMonth: round(storage + puts * price.s3PutPerThousand),
      upFortyHoursAWeek: round(storage + puts * price.s3PutPerThousand * share),
      destroyed: round(storage),
      note: `about ${gigabytes} GB: one ${price.postgresBaseBackupGb} GB base backup a day plus WAL; grows with the data`,
    });
  }
  const clusterLoggingConfig = of('eks/cluster')[0]?.configuration?.logging;
  const clusterLogging = Array.isArray(clusterLoggingConfig)
    ? clusterLoggingConfig.filter((entry): entry is string => typeof entry === 'string')
    : spec.cluster.logging
      ? [...spec.cluster.logging]
      : ['authenticator'];
  if (clusterLogging.length > 0) {
    const heavyControlPlaneLogs = clusterLogging.includes('api') || clusterLogging.includes('audit');
    lines.push({
      item: `CloudWatch control-plane logs (${clusterLogging.join(', ')})`,
      runningAllMonth: heavyControlPlaneLogs ? 70 : 2,
      upFortyHoursAWeek: heavyControlPlaneLogs ? 17 : 0.5,
      destroyed: 0,
      note: heavyControlPlaneLogs
        ? 'usage-based, about $50–75 with api/audit vended logs enabled'
        : 'usage-based, about $1–3 with authenticator only',
    });
  }
  if (spec.inCluster?.karpenterSpotPool) {
    lines.push({ item: 'Spot nodes for product workloads', runningAllMonth: 0, upFortyHoursAWeek: 0, destroyed: 0, note: 'none until products deploy; about $24 for 2 × m7g.medium spot' });
  }
  if (spec.inbox) {
    // Receiving keeps working while the platform is destroyed: the inbox is retained.
    const thousands = price.inboxMessagesPerMonth / 1000;
    lines.push(monthly('SES receiving at the inbox', thousands * (price.sesReceivedPerThousand + price.sesReceivedChunksPerThousand), true, `about ${price.inboxMessagesPerMonth.toLocaleString('en-US')} messages under 256 KB; usage-based`));
  }
  const zones = of('route53/hosted-zone').length;
  lines.push(monthly(`Hosted zones (${zones})`, zones * price.hostedZoneMonth, true));
  const keys = of('kms/key').length;
  if (keys > 0) lines.push(monthly(`KMS key${keys > 1 ? 's' : ''} (${keys})`, keys * price.kmsKeyMonth, true));
  const secrets = of('secrets-manager/retained-generated-secret').length + of('secrets-manager/retained-certificate').length + (postgres?.databases?.length ?? 0);
  if (secrets > 0) lines.push(monthly(`Secrets Manager (${secrets} secrets, including product database connections)`, secrets * price.secretMonth, true));
  const buckets = of('s3/bucket').length;
  const tableBuckets = of('s3tables/table-bucket').length;
  const repositories = of('ecr/repository').length;
  const storageSummary = tableBuckets > 0
    ? `S3 (${buckets} buckets, ${tableBuckets} S3 Tables bucket${tableBuckets > 1 ? 's' : ''}) and ECR (${repositories} repositories)`
    : `S3 (${buckets} buckets) and ECR (${repositories} repositories)`;
  lines.push(monthly(storageSummary, 2, true, 'storage-based; small until data grows'));
  return lines;
}

function retentionDays(retention: string): number {
  const count = Number.parseInt(retention, 10);
  return retention.endsWith('w') ? count * 7 : retention.endsWith('m') ? count * 30 : count;
}

const tierLabel = { retained: 'Retained tier (kept on destroy)', disposable: 'Disposable tier (deleted on destroy)' } as const;

function describe(resource: ApplicationAwsPlanResource): string {
  if (resource.service === 'typekro') return `${resource.id}  (${String(resource.configuration.composition)})`;
  const details: string[] = [];
  const noncurrentDays = resource.configuration.noncurrentVersionExpirationDays;
  if (typeof noncurrentDays === 'number') {
    details.push(`noncurrent versions expire after ${noncurrentDays} days`);
  }
  const lifecycleRules = resource.configuration.lifecycleRules;
  if (Array.isArray(lifecycleRules) && lifecycleRules.length > 0) {
    details.push(`${lifecycleRules.length} lifecycle expiration rule${lifecycleRules.length === 1 ? '' : 's'}`);
  }
  const unreferencedFileRemoval = resource.configuration.unreferencedFileRemoval;
  if (unreferencedFileRemoval && typeof unreferencedFileRemoval === 'object' && !Array.isArray(unreferencedFileRemoval)) {
    const unreferencedDays = Reflect.get(unreferencedFileRemoval, 'unreferencedDays');
    const noncurrentRemovalDays = Reflect.get(unreferencedFileRemoval, 'noncurrentDays');
    if (typeof unreferencedDays === 'number' && typeof noncurrentRemovalDays === 'number') {
      details.push(`unreferenced files removed after ${unreferencedDays}d + ${noncurrentRemovalDays}d`);
    }
  }
  const detail = details.length > 0 ? `; ${details.join('; ')}` : '';
  return `${resource.service}/${resource.resourceType}  ${resource.id}  (${resource.physicalName}${detail})`;
}

const money = (value: number) => `$${value.toFixed(value >= 100 ? 0 : 2).replace(/\.00$/u, '')}`;

/**
 * The text `archimancy deploy --profile <p> --plan-only` prints for a platform:
 * every resource by tier, the protected DNS names and the cost estimate.
 */
export function renderApplicationAwsPlatformPlanSummary(plan: ApplicationAwsDeploymentPlan, spec: ApplicationAwsPlatformSpec, profile: string, options: { readonly applying?: boolean } = {}): string {
  const out: string[] = [];
  out.push(headline(plan, spec, profile));
  out.push(options.applying ? 'Applying this plan through Alchemy.' : 'Plan only: nothing was applied and no cloud API was called.');
  const backup = spec.inCluster?.postgres?.backup;
  if (backup) {
    const source = backup.restoreFromGeneration;
    const id = backup.restoreFromBackupId;
    out.push(`Postgres archives to generation ${backup.generation}.`);
    if (source !== undefined) {
      out.push(id ? `Postgres recovery uses generation ${source} backup ${id}.`
        : `Postgres recovery from generation ${source} requires a verified backup ID before bootstrap.`);
    }
  }
  out.push('');
  for (const tier of ['retained', 'disposable'] as const) {
    const resources = plan.resources.filter(({ lifecycle }) => lifecycle.tier === tier);
    const compositions = resources.filter(({ service }) => service === 'typekro');
    const native = resources.filter(({ service }) => service !== 'typekro');
    out.push(`${tierLabel[tier]}: ${resources.length} resources`);
    for (const resource of native) out.push(`  ${describe(resource)}`);
    if (compositions.length > 0) {
      out.push(`  In-cluster (TypeKro compositions on the cluster): ${compositions.length}`);
      for (const resource of compositions) out.push(`    ${describe(resource)}`);
    }
    out.push('');
  }
  out.push(`Protected DNS names (no resource or IAM statement may write them): ${(plan.protectedDnsNames ?? []).join(', ')}`);
  const delegated = plan.resources
    .filter(({ service, resourceType, configuration }) => service === 'route53' && resourceType === 'hosted-zone' && configuration.visibility === 'public')
    .map(({ physicalName }) => physicalName);
  out.push(`NS delegations the human adds in ${(plan.protectedDnsNames ?? []).join(', ')}, once, from the name servers in /archimancy/${plan.application}/outputs: ${delegated.join(', ')}.`);
  const inbox = plan.resources.find(({ id }) => id === 'retained.inbox.zone');
  if (inbox && spec.inbox) {
    const bucket = plan.resources.find(({ id }) => id === 'retained.inbox.bucket')?.physicalName ?? '';
    const ruleSet = plan.resources.find(({ id }) => id === 'retained.inbox.rule-set')?.physicalName ?? '';
    const addresses = spec.inbox.addresses.map(({ localPart, purpose }) => `${localPart}@${inbox.physicalName} (${purpose})`).join(', ');
    out.push(`Inbox ${inbox.physicalName}: MX to SES inbound in ${plan.region}; mail is stored in s3://${bucket}/${applicationAwsPlatformInboxPrefix}. Addresses: ${addresses}.`);
    out.push(`  Receipt rule set: at apply time the rule is added to the account's active rule set if there is one, which is never replaced; only when no set is active does the apply create ${ruleSet} and make it active.`);
  }
  out.push(stateLine(plan));
  out.push(spec.approvedFirstApply === true
    ? `Apply: approved (approvedFirstApply: true in profile ${profile}).`
    : `Apply: not approved. After approving this output, set approvedFirstApply: true in profile ${profile}'s spec, then run deploy without --plan-only.`);
  out.push('');
  const lines = estimateApplicationAwsPlatformMonthlyCost(plan, spec);
  out.push(`Monthly cost estimate (USD, us-east-1 on-demand list prices${plan.region === 'us-east-1' ? '' : `; this plan is in ${plan.region}`}):`);
  const header = ['Item', 'Running all month', 'Up 40 h a week', 'Destroyed'];
  const rows = lines.map((line) => [line.note ? `${line.item} (${line.note})` : line.item, money(line.runningAllMonth), money(line.upFortyHoursAWeek), money(line.destroyed)]);
  const total = (key: 'runningAllMonth' | 'upFortyHoursAWeek' | 'destroyed') => money(lines.reduce((sum, line) => sum + line[key], 0));
  rows.push(['Total, platform only', total('runningAllMonth'), total('upFortyHoursAWeek'), total('destroyed')]);
  const widths = header.map((title, column) => Math.max(title.length, ...rows.map((row) => row[column]?.length ?? 0)));
  const format = (row: readonly string[]) => `  ${row.map((cell, column) => (column === 0 ? cell.padEnd(widths[column] ?? 0) : cell.padStart(widths[column] ?? 0))).join('  ')}`;
  out.push(format(header));
  for (const row of rows) out.push(format(row));
  return `${out.join('\n')}\n`;
}

/**
 * The text `archimancy destroy --profile <p> --plan-only` prints for a platform:
 * what a destroy deletes, what it keeps, and how the Postgres data comes back.
 */
export function renderApplicationAwsPlatformDestroySummary(plan: ApplicationAwsDeploymentPlan, spec: ApplicationAwsPlatformSpec, profile: string, options: { readonly applying?: boolean; readonly skipFinalBackup?: boolean } = {}): string {
  const out: string[] = [];
  out.push(headline(plan, spec, profile));
  out.push(options.applying ? 'Destroying the disposable tier through Alchemy.' : 'Destroy plan only: nothing was deleted and no cloud API was called.');
  out.push('');
  const finalBackup = applicationAwsPlatformFinalBackup(plan, spec);
  if (finalBackup.kind === 'backup') {
    out.push(options.skipFinalBackup
      ? 'Step 1, final backup: skipped (--skip-final-backup). Writes after the last archived WAL segment are lost.'
      : `Step 1, final backup: an on-demand backup of Postgres ${finalBackup.namespace}/${finalBackup.cluster} to ${finalBackup.destination}. Destroy waits for completion and verifies the WAL archive after a switch. --skip-final-backup skips it.`);
  } else if (finalBackup.kind === 'unconfigured') {
    out.push(options.skipFinalBackup
      ? 'Step 1, final backup: skipped (--skip-final-backup). Postgres has no backups, so its data is deleted.'
      : 'Step 1, final backup: not possible, because Postgres has no backups configured. A destroy refuses unless --skip-final-backup is stated, which deletes its data.');
  } else {
    out.push('Step 1, final backup: none (no Postgres on this platform).');
  }
  out.push('Step 2, delete the disposable tier; keep the retained tier.');
  out.push('');
  for (const [tier, label] of [['disposable', 'Deleted (disposable tier)'], ['retained', 'Kept (retained tier; deleting it is a separate approval)']] as const) {
    const resources = plan.resources.filter(({ lifecycle }) => lifecycle.tier === tier);
    out.push(`${label}: ${resources.length} resources`);
    for (const resource of resources) out.push(`  ${describe(resource)}`);
    out.push('');
  }
  const backup = spec.inCluster?.postgres?.backup;
  if (finalBackup.kind === 'none') {
    out.push('Postgres: none on this platform.');
  } else if (finalBackup.kind === 'unconfigured' || !backup) {
    out.push('Postgres: no backups configured, so a destroy deletes its data.');
  } else {
    out.push(`Postgres: WAL and base backups are in ${finalBackup.destination}, which is kept.`);
    out.push('  Run archimancy postgres-backups to select a verified source. Recreate with an unused generation and pin restoreFromGeneration and restoreFromBackupId.');
  }
  out.push(stateLine(plan));
  return `${out.join('\n')}\n`;
}

function headline(plan: ApplicationAwsDeploymentPlan, spec: ApplicationAwsPlatformSpec, profile: string): string {
  const credentials = spec.awsProfile ? `AWS CLI profile ${spec.awsProfile}` : 'no AWS CLI profile (an apply refuses until awsProfile is set)';
  return `Platform ${plan.application}, profile ${profile}: account ${plan.accountId}, region ${plan.region}, ${credentials}.`;
}

function stateLine(plan: ApplicationAwsDeploymentPlan): string {
  const state = applicationAwsPlatformStateLocation(plan);
  return `Alchemy state: s3://${state.bucket}/${state.prefix} (created by the first apply, outside this plan; kept on destroy).`;
}
