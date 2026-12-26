import type { ApplicationRuntimeAccessPlan } from './runtime-access.js';
import { validateApplicationRuntimeAccessPlan } from './runtime-access.js';
import {
  type ApplicationRuntimeArtifact,
  applicationRuntimeArtifactId,
  validateApplicationRuntimeArtifact,
} from './runtime-artifact.js';
import { sha256Hex } from './serialization.js';
import type { DeploymentJsonObject } from './types.js';

export interface ApplicationAwsDeploymentPlan {
  readonly apiVersion: 'archimancy.awsPlan/v1alpha1';
  readonly application: string;
  readonly environment: string;
  readonly region: string;
  readonly accountId?: string;
  readonly lifecycleAuthority: 'alchemy';
  /** Canonical pre-mutation IAM/network/credential enforcement contract. */
  readonly runtimeAccess: ApplicationRuntimeAccessPlan;
  readonly resources: readonly ApplicationAwsPlanResource[];
  readonly runtimeArtifacts: readonly ApplicationRuntimeArtifact[];
  readonly runtimeBindings: readonly ApplicationAwsRuntimeBinding[];
  readonly edges: readonly ApplicationAwsPlanEdge[];
  readonly diagnostics: readonly ApplicationAwsPlanDiagnostic[];
  /**
   * DNS names this plan must never write. IAM statements may grant Route 53
   * record or zone writes only on hosted zones the plan itself declares.
   */
  readonly protectedDnsNames?: readonly string[];
  readonly digest: `sha256:${string}`;
}

export interface ApplicationAwsRuntimeBinding {
  readonly id: string;
  readonly kind: 'postgresUrl';
  readonly environmentName: string;
  readonly resourceId: string;
  readonly database: string;
  readonly sensitivity: 'sensitive';
}

export type ApplicationAwsService =
  | 'acm'
  | 'athena'
  | 'autoscaling'
  | 'cloudfront'
  | 'cloudwatch'
  | 'dynamodb'
  | 'ec2'
  | 'ecr'
  | 'ecs'
  | 'elasticache'
  | 'elastic-load-balancing'
  | 'eventbridge-scheduler'
  | 'efs'
  | 'eks'
  | 'eventbridge'
  | 'glue'
  | 'iam'
  | 'kinesis'
  | 'kms'
  | 'rds'
  | 'route53'
  | 's3'
  | 's3tables'
  | 'service-discovery'
  | 'ses'
  | 'sns'
  | 'secrets-manager'
  | 'sqs'
  | 'ssm'
  /** An in-cluster TypeKro composition, applied through the cluster's connection output. */
  | 'typekro'
  | 'wafv2';

/**
 * Lifecycle tier of a resource in a create-and-destroy platform. A retained
 * resource holds durable state or a stable identity (buckets, keys, zones)
 * and survives an ordinary destroy; a disposable resource is recreated.
 */
export type ApplicationAwsLifecycleTier = 'retained' | 'disposable';

export interface ApplicationAwsPlanResource {
  readonly id: string;
  readonly service: ApplicationAwsService;
  readonly resourceType: string;
  readonly semanticNodeId?: string;
  readonly physicalName: string;
  readonly lifecycle: {
    readonly ownership: 'application' | 'shared' | 'external';
    readonly deletion: 'delete' | 'retain' | 'none';
    readonly adoption: 'createOnly' | 'createOrAdoptExact' | 'externalOnly';
    readonly tier?: ApplicationAwsLifecycleTier;
  };
  readonly network: 'public' | 'private' | 'control-plane' | 'none';
  readonly configuration: DeploymentJsonObject;
  readonly outputs: readonly {
    readonly name: string;
    readonly sensitivity: 'public' | 'sensitive';
    readonly persistence: 'state' | 'reference' | 'redacted' | 'ephemeral';
  }[];
  readonly provenance: { readonly graphNodeId?: string; readonly source?: string };
}

export interface ApplicationAwsPlanEdge {
  readonly from: string;
  readonly to: string;
  readonly relationship: 'requiresReady' | 'requiresOutput' | 'networkAccess' | 'assumesRole' | 'publishes';
  readonly output?: string;
}

export interface ApplicationAwsPlanDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly code:
    | 'AWS_PROVIDER_INCOMPATIBLE'
    | 'AWS_CONFIGURATION_UNRESOLVED'
    | 'AWS_RUNTIME_ACCESS_UNRESOLVED'
    | 'AWS_COST_BOUND_EXCEEDED'
    | 'AWS_SENSITIVE_DATA'
    | 'AWS_LIFECYCLE_TIER_INVALID'
    | 'AWS_PROTECTED_DNS_WRITE';
  readonly message: string;
  readonly subjectId?: string;
}

export function normalizeApplicationAwsDeploymentPlan(plan: ApplicationAwsDeploymentPlan): ApplicationAwsDeploymentPlan {
  const resources = [...plan.resources].sort((left, right) => left.id.localeCompare(right.id));
  const runtimeBindings = [...plan.runtimeBindings].sort((left, right) => left.id.localeCompare(right.id));
  const runtimeArtifacts = [...plan.runtimeArtifacts]
    .map((artifact) => ({
      ...artifact,
      ...(artifact.container ? { container: { ...artifact.container, command: [...artifact.container.command] } } : {}),
    }))
    .sort((left, right) => applicationRuntimeArtifactId(left).localeCompare(applicationRuntimeArtifactId(right)));
  const edges = [...plan.edges].sort((left, right) => stableJson(left).localeCompare(stableJson(right)));
  const diagnostics = [...plan.diagnostics].sort((left, right) => left.code.localeCompare(right.code) || (left.subjectId ?? '').localeCompare(right.subjectId ?? ''));
  const content = { ...plan, resources, runtimeArtifacts, runtimeBindings, edges, diagnostics, digest: undefined };
  return { ...plan, resources, runtimeArtifacts, runtimeBindings, edges, diagnostics, digest: sha256(stableJson(content)) };
}

export function validateApplicationAwsDeploymentPlan(plan: ApplicationAwsDeploymentPlan): readonly ApplicationAwsPlanDiagnostic[] {
  const diagnostics: ApplicationAwsPlanDiagnostic[] = [...plan.diagnostics];
  for (const error of validateApplicationRuntimeAccessPlan(plan.runtimeAccess, { requireResolved: true })) {
    diagnostics.push({ severity: 'error', code: 'AWS_RUNTIME_ACCESS_UNRESOLVED', message: `AWS runtime-access envelope ${error}.` });
  }
  if (plan.runtimeAccess.target !== 'aws' && plan.runtimeAccess.target !== 'aws-local') {
    diagnostics.push({ severity: 'error', code: 'AWS_RUNTIME_ACCESS_UNRESOLVED', message: `AWS plan carries ${plan.runtimeAccess.target} runtime-access policy.` });
  }
  const resources = new Map<string, ApplicationAwsPlanResource>();
  for (const resource of plan.resources) {
    if (!resource.id || resources.has(resource.id)) diagnostics.push({ severity: 'error', code: 'AWS_CONFIGURATION_UNRESOLVED', message: `AWS resource identity ${resource.id || '<empty>'} is empty or duplicated.`, subjectId: resource.id });
    resources.set(resource.id, resource);
    if (!resource.physicalName || resource.physicalName.length > 255) diagnostics.push({ severity: 'error', code: 'AWS_CONFIGURATION_UNRESOLVED', message: `AWS resource ${resource.id} has an invalid physical name.`, subjectId: resource.id });
    if (resource.lifecycle.ownership === 'external' && (resource.lifecycle.deletion !== 'none' || resource.lifecycle.adoption !== 'externalOnly')) diagnostics.push({ severity: 'error', code: 'AWS_CONFIGURATION_UNRESOLVED', message: `External AWS resource ${resource.id} cannot be adopted or deleted.`, subjectId: resource.id });
  }
  diagnostics.push(...validateApplicationAwsLifecycleTiers(plan, resources));
  diagnostics.push(...validateApplicationAwsRoute53Writes(plan, resources));
  diagnostics.push(...validateApplicationAwsTypeKroCompositions(plan, resources));
  for (const edge of plan.edges) {
    if (!resources.has(edge.from) || !resources.has(edge.to) || edge.from === edge.to) diagnostics.push({ severity: 'error', code: 'AWS_CONFIGURATION_UNRESOLVED', message: `AWS edge ${edge.from} ${edge.relationship} ${edge.to} is invalid.` });
    if (edge.relationship === 'requiresOutput' && !edge.output) diagnostics.push({ severity: 'error', code: 'AWS_CONFIGURATION_UNRESOLVED', message: `AWS output edge ${edge.from} -> ${edge.to} does not name an output.` });
  }
  const bindingIds = new Set<string>();
  const bindingEnvironments = new Set<string>();
  for (const binding of plan.runtimeBindings) {
    if (!binding.id || bindingIds.has(binding.id)) diagnostics.push({ severity: 'error', code: 'AWS_CONFIGURATION_UNRESOLVED', message: `AWS runtime binding ${binding.id || '<empty>'} is empty or duplicated.`, subjectId: binding.id });
    bindingIds.add(binding.id);
    if (!/^[A-Z_][A-Z0-9_]*$/u.test(binding.environmentName) || bindingEnvironments.has(binding.environmentName)) diagnostics.push({ severity: 'error', code: 'AWS_CONFIGURATION_UNRESOLVED', message: `AWS runtime binding environment ${binding.environmentName} is invalid or duplicated.`, subjectId: binding.id });
    bindingEnvironments.add(binding.environmentName);
    if (!resources.has(binding.resourceId)) diagnostics.push({ severity: 'error', code: 'AWS_CONFIGURATION_UNRESOLVED', message: `AWS runtime binding ${binding.id} references missing resource ${binding.resourceId}.`, subjectId: binding.id });
  }
  const artifactIds = new Set<string>();
  for (const artifact of plan.runtimeArtifacts) {
    const id = applicationRuntimeArtifactId(artifact);
    if (artifactIds.has(id)) diagnostics.push({ severity: 'error', code: 'AWS_CONFIGURATION_UNRESOLVED', message: `AWS runtime artifact ${id} is duplicated.`, subjectId: id });
    artifactIds.add(id);
    for (const error of validateApplicationRuntimeArtifact(artifact)) diagnostics.push({ severity: 'error', code: 'AWS_CONFIGURATION_UNRESOLVED', message: `AWS runtime artifact ${id} ${error}.`, subjectId: id });
  }
  const expected = normalizeApplicationAwsDeploymentPlan({ ...plan, diagnostics: plan.diagnostics }).digest;
  if (plan.digest !== expected) diagnostics.push({ severity: 'error', code: 'AWS_CONFIGURATION_UNRESOLVED', message: 'AWS plan digest does not match its canonical content.' });
  if (containsSensitiveValue(plan)) diagnostics.push({ severity: 'error', code: 'AWS_SENSITIVE_DATA', message: 'AWS plan contains a credential-shaped key or value.' });
  return diagnostics;
}

function validateApplicationAwsLifecycleTiers(
  plan: ApplicationAwsDeploymentPlan,
  resources: ReadonlyMap<string, ApplicationAwsPlanResource>,
): readonly ApplicationAwsPlanDiagnostic[] {
  const diagnostics: ApplicationAwsPlanDiagnostic[] = [];
  for (const resource of plan.resources) {
    const { tier, deletion } = resource.lifecycle;
    if (tier === 'retained' && deletion !== 'retain') diagnostics.push({ severity: 'error', code: 'AWS_LIFECYCLE_TIER_INVALID', message: `Retained AWS resource ${resource.id} must use deletion retain, not ${deletion}.`, subjectId: resource.id });
    if (tier === 'disposable' && deletion !== 'delete') diagnostics.push({ severity: 'error', code: 'AWS_LIFECYCLE_TIER_INVALID', message: `Disposable AWS resource ${resource.id} must use deletion delete, not ${deletion}.`, subjectId: resource.id });
  }
  for (const edge of plan.edges) {
    const dependent = resources.get(edge.to);
    const dependency = resources.get(edge.from);
    if (dependent?.lifecycle.tier === 'retained' && dependency?.lifecycle.tier === 'disposable') {
      diagnostics.push({ severity: 'error', code: 'AWS_LIFECYCLE_TIER_INVALID', message: `Retained AWS resource ${dependent.id} cannot depend on disposable resource ${dependency.id}; a recreate would change retained state.`, subjectId: dependent.id });
    }
  }
  return diagnostics;
}

/**
 * An in-cluster composition is disposable, names its composition, reaches
 * its cluster only through an EKS cluster's (or cluster reference's)
 * `connection` output, and never
 * names a protected DNS name: in-cluster DNS and certificate controllers are
 * limited to the plan's own zones.
 */
function validateApplicationAwsTypeKroCompositions(
  plan: ApplicationAwsDeploymentPlan,
  resources: ReadonlyMap<string, ApplicationAwsPlanResource>,
): readonly ApplicationAwsPlanDiagnostic[] {
  const diagnostics: ApplicationAwsPlanDiagnostic[] = [];
  const protectedNames = new Set((plan.protectedDnsNames ?? []).map(normalizeDnsName));
  for (const resource of plan.resources) {
    if (resource.service !== 'typekro') continue;
    const fail = (message: string, code: ApplicationAwsPlanDiagnostic['code'] = 'AWS_CONFIGURATION_UNRESOLVED') =>
      diagnostics.push({ severity: 'error', code, message: `TypeKro composition ${resource.id} ${message}`, subjectId: resource.id });
    if (resource.resourceType !== 'composition') fail(`has unknown resource type ${resource.resourceType}.`);
    if (resource.lifecycle.tier !== undefined && resource.lifecycle.tier !== 'disposable') fail('must be in the disposable tier.', 'AWS_LIFECYCLE_TIER_INVALID');
    if (typeof resource.configuration.composition !== 'string' || !resource.configuration.composition) fail('does not name its composition.');
    const connection = typeof resource.configuration.connection === 'string'
      ? /^output:\/\/(.+)\/connection$/u.exec(resource.configuration.connection)?.[1]
      : undefined;
    const cluster = connection ? resources.get(connection) : undefined;
    // An owned cluster, or an external one read from a platform's outputs.
    if (cluster?.service !== 'eks' || (cluster.resourceType !== 'cluster' && cluster.resourceType !== 'cluster-reference')) fail('must use an EKS cluster connection output.');
    for (const value of stringLeaves(resource.configuration)) {
      if (protectedNames.has(normalizeDnsName(value))) fail(`names protected DNS name ${normalizeDnsName(value)}.`, 'AWS_PROTECTED_DNS_WRITE');
    }
  }
  return diagnostics;
}

function stringLeaves(value: unknown): readonly string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringLeaves);
  if (value && typeof value === 'object') return Object.values(value).flatMap(stringLeaves);
  return [];
}

const route53WriteAction = /^route53:(?:\*|Change.*|Create.*|Delete.*|Associate.*|Disassociate.*|Update.*|Enable.*|Disable.*|Activate.*|Deactivate.*)$/iu;

/**
 * Route 53 writes are scoped to hosted zones declared in this plan. A
 * wildcard, a literal zone ARN, or a declared zone named as a protected DNS
 * name can never be written, so a parent zone stays outside every role.
 */
function validateApplicationAwsRoute53Writes(
  plan: ApplicationAwsDeploymentPlan,
  resources: ReadonlyMap<string, ApplicationAwsPlanResource>,
): readonly ApplicationAwsPlanDiagnostic[] {
  const diagnostics: ApplicationAwsPlanDiagnostic[] = [];
  const protectedNames = new Set((plan.protectedDnsNames ?? []).map(normalizeDnsName));
  const writableZones = new Set<string>();
  for (const resource of plan.resources) {
    const zoneName = typeof resource.configuration.zoneName === 'string' ? normalizeDnsName(resource.configuration.zoneName) : undefined;
    const isZone = resource.service === 'route53'
      && (resource.resourceType === 'hosted-zone' || resource.resourceType === 'hosted-zone-reference');
    const recordName = typeof resource.configuration.recordName === 'string' ? normalizeDnsName(resource.configuration.recordName) : undefined;
    if (isZone && zoneName && protectedNames.has(zoneName)) {
      diagnostics.push({ severity: 'error', code: 'AWS_PROTECTED_DNS_WRITE', message: `AWS plan declares protected DNS zone ${zoneName}.`, subjectId: resource.id });
    } else if (isZone) {
      writableZones.add(resource.id);
    }
    const protectedRecordName = recordName && protectedNames.has(recordName) ? recordName
      : zoneName && protectedNames.has(zoneName) ? zoneName : undefined;
    if (resource.service === 'route53' && recordName && protectedRecordName) {
      diagnostics.push({ severity: 'error', code: 'AWS_PROTECTED_DNS_WRITE', message: `AWS plan writes a record in protected DNS name ${protectedRecordName}.`, subjectId: resource.id });
    }
    // Mail: an SES identity, MX or receipt rule for a protected name would
    // take over that domain's mail (its MX, SPF, DKIM or DMARC).
    if (resource.service === 'ses') {
      for (const value of stringLeaves(resource.configuration)) {
        const domain = normalizeDnsName(value.includes('@') ? value.slice(value.lastIndexOf('@') + 1) : value);
        if (protectedNames.has(domain)) {
          diagnostics.push({ severity: 'error', code: 'AWS_PROTECTED_DNS_WRITE', message: `SES resource ${resource.id} names protected DNS name ${domain}.`, subjectId: resource.id });
        }
      }
    }
  }
  for (const resource of plan.resources) {
    if (resource.service !== 'iam') continue;
    const statements = Array.isArray(resource.configuration.statements) ? resource.configuration.statements : [];
    for (const candidate of statements) {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
      // typecast: the guard above proved a non-array object; read its fields as unknown.
      const statement = candidate as Readonly<Record<string, unknown>>;
      if (statement.effect === 'Deny') continue;
      const actions = Array.isArray(statement.actions) ? statement.actions.filter((entry): entry is string => typeof entry === 'string') : [];
      if (!actions.some((action) => action === '*' || route53WriteAction.test(action))) continue;
      const targets = Array.isArray(statement.resources) ? statement.resources.filter((entry): entry is string => typeof entry === 'string') : [];
      for (const target of targets.length > 0 ? targets : ['*']) {
        const zoneId = /^output:\/\/(.+)\/hostedZoneArn$/u.exec(target)?.[1];
        if (!zoneId || !writableZones.has(zoneId) || !resources.has(zoneId)) {
          diagnostics.push({ severity: 'error', code: 'AWS_PROTECTED_DNS_WRITE', message: `IAM role ${resource.id} grants Route 53 writes on ${target}; only hosted zones declared in this plan may be written.`, subjectId: resource.id });
        }
      }
    }
  }
  return diagnostics;
}

function normalizeDnsName(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/u, '');
}

export function serializeApplicationAwsDeploymentPlan(plan: ApplicationAwsDeploymentPlan): string {
  if (containsSensitiveValue(plan)) throw new Error('AWS_SENSITIVE_DATA: AWS plan contains a credential-shaped key or value and cannot be serialized.');
  return `${stableJson(normalizeApplicationAwsDeploymentPlan(plan))}\n`;
}

function sha256(value: string): `sha256:${string}` {
  return `sha256:${sha256Hex(value)}`;
}

function stableJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  return `{${Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(',')}}`;
}

function containsSensitiveValue(value: unknown, key = ''): boolean {
  if (/(?:password|bearer|private[-_]?key|secretValue|accessToken|apiKey)$/iu.test(key)) return true;
  if (typeof value === 'string') return /^(?:Bearer\s+|(?:sk|rk|pk)_[A-Za-z0-9_-]{12,}|AKIA[A-Z0-9]{16})/u.test(value);
  if (Array.isArray(value)) return value.some((entry) => containsSensitiveValue(entry));
  if (value && typeof value === 'object') return Object.entries(value).some(([entryKey, entry]) => containsSensitiveValue(entry, entryKey));
  return false;
}
