import {
  type ApplicationWebSearchProvider,
  WebSearch,
} from '@archimancy/web-search';
import {
  type ApplicationCapabilityImplementation,
  type ApplicationConfigSourceBinding,
  applicationTypeKroSerializedValue,
  applicationValueString,
  defineApplicationCapabilityImplementation,
  isApplicationConfigurationBinding,
  type JsonValue,
} from '@archimancy/archimancy';
import { bindApplicationWebSearchProviderRuntime } from '@archimancy/web-search/runtime-contract';
import { createSearxngApplicationWebSearch } from './runtime.js';

export interface SearxngSecretKeyReference {
  readonly name: string;
  readonly key?: string;
}

export interface ManagedSearxngWebSearchOptions {
  readonly name?: string;
  readonly namespace?: string;
  readonly secretKeyRef: SearxngSecretKeyReference;
  readonly replicas?: number;
  readonly image?: string;
  readonly redisUrl?: string;
  /** Exact engine names from the selected SearXNG image's built-in settings. */
  readonly engineNames?: readonly string[];
  readonly timeoutMs?: number;
  readonly maximumResponseBytes?: number;
}

export interface ExternalSearxngWebSearchOptions {
  readonly endpoint:
    | string
    | ApplicationConfigSourceBinding<string>
    | ApplicationConfigSourceBinding<URL>;
  readonly allowInsecureHttp?: boolean;
  readonly timeoutMs?: number;
  readonly maximumResponseBytes?: number;
}

export interface SearxngWebSearchProvider extends ApplicationWebSearchProvider {
  readonly kind: 'searxng';
  readonly mode: 'live';
  readonly deployment:
    | ({ readonly management: 'typekro' } & ManagedSearxngWebSearchOptions)
    | ({ readonly management: 'external' } & ExternalSearxngWebSearchOptions);
}

export const SearxngWebSearch = Object.freeze({
  managed(
    options: ManagedSearxngWebSearchOptions,
  ): ApplicationCapabilityImplementation<SearxngWebSearchProvider> {
    const name = concreteDnsLabel(
      options.name ?? 'web-search',
      'SearXNG name',
    );
    const namespace = concreteDnsLabel(
      options.namespace ?? `${String(name)}-system`,
      'SearXNG namespace',
    );
    validateManagedOptions(options);
    const { engineNames: requestedEngines, ...deployment } = options;
    const engineNames = managedEngineNames(requestedEngines);
    const endpoint = applicationValueString(
      'http://',
      name,
      '.',
      namespace,
      '.svc.cluster.local:8080',
    );
    return provider({
      ...deployment,
      management: 'typekro',
      name,
      namespace,
      ...(engineNames ? { engineNames } : {}),
    }, endpoint, 'SearxngWebSearch.managed');
  },
  external(
    options: ExternalSearxngWebSearchOptions,
  ): ApplicationCapabilityImplementation<SearxngWebSearchProvider> {
    const endpoint = typeof options.endpoint === 'string'
      ? endpointUrl(options.endpoint, options.allowInsecureHttp ?? false)
      : options.endpoint;
    return provider({ ...options, management: 'external', endpoint }, endpoint, 'SearxngWebSearch.external');
  },
});

function provider(
  deployment: SearxngWebSearchProvider['deployment'],
  endpoint: ExternalSearxngWebSearchOptions['endpoint'],
  constructorExport: 'SearxngWebSearch.managed' | 'SearxngWebSearch.external',
): ApplicationCapabilityImplementation<SearxngWebSearchProvider> {
  const timeoutMs = boundedInteger(
    deployment.timeoutMs ?? 25_000,
    100,
    30_000,
    'SearXNG timeoutMs',
  );
  const maximumResponseBytes = boundedInteger(
    deployment.maximumResponseBytes ?? 2_000_000,
    1_024,
    8_000_000,
    'SearXNG maximumResponseBytes',
  );
  const implementation: SearxngWebSearchProvider = {
    provider: 'searxng',
    kind: 'searxng',
    mode: 'live',
    deployment: Object.freeze(deployment),
    search: createSearxngApplicationWebSearch({
      endpoint: typeof endpoint === 'string' ? endpoint : '',
      timeoutMs,
      maximumResponseBytes,
    }),
  };
  const bound = Object.freeze(bindApplicationWebSearchProviderRuntime(implementation, {
    env: {
      ARCHIMANCY_WEB_SEARCH_KIND: 'searxng',
      ...(typeof endpoint === 'string' ? { ARCHIMANCY_WEB_SEARCH_ENDPOINT: endpoint } : {}),
      ARCHIMANCY_WEB_SEARCH_TIMEOUT_MS: String(timeoutMs),
      ARCHIMANCY_WEB_SEARCH_MAX_RESPONSE_BYTES: String(maximumResponseBytes),
    },
  }));
  const managed = deployment.management === 'typekro';
  const jsonString = (value: unknown): string =>
    typeof value === 'string' ? value : applicationTypeKroSerializedValue(value);
  const jsonNumber = (value: unknown): number | string =>
    typeof value === 'number' ? value : applicationTypeKroSerializedValue(value);
  const jsonBoolean = (value: unknown): boolean | string =>
    typeof value === 'boolean' ? value : applicationTypeKroSerializedValue(value);
  const deploymentConfiguration: JsonValue = deployment.management === 'typekro'
    ? {
        management: 'typekro',
        ...(deployment.name !== undefined ? { name: jsonString(deployment.name) } : {}),
        ...(deployment.namespace !== undefined ? { namespace: jsonString(deployment.namespace) } : {}),
        secretKeyRef: {
          name: jsonString(deployment.secretKeyRef.name),
          ...(deployment.secretKeyRef.key !== undefined ? { key: jsonString(deployment.secretKeyRef.key) } : {}),
        },
        ...(deployment.replicas !== undefined ? { replicas: jsonNumber(deployment.replicas) } : {}),
        ...(deployment.image !== undefined ? { image: jsonString(deployment.image) } : {}),
        ...(deployment.redisUrl !== undefined ? { redisUrl: jsonString(deployment.redisUrl) } : {}),
        ...(deployment.engineNames !== undefined
          ? {
              engineNames: Array.isArray(deployment.engineNames)
                ? deployment.engineNames.map((entry) => jsonString(entry))
                : applicationTypeKroSerializedValue(deployment.engineNames),
            }
          : {}),
        ...(deployment.timeoutMs !== undefined ? { timeoutMs: jsonNumber(deployment.timeoutMs) } : {}),
        ...(deployment.maximumResponseBytes !== undefined ? { maximumResponseBytes: jsonNumber(deployment.maximumResponseBytes) } : {}),
      }
    : {
        management: 'external',
        endpoint: jsonString(deployment.endpoint),
        ...(deployment.allowInsecureHttp !== undefined ? { allowInsecureHttp: jsonBoolean(deployment.allowInsecureHttp) } : {}),
        ...(deployment.timeoutMs !== undefined ? { timeoutMs: jsonNumber(deployment.timeoutMs) } : {}),
        ...(deployment.maximumResponseBytes !== undefined ? { maximumResponseBytes: jsonNumber(deployment.maximumResponseBytes) } : {}),
      };
  const externalEndpointValue: unknown = managed ? undefined : deployment.endpoint;
  const externalEndpointSlot: JsonValue | undefined = typeof externalEndpointValue === 'string'
    ? externalEndpointValue
    : isApplicationConfigurationBinding(externalEndpointValue)
      && externalEndpointValue.kind === 'config'
      && externalEndpointValue.source === 'environment'
      ? {
          apiVersion: externalEndpointValue.apiVersion,
          kind: externalEndpointValue.kind,
          source: externalEndpointValue.source,
          reference: externalEndpointValue.reference,
          valueType: externalEndpointValue.valueType,
          required: externalEndpointValue.required,
          ...(typeof externalEndpointValue.default === 'string' ? { default: externalEndpointValue.default } : {}),
        }
      : undefined;
  const externalRuntimeEnvironment: Readonly<Record<string, JsonValue>> | undefined = !managed
    && externalEndpointSlot !== undefined
    ? {
        ARCHIMANCY_WEB_SEARCH_KIND: 'searxng',
        ARCHIMANCY_WEB_SEARCH_ENDPOINT: externalEndpointSlot,
        ARCHIMANCY_WEB_SEARCH_TIMEOUT_MS: String(timeoutMs),
        ARCHIMANCY_WEB_SEARCH_MAX_RESPONSE_BYTES: String(maximumResponseBytes),
      }
    : undefined;
  return defineApplicationCapabilityImplementation(WebSearch, {
    provider: { package: '@archimancy/web-search-searxng', export: constructorExport, version: '0.1.0' },
    configuration: {
      provider: bound.provider,
      kind: bound.kind,
      mode: bound.mode,
      deployment: deploymentConfiguration,
      ...(externalRuntimeEnvironment !== undefined ? { runtimeEnvironment: externalRuntimeEnvironment } : {}),
    },
    runtimeAdapter: '@archimancy/web-search-searxng/runtime',
    ...(managed
      ? { deploymentContributor: '@archimancy/deployment-typekro/providers/searxng' }
      : {}),
    readiness: 'archimancy.web-search.searxng.readiness/v1alpha1',
    lifecycle: managed ? 'application' : 'external',
    migration: 'archimancy.web-search.searxng.migration/v1alpha1',
    evidence: [`${constructorExport}.conformance`],
    maturity: managed ? 'beta' : 'external',
    value: bound,
  });
}

function validateManagedOptions(options: ManagedSearxngWebSearchOptions): void {
  concreteDnsLabel(options.secretKeyRef.name, 'SearXNG Secret name');
  const key = options.secretKeyRef.key ?? 'secret_key';
  if (typeof key === 'string' && !/^[A-Za-z0-9._-]{1,253}$/u.test(key)) {
    throw new Error('SearXNG Secret key must be a valid non-empty Secret data key.');
  }
  if (typeof options.replicas === 'number') {
    boundedInteger(options.replicas, 1, 32, 'SearXNG replicas');
  }
  if (options.image !== undefined && options.image.trim().length === 0) {
    throw new Error('SearXNG image must be non-empty.');
  }
}

function managedEngineNames(value: readonly string[] | undefined): readonly string[] | undefined {
  if (value === undefined) return undefined;
  // The selected installation is not available during graph authoring.
  // Preserve exact typed schema references for validation during lowering.
  if (typeof value === 'object' && value !== null
    && Reflect.get(value, Symbol.for('TypeKro.KubernetesRef')) === true
    && /^\$\{schema\.spec(?:\.[A-Za-z_][A-Za-z0-9_]*)+\}$/u.test(applicationTypeKroSerializedValue(value))) {
    return value;
  }
  if (!Array.isArray(value) || value.length < 1 || value.length > 128) {
    throw new Error('Managed SearXNG engineNames must contain between 1 and 128 engine names.');
  }
  const names = [...value];
  if (names.some((name) => typeof name !== 'string'
    || name !== name.trim()
    || !/^[A-Za-z0-9][A-Za-z0-9 ._+&()-]{0,79}$/u.test(name))
    || new Set(names).size !== names.length) {
    throw new Error('Managed SearXNG engineNames must contain distinct literal engine names.');
  }
  return Object.freeze(names);
}

function endpointUrl(value: string, allowInsecureHttp: boolean): string {
  let endpoint: URL;
  try {
    endpoint = new URL(value);
  } catch {
    throw new Error('SearXNG endpoint must be an absolute HTTP or HTTPS URL.');
  }
  if (endpoint.username || endpoint.password) {
    throw new Error('SearXNG endpoint must not embed credentials.');
  }
  if (endpoint.protocol !== 'https:' && !(allowInsecureHttp && endpoint.protocol === 'http:')) {
    throw new Error('External SearXNG endpoints require HTTPS unless allowInsecureHttp is explicitly enabled.');
  }
  endpoint.pathname = endpoint.pathname.replace(/\/$/u, '');
  endpoint.search = '';
  endpoint.hash = '';
  return endpoint.toString().replace(/\/$/u, '');
}

function concreteDnsLabel(value: string, label: string): string {
  if (typeof value !== 'string') return value;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(value)) {
    throw new Error(`${label} must be a DNS-1123 label of at most 63 characters.`);
  }
  return value;
}

function boundedInteger(
  value: number,
  minimum: number,
  maximum: number,
  label: string,
): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${label} must be an integer between ${minimum} and ${maximum}.`);
  }
  return value;
}
