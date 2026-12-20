import type { ApplicationAwsPlatformOutputs } from '@archimancy/deployment-contract';
import { applicationKubernetesApiClientLabel, applicationKubernetesApiClientLabelValue } from '@archimancy/deployment-contract';

/**
 * Checks a product's rendered Kubernetes objects (its own workloads plus the product plan's tenant objects) against
 * the cluster facts a shared platform publishes, before anything is packed, published or applied. Each refusal names
 * the check, the object and the numbers. No product is named here; products supply the objects.
 */
export type ApplicationConsumerPlanCheck = 'graph' | 'placement' | 'quota' | 'kubernetes-api-reachability';

export interface ApplicationConsumerPlanFinding {
  readonly check: ApplicationConsumerPlanCheck;
  readonly code: string;
  /** `<Kind>/<name>` of the object the finding concerns, when it concerns one. */
  readonly object?: string;
  readonly message: string;
}

/** An untyped Kubernetes object as compiled or rendered JSON. */
export interface ApplicationConsumerPlanObject {
  readonly apiVersion?: string;
  readonly kind: string;
  readonly metadata?: { readonly name?: string; readonly namespace?: string; readonly labels?: Readonly<Record<string, string>> };
  readonly spec?: unknown;
}

export interface ApplicationConsumerPlanCheckInput {
  /** The product environment's namespace (the plan's tenant). */
  readonly namespace: string;
  readonly objects: readonly ApplicationConsumerPlanObject[];
  readonly facts: ApplicationAwsPlatformOutputs;
}

/** Placement, quota and Kubernetes API reachability, in that order. */
export function checkApplicationConsumerPlan(input: ApplicationConsumerPlanCheckInput): readonly ApplicationConsumerPlanFinding[] {
  const workloads = podWorkloads(input.objects, input.namespace);
  return [
    ...checkPlacement(input, workloads),
    ...checkQuota(input, workloads),
    ...checkKubernetesApiReachability(input, workloads),
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// Pod workloads

interface Container {
  readonly name?: string;
  readonly resources?: { readonly requests?: Readonly<Record<string, unknown>>; readonly limits?: Readonly<Record<string, unknown>> };
  readonly restartPolicy?: string;
}
interface PodSpec {
  readonly containers?: readonly Container[];
  readonly initContainers?: readonly Container[];
  readonly serviceAccountName?: string;
  readonly automountServiceAccountToken?: boolean;
  readonly nodeSelector?: Readonly<Record<string, string>>;
  readonly tolerations?: readonly { readonly key?: string; readonly operator?: string; readonly value?: string; readonly effect?: string }[];
}
interface PodWorkload {
  readonly object: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly pod: PodSpec;
  /** Pods that can exist at once while this workload rolls out (replicas plus surge, or a Job's parallelism). */
  readonly peakPods: number;
}

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  // typecast: a non-array object is read only through this record view, field by field.
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : undefined;
}

function objectName(object: ApplicationConsumerPlanObject): string {
  return `${object.kind}/${object.metadata?.name ?? '<unnamed>'}`;
}

function nonNegativeInteger(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

/** Kubernetes `IntOrString` surge: an integer, or a percentage of replicas rounded up. */
function surge(value: unknown, replicas: number, fallback: string): number {
  const spelled = value ?? fallback;
  if (typeof spelled === 'number') return nonNegativeInteger(spelled, 0);
  const percent = typeof spelled === 'string' ? /^(\d+)%$/u.exec(spelled) : null;
  return percent ? Math.ceil((replicas * Number(percent[1])) / 100) : 0;
}

function template(spec: Readonly<Record<string, unknown>> | undefined): { labels: Readonly<Record<string, string>>; pod: PodSpec } | undefined {
  const value = record(spec?.template);
  const pod = record(value?.spec);
  if (!pod) return undefined;
  const labels = record(record(value?.metadata)?.labels) ?? {};
  // typecast: a compiled pod template; every field read below is checked for its own type before use.
  return { labels: labels as Readonly<Record<string, string>>, pod: pod as PodSpec };
}

function podWorkloads(objects: readonly ApplicationConsumerPlanObject[], namespace: string): readonly PodWorkload[] {
  const workloads: PodWorkload[] = [];
  for (const object of objects) {
    if (object.metadata?.namespace !== undefined && object.metadata.namespace !== namespace) continue;
    const spec = record(object.spec);
    if (object.kind === 'Deployment') {
      const found = template(spec);
      if (!found) continue;
      const replicas = nonNegativeInteger(spec?.replicas, 1);
      const strategy = record(spec?.strategy);
      const extra = strategy?.type === 'Recreate' ? 0 : surge(record(strategy?.rollingUpdate)?.maxSurge, replicas, '25%');
      workloads.push({ object: objectName(object), ...found, peakPods: replicas + extra });
    } else if (object.kind === 'StatefulSet' || object.kind === 'ReplicaSet') {
      const found = template(spec);
      if (found) workloads.push({ object: objectName(object), ...found, peakPods: nonNegativeInteger(spec?.replicas, 1) });
    } else if (object.kind === 'Job') {
      const found = template(spec);
      if (found) workloads.push({ object: objectName(object), ...found, peakPods: Math.max(1, nonNegativeInteger(spec?.parallelism, 1)) });
    } else if (object.kind === 'CronJob') {
      const job = record(record(spec?.jobTemplate)?.spec);
      const found = template(job);
      if (found) workloads.push({ object: objectName(object), ...found, peakPods: Math.max(1, nonNegativeInteger(job?.parallelism, 1)) });
    } else if (object.kind === 'Pod') {
      const pod = record(object.spec);
      // typecast: a compiled Pod's spec; fields are type-checked before use.
      if (pod) workloads.push({ object: objectName(object), labels: object.metadata?.labels ?? {}, pod: pod as PodSpec, peakPods: 1 });
    }
  }
  return workloads;
}

// ---------------------------------------------------------------------------------------------------------------
// 1. Placement

function checkPlacement(input: ApplicationConsumerPlanCheckInput, workloads: readonly PodWorkload[]): ApplicationConsumerPlanFinding[] {
  const findings: ApplicationConsumerPlanFinding[] = [];
  const stable = input.facts.capacity.stableTaint;
  const serviceAccounts = new Set(input.objects
    .filter(object => object.kind === 'ServiceAccount' && (object.metadata?.namespace ?? input.namespace) === input.namespace)
    .map(object => object.metadata?.name));
  for (const object of input.objects) {
    const namespace = object.metadata?.namespace;
    if (namespace !== undefined && namespace !== input.namespace && namespaced(object.kind)) {
      findings.push({ check: 'placement', code: 'CONSUMER_PLAN_OBJECT_OUTSIDE_TENANT', object: objectName(object),
        message: `${objectName(object)} is placed in namespace ${namespace}; the product's objects belong in ${input.namespace}.` });
    }
  }
  for (const workload of workloads) {
    const account = workload.pod.serviceAccountName ?? 'default';
    if (account !== 'default' && !serviceAccounts.has(account)) {
      findings.push({ check: 'placement', code: 'CONSUMER_PLAN_SERVICE_ACCOUNT_MISSING', object: workload.object,
        message: `${workload.object} runs as ServiceAccount ${account}, which no object in ${input.namespace} declares; its pods would be refused.` });
    }
    const selected = workload.pod.nodeSelector?.[stable.key];
    const tolerates = (workload.pod.tolerations ?? []).some(toleration => toleration.key === stable.key
      && (toleration.operator === 'Exists' || toleration.value === stable.value)
      && (toleration.effect === undefined || toleration.effect === 'NoSchedule'));
    if (selected !== undefined && selected !== stable.value) {
      findings.push({ check: 'placement', code: 'CONSUMER_PLAN_NODE_CLASS_UNKNOWN', object: workload.object,
        message: `${workload.object} selects ${stable.key}=${selected}; the platform's stable capacity is ${stable.key}=${stable.value}.` });
    } else if (selected !== undefined && !tolerates) {
      findings.push({ check: 'placement', code: 'CONSUMER_PLAN_STABLE_TAINT_NOT_TOLERATED', object: workload.object,
        message: `${workload.object} selects the stable capacity but does not tolerate its ${stable.key}=${stable.value}:NoSchedule taint; it can never schedule.` });
    }
  }
  return findings;
}

const clusterScoped = new Set(['Namespace', 'ClusterRole', 'ClusterRoleBinding', 'CustomResourceDefinition', 'StorageClass',
  'PriorityClass', 'ValidatingWebhookConfiguration', 'MutatingWebhookConfiguration', 'ResourceGraphDefinition', 'ClusterIssuer']);
function namespaced(kind: string): boolean { return !clusterScoped.has(kind); }

// ---------------------------------------------------------------------------------------------------------------
// 2. Quota

type QuotaResource = 'requests.cpu' | 'requests.memory' | 'limits.cpu' | 'limits.memory';
const quotaResources: readonly QuotaResource[] = ['requests.cpu', 'requests.memory', 'limits.cpu', 'limits.memory'];

/** Kubernetes quantity to a number (cores for cpu, bytes for memory). */
export function parseApplicationKubernetesQuantity(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  if (typeof value !== 'string') return undefined;
  const match = /^(\d+(?:\.\d+)?)(m|k|M|G|T|P|E|Ki|Mi|Gi|Ti|Pi|Ei)?$/u.exec(value.trim());
  if (!match) return undefined;
  const units: Readonly<Record<string, number>> = { '': 1, m: 1e-3, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18,
    Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40, Pi: 2 ** 50, Ei: 2 ** 60 };
  const unit = units[match[2] ?? ''];
  return unit === undefined ? undefined : Number(match[1]) * unit;
}

interface ContainerDefaults {
  readonly defaultRequest: Readonly<Record<string, unknown>>;
  readonly default: Readonly<Record<string, unknown>>;
}

function limitRangeDefaults(objects: readonly ApplicationConsumerPlanObject[], namespace: string): ContainerDefaults {
  const defaults: { defaultRequest: Record<string, unknown>; default: Record<string, unknown> } = { defaultRequest: {}, default: {} };
  for (const object of objects) {
    if (object.kind !== 'LimitRange' || (object.metadata?.namespace ?? namespace) !== namespace) continue;
    const limits = record(object.spec)?.limits;
    for (const limit of Array.isArray(limits) ? limits : []) {
      const entry = record(limit);
      if (entry?.type !== 'Container') continue;
      Object.assign(defaults.defaultRequest, record(entry.defaultRequest) ?? {});
      Object.assign(defaults.default, record(entry.default) ?? {});
    }
  }
  return defaults;
}

/** One container's value for a quota resource after admission defaulting; undefined when it has none. */
function containerValue(container: Container, resource: QuotaResource, defaults: ContainerDefaults): number | undefined {
  // typecast: every QuotaResource is `<requests|limits>.<name>`.
  const [kind, name] = resource.split('.') as ['requests' | 'limits', string];
  const own = container.resources?.[kind]?.[name];
  if (own !== undefined) return parseApplicationKubernetesQuantity(own);
  const limit = container.resources?.limits?.[name];
  if (kind === 'requests') {
    // A container with a limit and no request is admitted with request = limit; otherwise the LimitRange default.
    if (limit !== undefined) return parseApplicationKubernetesQuantity(limit);
    const fallback = defaults.defaultRequest[name] ?? defaults.default[name];
    return fallback === undefined ? undefined : parseApplicationKubernetesQuantity(fallback);
  }
  const fallback = defaults.default[name];
  return fallback === undefined ? undefined : parseApplicationKubernetesQuantity(fallback);
}

/** The pod's effective value: the larger of its regular (and sidecar) containers' sum and its largest init container. */
function podValue(pod: PodSpec, resource: QuotaResource, defaults: ContainerDefaults): number | undefined {
  const sidecars = (pod.initContainers ?? []).filter(container => container.restartPolicy === 'Always');
  const runOnce = (pod.initContainers ?? []).filter(container => container.restartPolicy !== 'Always');
  let missing = false;
  const value = (container: Container) => {
    const found = containerValue(container, resource, defaults);
    if (found === undefined) missing = true;
    return found ?? 0;
  };
  const running = [...(pod.containers ?? []), ...sidecars].reduce((sum, container) => sum + value(container), 0);
  const init = runOnce.reduce((largest, container) => Math.max(largest, value(container)), 0);
  return missing ? undefined : Math.max(running, init);
}

function checkQuota(input: ApplicationConsumerPlanCheckInput, workloads: readonly PodWorkload[]): ApplicationConsumerPlanFinding[] {
  const quotas = input.objects.filter(object => object.kind === 'ResourceQuota' && (object.metadata?.namespace ?? input.namespace) === input.namespace);
  if (quotas.length === 0) return [];
  const defaults = limitRangeDefaults(input.objects, input.namespace);
  const findings: ApplicationConsumerPlanFinding[] = [];
  for (const quota of quotas) {
    const hard = record(record(quota.spec)?.hard) ?? {};
    const pods = parseApplicationKubernetesQuantity(hard.pods);
    if (pods !== undefined) {
      const total = workloads.reduce((sum, workload) => sum + workload.peakPods, 0);
      if (total > pods) {
        findings.push({ check: 'quota', code: 'CONSUMER_PLAN_QUOTA_PODS_EXCEEDED', object: objectName(quota),
          message: `${objectName(quota)} allows ${pods} pods; the rollout peak (replicas plus surge, Jobs at their parallelism) is ${total}: ${largest(workloads.map(workload => [workload.object, workload.peakPods]), 'pods')}.` });
      }
    }
    for (const spelled of quotaResources) {
      const alias = spelled.startsWith('requests.') ? spelled.slice('requests.'.length) : undefined;
      const limit = parseApplicationKubernetesQuantity(hard[spelled] ?? (alias ? hard[alias] : undefined));
      if (limit === undefined) continue;
      const contributions: [string, number][] = [];
      for (const workload of workloads) {
        const value = podValue(workload.pod, spelled, defaults);
        if (value === undefined) {
          findings.push({ check: 'quota', code: 'CONSUMER_PLAN_QUOTA_VALUE_MISSING', object: workload.object,
            message: `${workload.object} has a container with no ${spelled} and no LimitRange default; ${objectName(quota)} tracks ${spelled}, so its pods would be refused.` });
          continue;
        }
        contributions.push([workload.object, value * workload.peakPods]);
      }
      const total = contributions.reduce((sum, [, value]) => sum + value, 0);
      if (total > limit + 1e-9) {
        const unit = spelled.endsWith('cpu') ? 'cpu' : 'memory';
        findings.push({ check: 'quota', code: 'CONSUMER_PLAN_QUOTA_EXCEEDED', object: objectName(quota),
          message: `${objectName(quota)} allows ${spelled} ${format(limit, unit)}; the rollout peak needs ${format(total, unit)}: ${largest(contributions, unit)}.` });
      }
    }
  }
  return findings;
}

function format(value: number, unit: 'cpu' | 'memory' | 'pods'): string {
  if (unit === 'cpu') return `${Math.round(value * 1000)}m`;
  if (unit === 'memory') return `${Math.round(value / 2 ** 20)}Mi`;
  return String(value);
}

function largest(entries: readonly (readonly [string, number])[], unit: 'cpu' | 'memory' | 'pods'): string {
  return [...entries].sort((left, right) => right[1] - left[1]).slice(0, 5)
    .map(([name, value]) => `${name} ${format(value, unit)}`).join(', ');
}

// ---------------------------------------------------------------------------------------------------------------
// 3. Kubernetes API reachability

/** IPv4 CIDR as [network, size]; undefined for anything else. */
function ipv4Cidr(value: unknown): readonly [number, number] | undefined {
  if (typeof value !== 'string') return undefined;
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/u.exec(value);
  if (!match) return undefined;
  const octets = match.slice(1, 5).map(Number);
  const prefix = Number(match[5]);
  if (octets.some(octet => octet > 255) || prefix > 32) return undefined;
  const address = octets.reduce((sum, octet) => sum * 256 + octet, 0);
  const size = 2 ** (32 - prefix);
  return [address - (address % size), size];
}

function covers(outer: readonly [number, number], inner: readonly [number, number]): boolean {
  return inner[0] >= outer[0] && inner[0] + inner[1] <= outer[0] + outer[1];
}
function overlaps(left: readonly [number, number], right: readonly [number, number]): boolean {
  return left[0] < right[0] + right[1] && right[0] < left[0] + left[1];
}

interface LabelSelector {
  readonly matchLabels?: Readonly<Record<string, string>>;
  readonly matchExpressions?: readonly { readonly key: string; readonly operator: string; readonly values?: readonly string[] }[];
}

export function applicationLabelSelectorMatches(selector: LabelSelector | undefined, labels: Readonly<Record<string, string>>): boolean {
  if (!selector) return true;
  for (const [key, value] of Object.entries(selector.matchLabels ?? {})) if (labels[key] !== value) return false;
  for (const expression of selector.matchExpressions ?? []) {
    const present = Object.hasOwn(labels, expression.key), value = labels[expression.key];
    const values = expression.values ?? [];
    if (expression.operator === 'In' && !(present && value !== undefined && values.includes(value))) return false;
    if (expression.operator === 'NotIn' && present && value !== undefined && values.includes(value)) return false;
    if (expression.operator === 'Exists' && !present) return false;
    if (expression.operator === 'DoesNotExist' && present) return false;
  }
  return true;
}

interface EgressRule {
  readonly to?: readonly { readonly ipBlock?: { readonly cidr?: string; readonly except?: readonly string[] } }[];
  readonly ports?: readonly { readonly protocol?: string; readonly port?: unknown; readonly endPort?: unknown }[];
}

/** Whether the pod's egress to `target` on TCP `port` is allowed by the namespace's NetworkPolicies. */
function egressAllowed(policies: readonly ApplicationConsumerPlanObject[], labels: Readonly<Record<string, string>>,
  target: readonly [number, number], port: number): boolean {
  const selecting = policies.filter(policy => {
    const spec = record(policy.spec);
    // typecast: a compiled LabelSelector; its fields are read defensively by applicationLabelSelectorMatches.
    if (!applicationLabelSelectorMatches(record(spec?.podSelector) as LabelSelector | undefined, labels)) return false;
    const types = Array.isArray(spec?.policyTypes) ? spec.policyTypes : undefined;
    return types ? types.includes('Egress') : Array.isArray(spec?.egress);
  });
  if (selecting.length === 0) return true;
  return selecting.some(policy => {
    const rules = record(policy.spec)?.egress;
    // typecast: compiled NetworkPolicy egress rules; every field is checked for its own type below.
    return (Array.isArray(rules) ? rules as readonly EgressRule[] : []).some(rule => {
      const portAllowed = !rule.ports?.length || rule.ports.some(entry => (entry.protocol ?? 'TCP') === 'TCP'
        && (entry.port === undefined || (typeof entry.port === 'number'
          && entry.port <= port && port <= (typeof entry.endPort === 'number' ? entry.endPort : entry.port))));
      if (!portAllowed) return false;
      if (!rule.to?.length) return true;
      return rule.to.some(peer => {
        const block = ipv4Cidr(peer.ipBlock?.cidr);
        if (!block || !covers(block, target)) return false;
        return !(peer.ipBlock?.except ?? []).some(excepted => { const range = ipv4Cidr(excepted); return range && overlaps(range, target); });
      });
    });
  });
}

function checkKubernetesApiReachability(input: ApplicationConsumerPlanCheckInput, workloads: readonly PodWorkload[]): ApplicationConsumerPlanFinding[] {
  // A ServiceAccount bound to a role that grants something uses the API. A binding to a role declared here with no
  // rules grants nothing; a role not declared here (a cluster's own) is assumed to grant.
  const rules = new Map<string, number>();
  for (const object of input.objects) {
    if (object.kind !== 'Role' && object.kind !== 'ClusterRole') continue;
    // typecast: compiled role JSON; only the length of its rules is read.
    const declared = (object as { readonly rules?: unknown }).rules;
    rules.set(`${object.kind}/${object.metadata?.name}`, Array.isArray(declared) ? declared.length : 0);
  }
  const bound = new Set<string>();
  for (const object of input.objects) {
    if (object.kind !== 'RoleBinding' && object.kind !== 'ClusterRoleBinding') continue;
    // typecast: compiled binding JSON; the reference's fields are checked before use.
    const reference = (object as { readonly roleRef?: { readonly kind?: string; readonly name?: string } }).roleRef;
    if ((rules.get(`${reference?.kind}/${reference?.name}`) ?? 1) === 0) continue;
    // typecast: compiled binding JSON; each subject's fields are checked before use.
    const subjects = (object as { readonly subjects?: readonly { readonly kind?: string; readonly name?: string; readonly namespace?: string }[] }).subjects;
    for (const subject of Array.isArray(subjects) ? subjects : []) {
      if (subject.kind === 'ServiceAccount' && typeof subject.name === 'string' && (subject.namespace ?? object.metadata?.namespace) === input.namespace) bound.add(subject.name);
    }
  }
  const clients = workloads.filter(workload => workload.labels[applicationKubernetesApiClientLabel] === applicationKubernetesApiClientLabelValue
    || (workload.pod.automountServiceAccountToken !== false && bound.has(workload.pod.serviceAccountName ?? 'default')));
  if (clients.length === 0) return [];
  const serviceCidr = ipv4Cidr(input.facts.cluster.serviceCidr);
  const controlPlane = (input.facts.cluster.controlPlaneCidrs ?? []).map(ipv4Cidr);
  const findings: ApplicationConsumerPlanFinding[] = [];
  if (!serviceCidr || controlPlane.length === 0 || controlPlane.some(value => !value)) {
    const missing = [!serviceCidr ? 'cluster.serviceCidr' : undefined, controlPlane.length === 0 || controlPlane.some(value => !value) ? 'cluster.controlPlaneCidrs' : undefined].filter(Boolean).join(' and ');
    return [{ check: 'kubernetes-api-reachability', code: 'CONSUMER_PLAN_KUBERNETES_API_NOT_PROVABLE',
      message: `Kubernetes API egress is not provable for ${clients.map(client => client.object).join(', ')}: the platform outputs lack ${missing}.` }];
  }
  // The `kubernetes` Service address is the first host of the Service range. With the VPC CNI a pod's policy is
  // evaluated before that address is translated, so egress must allow it as well as the control-plane interfaces.
  const kubernetesService: readonly [number, number] = [serviceCidr[0] + 1, 1];
  const policies = input.objects.filter(object => object.kind === 'NetworkPolicy' && (object.metadata?.namespace ?? input.namespace) === input.namespace);
  for (const client of clients) {
    const blocked = [
      ...(egressAllowed(policies, client.labels, kubernetesService, 443) ? [] : [`the kubernetes Service in ${input.facts.cluster.serviceCidr}`]),
      ...controlPlane.flatMap((range, index) => range && egressAllowed(policies, client.labels, range, 443) ? []
        : [`control-plane range ${input.facts.cluster.controlPlaneCidrs?.[index]}`]),
    ];
    if (blocked.length) {
      findings.push({ check: 'kubernetes-api-reachability', code: 'CONSUMER_PLAN_KUBERNETES_API_EGRESS_BLOCKED', object: client.object,
        message: `${client.object} uses the Kubernetes API but its NetworkPolicies block TCP 443 to ${blocked.join(' and ')}.` });
    }
  }
  return findings;
}
