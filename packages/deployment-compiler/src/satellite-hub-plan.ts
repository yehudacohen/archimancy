import type { ApplicationGraph, ApplicationSatelliteNode } from '@archimancy/core';
import { type DeploymentJsonObject, digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { validatePublicSatellitePathPrefix } from './satellite-public-path-prefix.js';

function normalizeDnsLabel(value: string, maxLength = 63): string {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  const trimmed = normalized.slice(0, maxLength).replace(/-+$/gu, '');
  if (!trimmed) throw new Error(`Invalid Kubernetes DNS label segment derived from ${JSON.stringify(value)}.`);
  return trimmed;
}

function normalizeEnvToken(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]+/gu, '_').replace(/^_+|_+$/gu, '');
}

/** Deterministic Kubernetes Deployment/Service/ServiceAccount name for a declared satellite hub. */
export function applicationSatelliteHubWorkloadName(applicationName: string, satelliteName: string): string {
  const app = normalizeDnsLabel(applicationName, 28);
  const sat = normalizeDnsLabel(satelliteName, 28);
  return normalizeDnsLabel(`${app}-${sat}-hub`, 63);
}

/** Internal ClusterIP DNS URL for a declared satellite hub HTTP control plane. */
export function applicationSatelliteHubServiceUrl(
  applicationName: string,
  satelliteName: string,
  namespace: string,
  httpPort = 8090,
): string {
  const workload = applicationSatelliteHubWorkloadName(applicationName, satelliteName);
  return `http://${workload}.${namespace}.svc.cluster.local:${httpPort}`;
}

/** Internal ClusterIP DNS hostname for a declared satellite hub broker / PQ-TLS endpoint. */
export function applicationSatelliteHubBrokerHost(
  applicationName: string,
  satelliteName: string,
  namespace: string,
): string {
  const workload = applicationSatelliteHubWorkloadName(applicationName, satelliteName);
  return `${workload}.${namespace}.svc.cluster.local`;
}

/** Deterministic discovery environment variable name for a declared satellite hub. */
export function applicationSatelliteHubEnvVarName(
  satelliteName: string,
  suffix: 'HUB_URL' | 'BROKER_HOST' | 'BROKER_PORT',
): string {
  return `ARCHIMANCY_SATELLITE_${normalizeEnvToken(satelliteName)}_${suffix}`;
}

export type ApplicationSatelliteHubEnvEntry = {
  readonly name: string;
  readonly value: string;
};

/**
 * Generates deterministic internal service-discovery environment entries for
 * sibling workloads referencing declared `application.satellite(...)` hubs.
 */
export function applicationSatelliteHubDiscoveryEnvironment(
  graph: ApplicationGraph,
  namespace: string,
): readonly ApplicationSatelliteHubEnvEntry[] {
  const satellites = graph.nodes
    .filter((node): node is ApplicationSatelliteNode => node.kind === 'satellite')
    .sort((left, right) => left.name.localeCompare(right.name));
  if (satellites.length === 0) return [];
  const entries: ApplicationSatelliteHubEnvEntry[] = [];
  for (const satellite of satellites) {
    const url = applicationSatelliteHubServiceUrl(graph.metadata.name, satellite.name, namespace, satellite.httpPort);
    entries.push({ name: applicationSatelliteHubEnvVarName(satellite.name, 'HUB_URL'), value: url });
    if (satellite.brokerPort !== undefined) {
      entries.push(
        { name: applicationSatelliteHubEnvVarName(satellite.name, 'BROKER_HOST'), value: applicationSatelliteHubBrokerHost(graph.metadata.name, satellite.name, namespace) },
        { name: applicationSatelliteHubEnvVarName(satellite.name, 'BROKER_PORT'), value: String(satellite.brokerPort) },
      );
    }
  }
  if (satellites.length === 1) {
    const sole = satellites[0];
    if (sole) {
      entries.push({
        name: 'ARCHIMANCY_SATELLITE_HUB_URL',
        value: applicationSatelliteHubServiceUrl(graph.metadata.name, sole.name, namespace, sole.httpPort),
      });
      if (sole.brokerPort !== undefined) {
        entries.push(
          { name: 'ARCHIMANCY_SATELLITE_BROKER_HOST', value: applicationSatelliteHubBrokerHost(graph.metadata.name, sole.name, namespace) },
          { name: 'ARCHIMANCY_SATELLITE_BROKER_PORT', value: String(sole.brokerPort) },
        );
      }
    }
  }
  return entries;
}

export interface CompileApplicationSatelliteHubResourcesInput {
  readonly graph: ApplicationGraph;
  readonly namespace?: string;
  /** Container image reference for the satellite hub Deployment (or per-satellite resolver). */
  readonly image?: string | ((satellite: ApplicationSatelliteNode) => string);
  /** Optional container command override (for example `['node', 'dist/satellite-hub.mjs']`). */
  readonly command?: readonly string[] | ((satellite: ApplicationSatelliteNode) => readonly string[] | undefined);
  /** Optional subset of satellite names to compile (defaults to every satellite node in the graph). */
  readonly satelliteNames?: readonly string[];
  /** Optional default hostname applied to `HTTPRoute` when `satellite.exposure.hostname` is omitted. */
  readonly hostname?: string;
  /** Optional Gateway name override when a satellite declares `exposure` (defaults to `'public'` or `'internal'` from visibility). */
  readonly gatewayName?: string;
  /** Gateway namespace used when a satellite declares `exposure` (default `'platform-gateway'`). */
  readonly gatewayNamespace?: string;
  /** Optional Gateway listener `sectionName` (for example `'https'`) attached to `HTTPRoute` `parentRefs`. */
  readonly gatewaySectionName?: string;
  /** Optional platform apex domain refused as a public `HTTPRoute` or `brokerExposure.hostname` target. */
  readonly protectedDomain?: string;
  /**
   * Optional allowlist of hostnames authorized on the platform `public` Gateway.
   * When provided as an array (including empty), any satellite declaring
   * `exposure.visibility === 'public'` fails closed unless its effective `HTTPRoute`
   * hostname is a valid DNS hostname outside `protectedDomain` and present in this list.
   * When `null`, product bindings declared no enabled `public` Gateway so any public
   * satellite fails closed.
   */
  readonly allowedPublicHostnames?: readonly string[] | null;
  /** Additional environment entries (literal or `secretKeyRef`) merged into compiled satellite hub Deployments. */
  readonly extraEnv?: readonly DeploymentJsonObject[] | ((satellite: ApplicationSatelliteNode) => readonly DeploymentJsonObject[]);
  /** Optional working-set memory sizing in MiB (16..65536); sizes requests.memory = workingSetMiB and limits.memory = 2 * workingSetMiB when `resources` is omitted. */
  readonly workingSetMiB?: number;
  /** Optional resource requests/limits override. */
  readonly resources?: {
    readonly requests: { readonly cpu: string; readonly memory: string };
    readonly limits: { readonly cpu: string; readonly memory: string };
  };
  /** Optional ServiceAccount name override (skips creating a duplicate ServiceAccount when different from the default workload name). */
  readonly serviceAccountName?: string | ((satellite: ApplicationSatelliteNode) => string | undefined);
}

export interface CompiledApplicationSatelliteHubWorkload {
  readonly nodeId: string;
  readonly satelliteName: string;
  readonly workloadName: string;
  readonly namespace: string;
  readonly serviceUrl: string;
  readonly httpPort: number;
  readonly brokerPort?: number;
  readonly brokerHost?: string;
  readonly digest: string;
  readonly resources: readonly DeploymentJsonObject[];
}

const DEFAULT_SATELLITE_HUB_RESOURCES = {
  requests: { cpu: '100m', memory: '256Mi' },
  limits: { cpu: '500m', memory: '512Mi' },
} as const;

const DEFAULT_LAKEHOUSE_SATELLITE_HUB_RESOURCES = {
  requests: { cpu: '100m', memory: '256Mi' },
  limits: { cpu: '1000m', memory: '1Gi' },
} as const;

const dnsLabelPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const secretKeyPattern = /^[A-Za-z0-9._-]+$/u;
const envIdentifierPattern = /^[A-Za-z_][A-Za-z0-9_]*$/u;

const k8sPositiveQuantityPattern = /^(\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+|[numkKMGTP]i?)?$/u;

function normalizeSatelliteResourceQuantity(satelliteName: string, field: string, value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error(`SATELLITE_HUB_RESOURCES_INVALID: satellite "${satelliteName}" ${field} must be a positive Kubernetes resource quantity.`);
  }
  const trimmed = value.trim();
  const match = k8sPositiveQuantityPattern.exec(trimmed);
  const numeric = match ? Number.parseFloat(match[1] ?? '') : Number.NaN;
  if (!match || !Number.isFinite(numeric) || numeric <= 0) {
    throw new Error(`SATELLITE_HUB_RESOURCES_INVALID: satellite "${satelliteName}" ${field} must be a positive Kubernetes resource quantity.`);
  }
  return trimmed;
}

function resolveSatelliteHubResources(
  satellite: ApplicationSatelliteNode,
  input: Pick<CompileApplicationSatelliteHubResourcesInput, 'resources' | 'workingSetMiB'>,
): {
  readonly resources: {
    readonly requests: { readonly cpu: string; readonly memory: string };
    readonly limits: { readonly cpu: string; readonly memory: string };
  };
  readonly overridden: boolean;
} {
  const base = satellite.lakehouse !== undefined ? DEFAULT_LAKEHOUSE_SATELLITE_HUB_RESOURCES : DEFAULT_SATELLITE_HUB_RESOURCES;
  const explicit = input.resources ?? satellite.resources;
  if (explicit !== undefined) {
    return {
      resources: {
        requests: {
          cpu: normalizeSatelliteResourceQuantity(satellite.name, 'resources.requests.cpu', explicit.requests?.cpu),
          memory: normalizeSatelliteResourceQuantity(satellite.name, 'resources.requests.memory', explicit.requests?.memory),
        },
        limits: {
          cpu: normalizeSatelliteResourceQuantity(satellite.name, 'resources.limits.cpu', explicit.limits?.cpu),
          memory: normalizeSatelliteResourceQuantity(satellite.name, 'resources.limits.memory', explicit.limits?.memory),
        },
      },
      overridden: true,
    };
  }
  const workingSet = input.workingSetMiB ?? satellite.workingSetMiB;
  if (workingSet !== undefined) {
    if (typeof workingSet !== 'number' || !Number.isInteger(workingSet) || workingSet < 16 || workingSet > 65_536) {
      throw new Error(`SATELLITE_HUB_RESOURCES_INVALID: satellite "${satellite.name}" workingSetMiB must be an integer between 16 and 65536.`);
    }
    return {
      resources: {
        requests: { cpu: base.requests.cpu, memory: `${workingSet}Mi` },
        limits: { cpu: base.limits.cpu, memory: `${workingSet * 2}Mi` },
      },
      overridden: true,
    };
  }
  return {
    resources: {
      requests: { ...base.requests },
      limits: { ...base.limits },
    },
    overridden: false,
  };
}

function isValidDnsHostname(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 253) return false;
  const parts = value.split('.');
  return parts.length >= 2 && parts.every((part) => dnsLabelPattern.test(part));
}

function isValidSecretName(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 253) return false;
  return value.split('.').every((part) => dnsLabelPattern.test(part));
}

function resolveBrokerTlsSecretEnv(
  satellite: ApplicationSatelliteNode,
): readonly DeploymentJsonObject[] {
  const tls = satellite.brokerTlsSecret;
  if (!tls) return [];
  if (satellite.brokerPort === undefined) {
    throw new Error(`SATELLITE_BROKER_TLS_SECRET_INVALID: satellite "${satellite.name}" brokerTlsSecret requires brokerPort.`);
  }
  if (!isValidSecretName(tls.secretName)) {
    throw new Error(`SATELLITE_BROKER_TLS_SECRET_INVALID: satellite "${satellite.name}" brokerTlsSecret.secretName "${String(tls.secretName)}" must be a valid Kubernetes Secret name.`);
  }
  const keyKey = tls.keyKey ?? 'tls.key';
  const certKey = tls.certKey ?? 'tls.crt';
  if (!secretKeyPattern.test(keyKey) || !secretKeyPattern.test(certKey)) {
    throw new Error(`SATELLITE_BROKER_TLS_SECRET_INVALID: satellite "${satellite.name}" brokerTlsSecret keys must contain only alphanumeric, dot, underscore, or hyphen characters.`);
  }
  const keyEnv = tls.keyEnv ?? 'ARCHIMANCY_SATELLITE_BROKER_TLS_KEY';
  const certEnv = tls.certEnv ?? 'ARCHIMANCY_SATELLITE_BROKER_TLS_CERT';
  if (!envIdentifierPattern.test(keyEnv) || !envIdentifierPattern.test(certEnv) || keyEnv === certEnv) {
    throw new Error(`SATELLITE_BROKER_TLS_SECRET_INVALID: satellite "${satellite.name}" brokerTlsSecret env variable names must be distinct valid identifiers.`);
  }
  return [
    { name: keyEnv, valueFrom: { secretKeyRef: { name: tls.secretName, key: keyKey } } },
    { name: certEnv, valueFrom: { secretKeyRef: { name: tls.secretName, key: certKey } } },
  ];
}

function resolveBrokerExposure(
  satellite: ApplicationSatelliteNode,
  defaultGatewayName: string,
  defaultGatewayNamespace: string,
  protectedDomain?: string,
) {
  const broker = satellite.exposure?.brokerExposure;
  if (!broker) return undefined;
  if (satellite.brokerPort === undefined) {
    throw new Error(`SATELLITE_BROKER_EXPOSURE_INVALID: satellite "${satellite.name}" brokerExposure requires brokerPort.`);
  }
  if (broker.tlsPassthrough === false) {
    throw new Error(`SATELLITE_BROKER_EXPOSURE_INVALID: satellite "${satellite.name}" brokerExposure requires tlsPassthrough: true so TLS terminates inside the satellite hub pod.`);
  }
  const normalizedHostname = typeof broker.hostname === 'string' ? broker.hostname.trim().toLowerCase() : '';
  const normalizedProtectedDomain = protectedDomain?.trim().toLowerCase();
  if (!isValidDnsHostname(normalizedHostname) || (normalizedProtectedDomain && normalizedHostname === normalizedProtectedDomain)) {
    throw new Error(`SATELLITE_BROKER_EXPOSURE_INVALID: satellite "${satellite.name}" brokerExposure.hostname "${String(broker.hostname)}" must be a valid DNS hostname outside the platform apex.`);
  }
  const gatewayName = broker.gatewayName ?? defaultGatewayName;
  const gatewayNamespace = broker.gatewayNamespace ?? defaultGatewayNamespace;
  const gatewaySectionName = broker.gatewaySectionName;
  if (!dnsLabelPattern.test(gatewayName)) {
    throw new Error(`SATELLITE_BROKER_EXPOSURE_INVALID: satellite "${satellite.name}" brokerExposure.gatewayName "${gatewayName}" must be a lowercase DNS label.`);
  }
  if (!dnsLabelPattern.test(gatewayNamespace)) {
    throw new Error(`SATELLITE_BROKER_EXPOSURE_INVALID: satellite "${satellite.name}" brokerExposure.gatewayNamespace "${gatewayNamespace}" must be a lowercase DNS label.`);
  }
  if (gatewaySectionName !== undefined && !dnsLabelPattern.test(gatewaySectionName)) {
    throw new Error(`SATELLITE_BROKER_EXPOSURE_INVALID: satellite "${satellite.name}" brokerExposure.gatewaySectionName "${gatewaySectionName}" must be a lowercase DNS label.`);
  }
  return {
    hostname: normalizedHostname,
    gatewayName,
    gatewayNamespace,
    ...(gatewaySectionName ? { gatewaySectionName } : {}),
    brokerPort: satellite.brokerPort,
  };
}

/**
 * Compiles every `ApplicationSatelliteNode` in an application graph into a
 * managed, hardened Kubernetes Deployment + ClusterIP Service (+ optional
 * Gateway HTTPRoute and PodDisruptionBudget).
 */
export function compileApplicationSatelliteHubResources(
  input: CompileApplicationSatelliteHubResourcesInput,
): readonly CompiledApplicationSatelliteHubWorkload[] {
  const namespace = input.namespace ?? input.graph.metadata.namespace ?? 'default';
  const gatewayNamespace = input.gatewayNamespace ?? 'platform-gateway';
  const allowedNames = input.satelliteNames ? new Set(input.satelliteNames) : undefined;
  const satellites = input.graph.nodes
    .filter((node): node is ApplicationSatelliteNode => node.kind === 'satellite' && (!allowedNames || allowedNames.has(node.name)))
    .sort((left, right) => left.name.localeCompare(right.name));
  if (satellites.length === 0) return [];

  return satellites.map((satellite) => {
    const workloadName = applicationSatelliteHubWorkloadName(input.graph.metadata.name, satellite.name);
    const replicas = satellite.replicas ?? 1;
    const healthPath = satellite.healthPath ?? '/healthz';
    const serviceUrl = applicationSatelliteHubServiceUrl(input.graph.metadata.name, satellite.name, namespace, satellite.httpPort);
    const brokerHost = satellite.brokerPort !== undefined
      ? applicationSatelliteHubBrokerHost(input.graph.metadata.name, satellite.name, namespace)
      : undefined;
    const image = typeof input.image === 'function'
      ? input.image(satellite)
      : (input.image ?? `archimancy/${workloadName}:generated`);
    const command = typeof input.command === 'function' ? input.command(satellite) : input.command;
    const { resources: containerResources, overridden: hasCustomResources } = resolveSatelliteHubResources(satellite, input);
    const overrideServiceAccount = typeof input.serviceAccountName === 'function'
      ? input.serviceAccountName(satellite)
      : input.serviceAccountName;
    const externalServiceAccount = overrideServiceAccount?.trim() || satellite.lakehouse?.serviceAccount?.trim();
    const serviceAccountName = externalServiceAccount || workloadName;
    const usesTmpScratchVolume = satellite.lakehouse !== undefined;

    const labels = {
      'app.kubernetes.io/name': workloadName,
      'app.kubernetes.io/component': 'satellite-hub',
      'app.kubernetes.io/part-of': input.graph.metadata.name,
      'archimancy.com/application': input.graph.metadata.name,
      'archimancy.com/satellite': satellite.name,
      'archimancy.com/workload': workloadName,
    };
    const metadata = { name: workloadName, namespace, labels };

    const envByName = new Map<string, DeploymentJsonObject>();
    const addEnv = (entry: DeploymentJsonObject) => {
      const name = typeof entry.name === 'string' ? entry.name : undefined;
      if (name) envByName.set(name, entry);
    };
    addEnv({ name: 'PORT', value: String(satellite.httpPort) });
    addEnv({ name: 'ARCHIMANCY_SATELLITE_NAME', value: satellite.name });
    addEnv({ name: 'ARCHIMANCY_SATELLITE_HTTP_PORT', value: String(satellite.httpPort) });
    if (satellite.brokerPort !== undefined && brokerHost !== undefined) {
      addEnv({ name: 'ARCHIMANCY_SATELLITE_BROKER_PORT', value: String(satellite.brokerPort) });
      addEnv({ name: 'ARCHIMANCY_SATELLITE_BROKER_SERVERNAME', value: brokerHost });
    }
    for (const [key, value] of Object.entries(satellite.env ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
      addEnv({ name: key, value });
    }
    for (const [key, binding] of Object.entries(satellite.secretEnv ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
      addEnv({
        name: key,
        valueFrom: {
          secretKeyRef: {
            name: binding.secretName,
            key: binding.key,
            ...(binding.optional !== undefined ? { optional: binding.optional } : {}),
          },
        },
      });
    }
    const brokerTlsEnv = resolveBrokerTlsSecretEnv(satellite);
    const tlsEnvNames = new Set<string>();
    for (const tlsEnv of brokerTlsEnv) {
      const tlsEnvName = typeof tlsEnv.name === 'string' ? tlsEnv.name : undefined;
      if (tlsEnvName && envByName.has(tlsEnvName)) {
        throw new Error(
          `SATELLITE_BROKER_TLS_SECRET_INVALID: satellite "${satellite.name}" brokerTlsSecret env variable "${tlsEnvName}" collides with an existing environment variable.`,
        );
      }
      if (tlsEnvName) tlsEnvNames.add(tlsEnvName);
      addEnv(tlsEnv);
    }
    const resolvedExtraEnv = typeof input.extraEnv === 'function' ? input.extraEnv(satellite) : (input.extraEnv ?? []);
    for (const extra of resolvedExtraEnv) {
      const extraName = typeof extra.name === 'string' ? extra.name : undefined;
      if (extraName && tlsEnvNames.has(extraName)) {
        throw new Error(
          `SATELLITE_BROKER_TLS_SECRET_INVALID: satellite "${satellite.name}" brokerTlsSecret env variable "${extraName}" collides with extraEnv.`,
        );
      }
      addEnv(extra);
    }
    const env = [...envByName.values()];

    const servicePorts: DeploymentJsonObject[] = [
      { name: 'http', protocol: 'TCP', port: satellite.httpPort, targetPort: 'http' },
      ...(satellite.brokerPort !== undefined
        ? [{ name: 'broker', protocol: 'TCP', port: satellite.brokerPort, targetPort: 'broker' }]
        : []),
    ];
    const containerPorts: DeploymentJsonObject[] = [
      { name: 'http', protocol: 'TCP', containerPort: satellite.httpPort },
      ...(satellite.brokerPort !== undefined
        ? [{ name: 'broker', protocol: 'TCP', containerPort: satellite.brokerPort }]
        : []),
    ];

    const digest = digestApplicationDeploymentValue({
      application: input.graph.metadata.name,
      namespace,
      satellite,
      serviceAccountName,
      image,
      ...(command ? { command } : {}),
      ...(hasCustomResources ? { resources: containerResources } : {}),
      env,
    });

    const resources: DeploymentJsonObject[] = [
      ...(serviceAccountName === workloadName
        ? [{ apiVersion: 'v1', kind: 'ServiceAccount', metadata }]
        : []),
      {
        apiVersion: 'v1',
        kind: 'Service',
        metadata,
        spec: {
          type: 'ClusterIP',
          selector: labels,
          trafficDistribution: 'PreferClose',
          ports: servicePorts,
        },
      },
      {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: {
          ...metadata,
          annotations: { 'archimancy.com/source-digest': digest },
        },
        spec: {
          replicas,
          strategy: {
            type: 'RollingUpdate',
            rollingUpdate: { maxUnavailable: 0, maxSurge: 1 },
          },
          selector: { matchLabels: labels },
          template: {
            metadata: {
              labels,
              annotations: { 'archimancy.com/source-digest': digest },
            },
            spec: {
              serviceAccountName,
              automountServiceAccountToken: false,
              terminationGracePeriodSeconds: 30,
              topologySpreadConstraints: [{
                maxSkew: 1,
                topologyKey: 'kubernetes.io/hostname',
                whenUnsatisfiable: 'ScheduleAnyway',
                labelSelector: { matchLabels: labels },
              }],
              affinity: {
                podAntiAffinity: {
                  preferredDuringSchedulingIgnoredDuringExecution: [{
                    weight: 100,
                    podAffinityTerm: {
                      labelSelector: { matchLabels: labels },
                      topologyKey: 'kubernetes.io/hostname',
                    },
                  }],
                },
              },
              securityContext: { seccompProfile: { type: 'RuntimeDefault' } },
              ...(usesTmpScratchVolume ? { volumes: [{ name: 'tmp', emptyDir: {} }] } : {}),
              containers: [{
                name: 'satellite-hub',
                image,
                imagePullPolicy: 'IfNotPresent',
                ...(command && command.length > 0 ? { command: [...command] } : {}),
                ports: containerPorts,
                env,
                ...(usesTmpScratchVolume ? { volumeMounts: [{ name: 'tmp', mountPath: '/tmp' }] } : {}),
                readinessProbe: {
                  httpGet: { path: healthPath, port: 'http' },
                  initialDelaySeconds: 2,
                  periodSeconds: 5,
                  timeoutSeconds: 2,
                  failureThreshold: 6,
                },
                livenessProbe: {
                  httpGet: { path: healthPath, port: 'http' },
                  initialDelaySeconds: 10,
                  periodSeconds: 10,
                  timeoutSeconds: 2,
                  failureThreshold: 3,
                },
                resources: containerResources,
                securityContext: {
                  allowPrivilegeEscalation: false,
                  readOnlyRootFilesystem: true,
                  runAsNonRoot: true,
                  capabilities: { drop: ['ALL'] },
                },
              }],
            },
          },
        },
      },
    ];

    if (replicas > 1) {
      resources.push({
        apiVersion: 'policy/v1',
        kind: 'PodDisruptionBudget',
        metadata,
        spec: {
          maxUnavailable: 1,
          selector: { matchLabels: labels },
        },
      });
    }

    if (satellite.exposure) {
      const gatewayName = input.gatewayName ?? (satellite.exposure.visibility === 'public' ? 'public' : 'internal');
      const isPublic = satellite.exposure.visibility === 'public';
      const pathPrefix = isPublic
        ? (() => {
            const checked = validatePublicSatellitePathPrefix(satellite.exposure.pathPrefix, `satellite "${satellite.name}"`);
            if (!checked.ok) {
              throw new Error(`SATELLITE_HUB_EXPOSURE_INVALID: ${checked.message}`);
            }
            return checked.value;
          })()
        : (satellite.exposure.pathPrefix ?? '/');
      const rawHostname = satellite.exposure.hostname ?? input.hostname;
      let hostname = rawHostname;
      if (isPublic && input.allowedPublicHostnames !== undefined) {
        if (input.allowedPublicHostnames === null) {
          throw new Error(
            `SATELLITE_HUB_EXPOSURE_INVALID: satellite "${satellite.name}" declares exposure.visibility "public", but the platform productBindings do not expose a "public" Gateway with allowedPublicHostnames.`,
          );
        }
        const normalizedHostname = typeof rawHostname === 'string' ? rawHostname.trim().toLowerCase() : '';
        const normalizedProtectedDomain = input.protectedDomain?.trim().toLowerCase();
        if (
          !isValidDnsHostname(normalizedHostname)
          || (normalizedProtectedDomain && normalizedHostname === normalizedProtectedDomain)
        ) {
          throw new Error(
            `SATELLITE_HUB_EXPOSURE_INVALID: satellite "${satellite.name}" public exposure hostname "${String(rawHostname ?? '')}" must be a valid DNS hostname outside the platform apex.`,
          );
        }
        const allowed = new Set(input.allowedPublicHostnames.map((host) => host.trim().toLowerCase()));
        if (!allowed.has(normalizedHostname)) {
          throw new Error(
            `SATELLITE_HUB_EXPOSURE_INVALID: satellite "${satellite.name}" host "${normalizedHostname}" is not authorized on the platform "public" Gateway. Add it to envoyGateway.publicGateway.allowedPublicHostnames on the platform.`,
          );
        }
        hostname = normalizedHostname;
      }
      resources.push({
        apiVersion: 'gateway.networking.k8s.io/v1',
        kind: 'HTTPRoute',
        metadata,
        spec: {
          parentRefs: [{
            group: 'gateway.networking.k8s.io',
            kind: 'Gateway',
            name: gatewayName,
            namespace: gatewayNamespace,
            ...(input.gatewaySectionName ? { sectionName: input.gatewaySectionName } : {}),
          }],
          ...(hostname ? { hostnames: [hostname] } : {}),
          rules: [{
            matches: [{
              path: { type: 'PathPrefix', value: pathPrefix },
            }],
            backendRefs: [{
              kind: 'Service',
              name: workloadName,
              port: satellite.httpPort,
            }],
          }],
        },
      });
      const brokerExposure = resolveBrokerExposure(satellite, gatewayName, gatewayNamespace, input.protectedDomain);
      if (brokerExposure) {
        resources.push({
          apiVersion: 'gateway.networking.k8s.io/v1alpha2',
          kind: 'TLSRoute',
          metadata: { ...metadata, name: `${workloadName}-broker` },
          spec: {
            parentRefs: [{
              group: 'gateway.networking.k8s.io',
              kind: 'Gateway',
              name: brokerExposure.gatewayName,
              namespace: brokerExposure.gatewayNamespace,
              ...(brokerExposure.gatewaySectionName ? { sectionName: brokerExposure.gatewaySectionName } : {}),
            }],
            hostnames: [brokerExposure.hostname],
            rules: [{
              backendRefs: [{
                kind: 'Service',
                name: workloadName,
                port: brokerExposure.brokerPort,
              }],
            }],
          },
        });
        resources.push({
          apiVersion: 'networking.k8s.io/v1',
          kind: 'NetworkPolicy',
          metadata: { ...metadata, name: `${workloadName}-broker-ingress` },
          spec: {
            podSelector: { matchLabels: labels },
            policyTypes: ['Ingress'],
            ingress: [{
              from: [{
                namespaceSelector: {
                  matchLabels: { 'kubernetes.io/metadata.name': brokerExposure.gatewayNamespace },
                },
              }],
              ports: [{ protocol: 'TCP', port: brokerExposure.brokerPort }],
            }],
          },
        });
      }
    }

    return {
      nodeId: satellite.id,
      satelliteName: satellite.name,
      workloadName,
      namespace,
      serviceUrl,
      httpPort: satellite.httpPort,
      ...(satellite.brokerPort !== undefined ? { brokerPort: satellite.brokerPort } : {}),
      ...(brokerHost !== undefined ? { brokerHost } : {}),
      digest,
      resources,
    };
  });
}
