// typecast-file-boundary: Static post-emit manifest inspection narrows arbitrary Kubernetes resource objects through explicit structural guards.
import { parseApplicationKubernetesQuantity } from './consumer-plan-checks.js';
import type { ApplicationGeneratedSecretRequirement } from './types.js';

export type KubernetesManifestLinkerFindingCode =
  | 'MANIFEST_LINK_ENDPOINT_SERVICE_MISSING'
  | 'MANIFEST_LINK_ENDPOINT_PORT_MISMATCH'
  | 'MANIFEST_LINK_VOLUME_MISSING'
  | 'MANIFEST_LINK_HATCHET_TOKEN_UNWIRED'
  | 'MANIFEST_LINK_TOKEN_FILE_UNMOUNTED'
  | 'MANIFEST_LINK_SECRET_KEY_MISSING'
  | 'MANIFEST_LINK_SECRET_MISSING'
  | 'MANIFEST_LINK_CURSOR_SECRET_MISMATCH'
  | 'MANIFEST_LINK_UNSAFE_RUNTIME_URL'
  | 'MANIFEST_LINK_CONSOLIDATED_MEMORY_UNDERSIZED';

export interface KubernetesManifestLinkerFinding {
  readonly code: KubernetesManifestLinkerFindingCode;
  readonly workloadIdentity: string;
  readonly message: string;
}

export interface KubernetesManifestLinkerKnownService {
  readonly namespace: string;
  readonly name: string;
  readonly ports: readonly number[];
}

export interface KubernetesManifestLinkerOptions {
  /** Known externally provisioned Services (e.g. shared platform providers). */
  readonly knownServices?: readonly KubernetesManifestLinkerKnownService[];
  /** Generated Secret requirements compiled alongside the manifest set. */
  readonly generatedSecrets?: readonly ApplicationGeneratedSecretRequirement[];
  /** Additional externally provisioned Secret identities (`<namespace>/<name>`). */
  readonly knownSecrets?: readonly string[];
  /** When true, require every non-optional secretKeyRef to exist in emitted/generated/known Secrets. */
  readonly requireKnownSecrets?: boolean;
}

const WORKLOAD_KINDS = new Set(['Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob']);
const SCOPED_ENV_PREFIX = /^ARCHIMANCY_SCOPE_[A-Za-z0-9_-]+__/u;

function envScopePrefix(envName: string): string {
  return envName.match(SCOPED_ENV_PREFIX)?.[0] ?? '';
}

function unscopedEnvName(envName: string): string {
  return envName.replace(SCOPED_ENV_PREFIX, '');
}

/**
 * Pure static post-emit cross-workload manifest linker check.
 *
 * Verifies four cross-workload invariants across an emitted Kubernetes manifest set
 * without mutating resources or changing runtime behavior:
 * 1. Every `ARCHIMANCY_RUNTIME_ENDPOINT_*` URL resolves to an emitted (or known) `v1/Service` and matching port.
 * 2. Mounted Secret volumes, Hatchet scheduler/workflow token mounts, and generated Secret key references are wired consistently.
 * 3. All non-tool-receiver workloads in the same `(namespace, application)` sharing `ARCHIMANCY_CURSOR_SECRET` reference the exact same Secret name and key.
 * 4. No internal runtime URL or HTTP route path contains Envoy-unsafe `%2F%2F`, `://`, or `//` in its URL path segment.
 */
export function validateKubernetesManifestLinks(
  resources: readonly unknown[],
  options: KubernetesManifestLinkerOptions = {},
): readonly KubernetesManifestLinkerFinding[] {
  const manifests = resources
    .map(unwrapManifest)
    .filter((value): value is Readonly<Record<string, unknown>> => Boolean(value));
  const findings: KubernetesManifestLinkerFinding[] = [];

  const servicePorts = collectServicePorts(manifests, options.knownServices ?? []);
  const { secretKeys, knownSecretNames } = collectSecretCatalog(
    manifests,
    options.generatedSecrets ?? [],
    options.knownSecrets ?? [],
  );

  const cursorBindingsByGroup = new Map<
    string,
    { readonly workloadIdentity: string; readonly secretName: string; readonly secretKey: string }[]
  >();

  for (const manifest of manifests) {
    const kind = stringValue(manifest.kind);
    if (!kind) continue;

    if (kind === 'HTTPRoute' || kind === 'Ingress') {
      findings.push(...routePathSafetyFindings(manifest, kind));
      continue;
    }

    if (!WORKLOAD_KINDS.has(kind)) continue;
    const workloadName = metadataName(manifest);
    const namespace = metadataNamespace(manifest);
    if (!workloadName || !namespace || containsExpression(workloadName) || containsExpression(namespace)) {
      continue;
    }
    const apiVersion = stringValue(manifest.apiVersion) ?? 'apps/v1';
    const workloadIdentity = `${apiVersion}:${kind}:${namespace}:${workloadName}`;
    const podSpec = workloadPodSpec(manifest, kind);
    if (!podSpec) continue;

    const volumes = collectPodVolumes(podSpec);
    const containers = [
      ...recordArray(podSpec.initContainers),
      ...recordArray(podSpec.containers),
    ];

    for (const container of containers) {
      const containerName = stringValue(container.name) ?? 'container';
      const envEntries = recordArray(container.env);
      const mounts = recordArray(container.volumeMounts);

      // 2a. Every volumeMount must reference a declared pod volume.
      const mountedPaths: { readonly mountPath: string; readonly volumeName: string }[] = [];
      for (const mount of mounts) {
        const volumeName = stringValue(mount.name);
        const mountPath = stringValue(mount.mountPath);
        if (volumeName && !volumes.has(volumeName)) {
          findings.push({
            code: 'MANIFEST_LINK_VOLUME_MISSING',
            workloadIdentity,
            message: `Container ${containerName} in ${workloadIdentity} mounts undeclared volume ${volumeName}.`,
          });
        }
        if (volumeName && mountPath) {
          mountedPaths.push({ mountPath, volumeName });
        }
      }

      // 1. Runtime endpoint service & port verification + 4. Envoy-safe URL path check.
      for (const entry of envEntries) {
        const envName = stringValue(entry.name);
        if (!envName) continue;
        const baseEnvName = unscopedEnvName(envName);
        const literalValue = stringValue(entry.value);
        if (literalValue !== undefined && !containsExpression(literalValue)) {
          if (baseEnvName.startsWith('ARCHIMANCY_RUNTIME_ENDPOINT_')) {
            const endpointFinding = verifyRuntimeEndpointUrl(
              workloadIdentity,
              containerName,
              namespace,
              envName,
              literalValue,
              servicePorts,
            );
            if (endpointFinding) findings.push(endpointFinding);
          }
          if (looksLikeHttpOrInternalPath(literalValue)) {
            const unsafeSegment = detectUnsafeUrlPathSegment(literalValue);
            if (unsafeSegment) {
              findings.push({
                code: 'MANIFEST_LINK_UNSAFE_RUNTIME_URL',
                workloadIdentity,
                message: `Container ${containerName} in ${workloadIdentity} sets ${envName} to Envoy-unsafe URL path (${unsafeSegment}): ${literalValue}.`,
              });
            }
          }
        }

        // 2c. SecretKeyRef key/presence verification.
        const valueFrom = recordValue(entry.valueFrom);
        const secretKeyRef = recordValue(valueFrom?.secretKeyRef);
        if (secretKeyRef) {
          const secretName = stringValue(secretKeyRef.name);
          const secretKey = stringValue(secretKeyRef.key);
          const optional = secretKeyRef.optional === true;
          if (secretName && secretKey && !containsExpression(secretName) && !containsExpression(secretKey)) {
            const secretId = `${namespace}/${secretName}`;
            const knownKeys = secretKeys.get(secretId);
            if (knownKeys && !knownKeys.has(secretKey)) {
              findings.push({
                code: 'MANIFEST_LINK_SECRET_KEY_MISSING',
                workloadIdentity,
                message: `Container ${containerName} in ${workloadIdentity} env ${envName} references key ${secretKey} absent from Secret ${secretId}.`,
              });
            } else if (!optional && options.requireKnownSecrets && !knownSecretNames.has(secretId)) {
              findings.push({
                code: 'MANIFEST_LINK_SECRET_MISSING',
                workloadIdentity,
                message: `Container ${containerName} in ${workloadIdentity} env ${envName} references missing Secret ${secretId}.`,
              });
            }

            // 3. Collect ARCHIMANCY_CURSOR_SECRET bindings for cross-workload consistency check.
            // Isolated per-agent tool-cursor Secrets are intentionally distinct from the shared
            // application web-cursor Secret, whether mounted in a standalone *-tool-receiver
            // Deployment or a consolidated gateway/reactive Deployment.
            if (
              baseEnvName === 'ARCHIMANCY_CURSOR_SECRET'
              && !workloadName.endsWith('-tool-receiver')
              && !secretName.endsWith('-tool-cursor')
            ) {
              const graphLabel = metadataLabel(manifest, 'archimancy.com/graph') ?? '';
              const groupKey = `${namespace}\0${graphLabel}`;
              const list = cursorBindingsByGroup.get(groupKey) ?? [];
              list.push({ workloadIdentity, secretName, secretKey });
              cursorBindingsByGroup.set(groupKey, list);
            }
          }
        }
      }

      // 2b. Hatchet token mount / env wiring parity (supports both unprefixed and multi-scope ARCHIMANCY_SCOPE_<ID>__ env vars).
      const hasHatchetTokenMount = mountedPaths.some(({ mountPath }) =>
        mountPath.startsWith('/var/run/secrets/archimancy/schedulers/')
        || mountPath === '/var/run/secrets/archimancy/workflow-token');
      const hatchetSchedulerScopes = new Set<string>();
      const hatchetTokenScopes = new Set<string>();
      for (const entry of envEntries) {
        const envName = stringValue(entry.name);
        if (!envName) continue;
        const scopePrefix = envScopePrefix(envName);
        const baseEnvName = unscopedEnvName(envName);
        if (baseEnvName.startsWith('ARCHIMANCY_HATCHET_SCHEDULER_HOST_')) {
          hatchetSchedulerScopes.add(scopePrefix);
        }
        if (
          baseEnvName === 'HATCHET_CLIENT_TOKEN'
          || baseEnvName === 'ARCHIMANCY_WORKFLOW_TOKEN_FILE'
          || baseEnvName.startsWith('ARCHIMANCY_HATCHET_SCHEDULER_TOKEN_')
        ) {
          hatchetTokenScopes.add(scopePrefix);
        }
      }
      const hasUnscopedHatchetToken = hatchetTokenScopes.has('');
      const hasAnyHatchetToken = hatchetTokenScopes.size > 0;
      const unwiredSchedulerScopes = [...hatchetSchedulerScopes].filter(
        (scopePrefix) => !hatchetTokenScopes.has(scopePrefix) && !hasUnscopedHatchetToken,
      );
      if ((hasHatchetTokenMount && !hasAnyHatchetToken) || unwiredSchedulerScopes.length > 0) {
        findings.push({
          code: 'MANIFEST_LINK_HATCHET_TOKEN_UNWIRED',
          workloadIdentity,
          message: `Container ${containerName} in ${workloadIdentity} mounts or configures Hatchet scheduler/workflow credentials without setting ARCHIMANCY_WORKFLOW_TOKEN_FILE or HATCHET_CLIENT_TOKEN.`,
        });
      }

      for (const entry of envEntries) {
        const envName = stringValue(entry.name);
        if (!envName || unscopedEnvName(envName) !== 'ARCHIMANCY_WORKFLOW_TOKEN_FILE') continue;
        const tokenFilePath = stringValue(entry.value);
        if (!tokenFilePath || containsExpression(tokenFilePath)) continue;
        const covered = mountedPaths.some(({ mountPath, volumeName }) => {
          const volume = volumes.get(volumeName);
          if (!volume) return false;
          const prefix = mountPath.endsWith('/') ? mountPath : `${mountPath}/`;
          return tokenFilePath.startsWith(prefix) || tokenFilePath === mountPath;
        });
        if (!covered) {
          findings.push({
            code: 'MANIFEST_LINK_TOKEN_FILE_UNMOUNTED',
            workloadIdentity,
            message: `Container ${containerName} in ${workloadIdentity} sets ${envName}=${tokenFilePath}, which is not backed by any mounted pod volume.`,
          });
        }
      }

      // 5. Consolidated multi-isolate container memory-fit check (256 MiB base + 224 MiB per scoped isolate).
      const distinctScopes = new Set<string>();
      for (const entry of envEntries) {
        const envName = stringValue(entry.name);
        if (!envName) continue;
        const prefix = envScopePrefix(envName);
        if (prefix) distinctScopes.add(prefix);
      }
      if (distinctScopes.size >= 2) {
        const minimumLimitMiB = 256 + distinctScopes.size * 224;
        const minimumLimitBytes = minimumLimitMiB * 1024 * 1024;
        const resources = recordValue(container.resources);
        const limits = recordValue(resources?.limits);
        const configuredMemoryLimit = stringValue(limits?.memory);
        if (configuredMemoryLimit && !containsExpression(configuredMemoryLimit)) {
          const configuredBytes = parseApplicationKubernetesQuantity(configuredMemoryLimit);
          if (configuredBytes !== undefined && configuredBytes < minimumLimitBytes) {
            findings.push({
              code: 'MANIFEST_LINK_CONSOLIDATED_MEMORY_UNDERSIZED',
              workloadIdentity,
              message: `Container ${containerName} in consolidated workload ${workloadIdentity} hosts ${distinctScopes.size} isolate scopes with memory limit ${configuredMemoryLimit}, below the ${minimumLimitMiB}Mi startup floor.`,
            });
          }
        } else if (!configuredMemoryLimit && minimumLimitMiB > 512) {
          findings.push({
            code: 'MANIFEST_LINK_CONSOLIDATED_MEMORY_UNDERSIZED',
            workloadIdentity,
            message: `Container ${containerName} in consolidated workload ${workloadIdentity} hosts ${distinctScopes.size} isolate scopes without an explicit memory limit (namespace default 512Mi is below the ${minimumLimitMiB}Mi startup floor).`,
          });
        }
      }
    }

    // 2d. Verify secret volume item keys against known emitted/generated Secrets.
    for (const [volumeName, volume] of volumes) {
      if (!volume.secretName || containsExpression(volume.secretName)) continue;
      const secretId = `${namespace}/${volume.secretName}`;
      const knownKeys = secretKeys.get(secretId);
      if (knownKeys) {
        for (const key of volume.itemKeys) {
          if (!containsExpression(key) && !knownKeys.has(key)) {
            findings.push({
              code: 'MANIFEST_LINK_SECRET_KEY_MISSING',
              workloadIdentity,
              message: `Volume ${volumeName} in ${workloadIdentity} projects key ${key} absent from Secret ${secretId}.`,
            });
          }
        }
      } else if (!volume.optional && options.requireKnownSecrets && !knownSecretNames.has(secretId)) {
        findings.push({
          code: 'MANIFEST_LINK_SECRET_MISSING',
          workloadIdentity,
          message: `Volume ${volumeName} in ${workloadIdentity} references missing Secret ${secretId}.`,
        });
      }
    }
  }

  // 3. Cross-workload ARCHIMANCY_CURSOR_SECRET parity within each (namespace, application).
  for (const [groupKey, bindings] of cursorBindingsByGroup) {
    const distinct = new Map<string, readonly string[]>();
    for (const binding of bindings) {
      const secretRef = `${binding.secretName}:${binding.secretKey}`;
      const existing = distinct.get(secretRef) ?? [];
      distinct.set(secretRef, [...existing, binding.workloadIdentity]);
    }
    if (distinct.size > 1) {
      const [namespace, graphLabel] = groupKey.split('\0');
      const summary = [...distinct.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([secretRef, workloads]) => `${secretRef} (${[...new Set(workloads)].sort().join(', ')})`)
        .join('; ');
      const scope = graphLabel ? `${namespace}/${graphLabel}` : namespace;
      findings.push({
        code: 'MANIFEST_LINK_CURSOR_SECRET_MISMATCH',
        workloadIdentity: `application:${scope}`,
        message: `Workloads in ${scope} mount conflicting ARCHIMANCY_CURSOR_SECRET Secrets: ${summary}.`,
      });
    }
  }

  return findings;
}

function verifyRuntimeEndpointUrl(
  workloadIdentity: string,
  containerName: string,
  workloadNamespace: string,
  envName: string,
  rawUrl: string,
  servicePorts: ReadonlyMap<string, ReadonlySet<number>>,
): KubernetesManifestLinkerFinding | undefined {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
  const host = parsed.hostname;
  if (!host || host === 'localhost' || host === '127.0.0.1' || host === '::1') return undefined;

  let serviceName: string | undefined;
  let serviceNamespace: string | undefined;
  const svcMatch = /^([a-z0-9-]+)\.([a-z0-9-]+)\.svc(?:\.cluster\.local)?$/u.exec(host);
  if (svcMatch?.[1] && svcMatch[2]) {
    serviceName = svcMatch[1];
    serviceNamespace = svcMatch[2];
  } else if (/^[a-z0-9-]+$/u.test(host)) {
    serviceName = host;
    serviceNamespace = workloadNamespace;
  } else {
    // External DNS host; not a cluster Service reference.
    return undefined;
  }

  const targetKey = `${serviceNamespace}/${serviceName}`;
  const ports = servicePorts.get(targetKey);
  if (!ports) {
    return {
      code: 'MANIFEST_LINK_ENDPOINT_SERVICE_MISSING',
      workloadIdentity,
      message: `Container ${containerName} in ${workloadIdentity} sets ${envName}=${rawUrl}, but Service ${targetKey} is not emitted.`,
    };
  }
  const port = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);
  if (!ports.has(port)) {
    return {
      code: 'MANIFEST_LINK_ENDPOINT_PORT_MISMATCH',
      workloadIdentity,
      message: `Container ${containerName} in ${workloadIdentity} sets ${envName}=${rawUrl} targeting port ${port}, but Service ${targetKey} only exposes ports [${[...ports].sort((a, b) => a - b).join(', ')}].`,
    };
  }
  return undefined;
}

function routePathSafetyFindings(
  manifest: Readonly<Record<string, unknown>>,
  kind: string,
): readonly KubernetesManifestLinkerFinding[] {
  const name = metadataName(manifest) ?? 'unknown';
  const namespace = metadataNamespace(manifest) ?? 'default';
  const apiVersion = stringValue(manifest.apiVersion) ?? 'v1';
  const identity = `${apiVersion}:${kind}:${namespace}:${name}`;
  const findings: KubernetesManifestLinkerFinding[] = [];
  const spec = recordValue(manifest.spec);
  if (!spec) return findings;

  for (const rule of recordArray(spec.rules)) {
    for (const match of recordArray(rule.matches)) {
      const path = recordValue(match.path);
      const value = stringValue(path?.value);
      if (!value || containsExpression(value)) continue;
      const unsafe = detectUnsafeUrlPathSegment(value);
      if (unsafe) {
        findings.push({
          code: 'MANIFEST_LINK_UNSAFE_RUNTIME_URL',
          workloadIdentity: identity,
          message: `${kind} ${identity} declares Envoy-unsafe path (${unsafe}): ${value}.`,
        });
      }
    }
    const http = recordValue(rule.http);
    for (const entry of recordArray(http?.paths)) {
      const value = stringValue(entry.path);
      if (!value || containsExpression(value)) continue;
      const unsafe = detectUnsafeUrlPathSegment(value);
      if (unsafe) {
        findings.push({
          code: 'MANIFEST_LINK_UNSAFE_RUNTIME_URL',
          workloadIdentity: identity,
          message: `${kind} ${identity} declares Envoy-unsafe path (${unsafe}): ${value}.`,
        });
      }
    }
  }
  return findings;
}

function looksLikeHttpOrInternalPath(value: string): boolean {
  return value.startsWith('http://')
    || value.startsWith('https://')
    || value.startsWith('/__archimancy/');
}

function detectUnsafeUrlPathSegment(rawUrl: string): string | undefined {
  let rawPath = rawUrl;
  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
    const schemeEnd = rawUrl.indexOf('://') + 3;
    const pathStart = rawUrl.indexOf('/', schemeEnd);
    if (pathStart === -1) return undefined;
    rawPath = rawUrl.slice(pathStart);
  }
  const queryStart = rawPath.indexOf('?');
  if (queryStart !== -1) rawPath = rawPath.slice(0, queryStart);
  const hashStart = rawPath.indexOf('#');
  if (hashStart !== -1) rawPath = rawPath.slice(0, hashStart);

  if (/%2f%2f/iu.test(rawPath)) return '%2F%2F in URL path';
  if (rawPath.includes('://')) return ':// in URL path';
  if (rawPath.includes('//')) return '// in URL path';
  return undefined;
}

function collectServicePorts(
  manifests: readonly Readonly<Record<string, unknown>>[],
  knownServices: readonly KubernetesManifestLinkerKnownService[],
): ReadonlyMap<string, ReadonlySet<number>> {
  const services = new Map<string, Set<number>>();
  const addPort = (namespace: string, name: string, port: number) => {
    const key = `${namespace}/${name}`;
    const existing = services.get(key) ?? new Set<number>();
    existing.add(port);
    services.set(key, existing);
  };
  for (const service of knownServices) {
    for (const port of service.ports) addPort(service.namespace, service.name, port);
  }
  for (const manifest of manifests) {
    if (stringValue(manifest.kind) !== 'Service') continue;
    const name = metadataName(manifest);
    const namespace = metadataNamespace(manifest);
    if (!name || !namespace || containsExpression(name) || containsExpression(namespace)) continue;
    const spec = recordValue(manifest.spec);
    const key = `${namespace}/${name}`;
    if (!services.has(key)) services.set(key, new Set<number>());
    for (const portEntry of recordArray(spec?.ports)) {
      const port = typeof portEntry.port === 'number' ? portEntry.port : undefined;
      if (port !== undefined && Number.isInteger(port) && port > 0) {
        addPort(namespace, name, port);
      }
    }
  }
  return services;
}

function collectSecretCatalog(
  manifests: readonly Readonly<Record<string, unknown>>[],
  generatedSecrets: readonly ApplicationGeneratedSecretRequirement[],
  knownSecrets: readonly string[],
): {
  readonly secretKeys: ReadonlyMap<string, ReadonlySet<string>>;
  readonly knownSecretNames: ReadonlySet<string>;
} {
  const secretKeys = new Map<string, Set<string>>();
  const knownSecretNames = new Set<string>(knownSecrets);
  const recordKeys = (namespace: string, name: string, keys: readonly string[]) => {
    const id = `${namespace}/${name}`;
    knownSecretNames.add(id);
    if (keys.length === 0) return;
    const set = secretKeys.get(id) ?? new Set<string>();
    for (const key of keys) set.add(key);
    secretKeys.set(id, set);
  };
  for (const secret of generatedSecrets) {
    if (containsExpression(secret.namespace) || containsExpression(secret.name)) continue;
    recordKeys(secret.namespace, secret.name, Object.keys(secret.values));
  }
  for (const manifest of manifests) {
    if (stringValue(manifest.kind) !== 'Secret') continue;
    const name = metadataName(manifest);
    const namespace = metadataNamespace(manifest);
    if (!name || !namespace || containsExpression(name) || containsExpression(namespace)) continue;
    const dataKeys = Object.keys(recordValue(manifest.data) ?? {});
    const stringDataKeys = Object.keys(recordValue(manifest.stringData) ?? {});
    recordKeys(namespace, name, [...dataKeys, ...stringDataKeys]);
  }
  return { secretKeys, knownSecretNames };
}

function collectPodVolumes(
  podSpec: Readonly<Record<string, unknown>>,
): ReadonlyMap<string, { readonly secretName?: string; readonly itemKeys: readonly string[]; readonly optional: boolean }> {
  const volumes = new Map<string, { readonly secretName?: string; readonly itemKeys: readonly string[]; readonly optional: boolean }>();
  for (const volume of recordArray(podSpec.volumes)) {
    const name = stringValue(volume.name);
    if (!name) continue;
    const secret = recordValue(volume.secret);
    const secretName = stringValue(secret?.secretName);
    const itemKeys = recordArray(secret?.items)
      .map((item) => stringValue(item.key))
      .filter((key): key is string => Boolean(key));
    volumes.set(name, {
      ...(secretName ? { secretName } : {}),
      itemKeys,
      optional: secret?.optional === true,
    });
  }
  return volumes;
}

function unwrapManifest(value: unknown): Readonly<Record<string, unknown>> | undefined {
  const record = recordValue(value);
  if (!record) return undefined;
  const template = recordValue(record.template);
  if (template && typeof template.kind === 'string') return template;
  return typeof record.kind === 'string' ? record : undefined;
}

function workloadPodSpec(
  manifest: Readonly<Record<string, unknown>>,
  kind: string,
): Readonly<Record<string, unknown>> | undefined {
  const spec = recordValue(manifest.spec);
  if (!spec) return undefined;
  const template = kind === 'CronJob'
    ? recordValue(recordValue(recordValue(spec.jobTemplate)?.spec)?.template)
    : recordValue(spec.template);
  return recordValue(template?.spec);
}

function metadataName(manifest: Readonly<Record<string, unknown>>): string | undefined {
  return stringValue(recordValue(manifest.metadata)?.name);
}

function metadataNamespace(manifest: Readonly<Record<string, unknown>>): string | undefined {
  return stringValue(recordValue(manifest.metadata)?.namespace) ?? 'default';
}

function metadataLabel(manifest: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const labels = recordValue(recordValue(manifest.metadata)?.labels);
  return stringValue(labels?.[key]);
}

function containsExpression(value: string): boolean {
  return value.includes('${');
}

function recordValue(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : undefined;
}

function recordArray(value: unknown): readonly Readonly<Record<string, unknown>>[] {
  return Array.isArray(value)
    ? value.map(recordValue).filter((entry): entry is Readonly<Record<string, unknown>> => Boolean(entry))
    : [];
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
