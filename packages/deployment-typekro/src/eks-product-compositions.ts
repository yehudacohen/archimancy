// typecast-file-boundary: TypeKro's Kubernetes factories type their inputs
// with @kubernetes/client-node shapes; the plan's JSON spec is validated by
// the ArkType schemas below before it reaches them.

import {
  type OryKratosOidcProviderKind,
  applicationKubernetesApiClientLabel,
  applicationKubernetesApiClientLabelValue,
  assertValidOidcProviders,
  buildKratosOidcClaimMapperJsonnet,
  buildKratosOidcProviderEntry,
  defaultOidcCallbackBasePath,
  normalizeOidcCallbackBasePath,
  resolveKratosSelfServiceUiPaths,
  sha256Hex,
} from '@archimancy/deployment-contract';

export {
  type OryKratosOidcProviderKind,
  buildKratosOidcClaimMapperJsonnet,
  buildKratosOidcProviderEntry,
  defaultOidcCallbackBasePath,
};
import { type } from 'arktype';
import { kubernetesComposition } from 'typekro';
import type { AlchemyResourceDeclaration } from 'typekro/alchemy';
import { httpRoute } from 'typekro/gateway-api';
import { configMap, customResource, job, limitRange, namespace, networkPolicy, resourceQuota, role, roleBinding, serviceAccount } from 'typekro/kubernetes';
import { oauth2Client, oryIdentityStack } from 'typekro/ory';
import type { ApplicationTypeKroPlatformComposition, ApplicationTypeKroPlatformCompositionInput } from './aws-platform-compositions.js';
import {
  externalSecretSyncedReadinessEvaluator,
  ingressLoadBalancerHostnameReadinessEvaluator,
} from './readiness.js';

const TenantSpec = type({
  namespace: 'string',
  labels: 'Record<string, string>',
  quota: { cpu: 'string', memory: 'string', pods: 'number.integer > 0' },
  gatewayNamespace: 'string',
  allowPlatform: type({ namespace: 'string', port: 'number.integer > 0' }).array(),
  internetEgress: 'boolean',
  'hydraMaesterApiCidrs?': 'string[]',
  /** The control-plane endpoint subnets (platform output); pods labelled as Kubernetes API clients may reach them on 443. */
  'kubernetesApiCidrs?': 'string[]',
  'machineGatewayPort?': 'number.integer > 1023',
  'publicIngress?': {
    'mode?': "'alb' | 'gateway'",
    'gatewayName?': 'string',
    'cidrs?': 'string[]',
    port: 'number.integer > 0',
    podSelectorLabels: 'Record<string, string>',
    /** When true, also permit ingress to the product's Kratos (4433) and Hydra (4444) public pods. */
    'identity?': 'boolean',
    /** Additional companion route backends permitted to receive public ingress traffic. */
    'extraBackends?': type({
      name: 'string',
      port: 'number.integer > 0',
      podSelectorLabels: 'Record<string, string>',
    }).array(),
  },
  'serviceAccounts?': 'string[]',
  'podIdentity?': 'boolean',
});

const SecretsSpec = type({
  namespace: 'string',
  storeName: 'string',
  region: 'string',
  roleArn: 'string',
  secrets: type({
    'id?': 'string',
    name: 'string',
    'store?': "'secrets-manager' | 'ssm-parameter-store'",
    'remoteKey?': 'string',
    'keys?': 'string[] > 0',
    /** A database login role's credential (`username`, `password`): the Secret also gets its connection `uri`. */
    'connection?': {
      host: 'string',
      'fallbackHost?': 'string',
      port: 'number.integer > 0',
      database: /^[a-z_][a-z0-9_]{0,62}$/,
    },
    /** Multi-source ExternalSecret entries mapped to distinct target template keys. */
    'dataEntries?': type({
      secretKey: 'string',
      remoteKey: 'string',
      property: 'string',
      'store?': "'secrets-manager' | 'ssm-parameter-store'",
    }).array(),
    /** Optional ExternalSecret v2 target template data map (never contains plaintext secret values). */
    'templateData?': 'Record<string, string>',
    /** Optional ExternalSecret v2 template merge policy (`'Merge'` by default; `'Replace'` omits intermediate data keys). */
    'templateMergePolicy?': "'Merge' | 'Replace'",
  }).array(),
});

function parse<T>(schema: (value: unknown) => T | type.errors, value: unknown, id: string): T {
  const parsed = schema(value);
  if (parsed instanceof type.errors) throw new Error(`Product composition ${id} spec is invalid: ${parsed.summary}`);
  return parsed;
}

async function renderDirect(
  input: ApplicationTypeKroPlatformCompositionInput,
  kind: string,
  build: () => void,
): Promise<readonly AlchemyResourceDeclaration[]> {
  const composition = kubernetesComposition({
    name: `archimancy-product-${kind.toLowerCase()}`,
    apiVersion: 'platform.archimancy.com/v1alpha1',
    kind,
    spec: type({ name: 'string' }),
    status: type({ ready: 'boolean' }),
  }, () => {
    build();
    return { ready: true };
  });
  return composition
    .factory('direct', { plan: input.plan })
    .toAlchemyResources({ name: input.resourceId.replace(/[^a-z0-9-]+/gu, '-') });
}

const namespaceSelector = (name: string) => ({ matchLabels: { 'kubernetes.io/metadata.name': name } });
const maesterLabel = 'archimancy.com/identity-controller';
const ordinaryPods = { matchExpressions: [{ key: maesterLabel, operator: 'DoesNotExist' }] };
// Instance metadata, link-local and every private range stay unreachable
// through the internet rule; platform services are reached by namespace.
const notInternet = ['169.254.0.0/16', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'];

/**
 * One product environment's namespace: restricted pod security, a quota that
 * forbids load balancers and node ports, default container limits, and
 * default-deny network policy with allowances only for DNS, the namespace
 * itself, the shared gateway, the declared platform services and, when
 * declared, HTTPS to the internet.
 */
export const eksProductTenantComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(TenantSpec, input.spec, input.resourceId);
    const extraBackends = spec.publicIngress?.extraBackends ?? [];
    if (extraBackends.length > 0) {
      const seenExtraBackendNames = new Set<string>(
        spec.publicIngress?.identity ? ['kratos', 'hydra'] : [],
      );
      for (const backend of extraBackends) {
        if (seenExtraBackendNames.has(backend.name)) {
          throw new Error(
            `Product composition ${input.resourceId} publicIngress.extraBackends name "${backend.name}" is reserved or duplicated.`,
          );
        }
        seenExtraBackendNames.add(backend.name);
      }
    }
    return renderDirect(input, 'ProductTenant', () => {
      const tenant = namespace({
        id: 'tenantNamespace',
        metadata: {
          name: spec.namespace,
          labels: {
            ...spec.labels,
            'pod-security.kubernetes.io/enforce': 'restricted',
            'pod-security.kubernetes.io/enforce-version': 'latest',
          },
        },
      });
      const scoped = [
        resourceQuota({
          id: 'tenantQuota',
          metadata: { name: 'tenant', namespace: spec.namespace },
          spec: {
            hard: {
              'requests.cpu': spec.quota.cpu,
              'requests.memory': spec.quota.memory,
              pods: String(spec.quota.pods),
              'services.loadbalancers': '0',
              'services.nodeports': '0',
            },
          },
        }),
        limitRange({
          id: 'tenantLimits',
          metadata: { name: 'tenant', namespace: spec.namespace },
          spec: { limits: [{ type: 'Container', defaultRequest: { cpu: '50m', memory: '64Mi' }, default: { cpu: '500m', memory: '512Mi' } }] },
        } as never),
        networkPolicy({
          id: 'tenantDefaultDeny',
          metadata: { name: 'default-deny', namespace: spec.namespace },
          spec: { podSelector: {}, policyTypes: ['Ingress', 'Egress'] },
        }),
        networkPolicy({
          id: 'tenantAllowNamespace',
          metadata: { name: 'allow-same-namespace', namespace: spec.namespace },
          spec: {
            podSelector: {},
            policyTypes: ['Ingress', 'Egress'],
            ingress: [{ from: [{ podSelector: {} }] }],
            egress: [{ to: [{ podSelector: {} }] }],
          },
        } as never),
        networkPolicy({
          id: 'tenantAllowDns',
          metadata: { name: 'allow-dns', namespace: spec.namespace },
          spec: {
            podSelector: {},
            policyTypes: ['Egress'],
            egress: [{
              to: [{ namespaceSelector: namespaceSelector('kube-system'), podSelector: { matchLabels: { 'k8s-app': 'kube-dns' } } }],
              ports: [{ protocol: 'UDP', port: 53 }, { protocol: 'TCP', port: 53 }],
            }],
          },
        }),
        networkPolicy({
          id: 'tenantAllowGateway',
          metadata: { name: 'allow-gateway', namespace: spec.namespace },
          spec: { podSelector: {}, policyTypes: ['Ingress'], ingress: [{ from: [{ namespaceSelector: namespaceSelector(spec.gatewayNamespace) }] }] },
        } as never),
        ...(spec.allowPlatform.length > 0
          ? [networkPolicy({
              id: 'tenantAllowPlatform',
              metadata: { name: 'allow-platform-services', namespace: spec.namespace },
              spec: {
                podSelector: spec.hydraMaesterApiCidrs ? ordinaryPods : {},
                policyTypes: ['Egress'],
                egress: spec.allowPlatform.map(({ namespace: target, port }) => ({
                  to: [{ namespaceSelector: namespaceSelector(target) }],
                  ports: [{ protocol: 'TCP', port }],
                })),
              },
            })]
          : []),
        ...(spec.machineGatewayPort ? [networkPolicy({
          id: 'tenantAllowMachineGateway',
          metadata: { name: 'allow-machine-gateway', namespace: spec.namespace },
          spec: {
            podSelector: spec.hydraMaesterApiCidrs ? ordinaryPods : {},
            policyTypes: ['Egress'],
            egress: [{ to: [{ namespaceSelector: namespaceSelector(spec.gatewayNamespace), podSelector: { matchLabels: {
              'app.kubernetes.io/component': 'proxy',
              'gateway.envoyproxy.io/owning-gateway-name': 'internal',
              'gateway.envoyproxy.io/owning-gateway-namespace': spec.gatewayNamespace,
            } } }], ports: [{ protocol: 'TCP', port: spec.machineGatewayPort }] }],
          },
        })] : []),
        ...(spec.publicIngress?.mode === 'gateway' ? (() => {
          const ingress = spec.publicIngress;
          const publicGatewayFrom = [{
            namespaceSelector: namespaceSelector(spec.gatewayNamespace),
            podSelector: {
              matchLabels: {
                'app.kubernetes.io/component': 'proxy',
                'gateway.envoyproxy.io/owning-gateway-name': ingress.gatewayName ?? 'public',
                'gateway.envoyproxy.io/owning-gateway-namespace': spec.gatewayNamespace,
              },
            },
          }];
          return [
            networkPolicy({
              id: 'tenantAllowPublicIngress',
              metadata: { name: 'allow-public-ingress-gateway', namespace: spec.namespace },
              spec: {
                podSelector: { matchLabels: ingress.podSelectorLabels },
                policyTypes: ['Ingress'],
                ingress: [{
                  from: publicGatewayFrom,
                  ports: [{ protocol: 'TCP', port: ingress.port }],
                }],
              },
            } as never),
            ...(ingress.identity ? [
              networkPolicy({
                id: 'tenantAllowPublicIngressKratos',
                metadata: { name: 'allow-public-ingress-gateway-kratos', namespace: spec.namespace },
                spec: {
                  podSelector: { matchLabels: { 'app.kubernetes.io/name': 'kratos', 'app.kubernetes.io/instance': 'identity-kratos' } },
                  policyTypes: ['Ingress'],
                  ingress: [{
                    from: publicGatewayFrom,
                    ports: [{ protocol: 'TCP', port: 4433 }],
                  }],
                },
              } as never),
              networkPolicy({
                id: 'tenantAllowPublicIngressHydra',
                metadata: { name: 'allow-public-ingress-gateway-hydra', namespace: spec.namespace },
                spec: {
                  podSelector: { matchLabels: { 'app.kubernetes.io/name': 'hydra', 'app.kubernetes.io/instance': 'identity-hydra' } },
                  policyTypes: ['Ingress'],
                  ingress: [{
                    from: publicGatewayFrom,
                    ports: [{ protocol: 'TCP', port: 4444 }],
                  }],
                },
              } as never),
            ] : []),
            ...(ingress.extraBackends ?? []).map((backend) => {
              const suffix = `${backend.name.replace(/[^a-zA-Z0-9]+/gu, '')}${sha256Hex(backend.name).slice(0, 8)}`;
              return networkPolicy({
                id: `tenantAllowPublicIngressBackend${suffix}`,
                metadata: { name: `allow-public-ingress-gateway-${backend.name}`, namespace: spec.namespace },
                spec: {
                  podSelector: { matchLabels: backend.podSelectorLabels },
                  policyTypes: ['Ingress'],
                  ingress: [{
                    from: publicGatewayFrom,
                    ports: [{ protocol: 'TCP', port: backend.port }],
                  }],
                },
              } as never);
            }),
          ];
        })() : spec.publicIngress?.cidrs?.length ? [
          networkPolicy({
            id: 'tenantAllowPublicIngress',
            metadata: { name: 'allow-public-ingress-alb', namespace: spec.namespace },
            spec: {
              podSelector: { matchLabels: spec.publicIngress.podSelectorLabels },
              policyTypes: ['Ingress'],
              ingress: [{
                from: spec.publicIngress.cidrs.map(cidr => ({ ipBlock: { cidr } })),
                ports: [{ protocol: 'TCP', port: spec.publicIngress.port }],
              }],
            },
          } as never),
          ...(spec.publicIngress.identity ? [
            networkPolicy({
              id: 'tenantAllowPublicIngressKratos',
              metadata: { name: 'allow-public-ingress-alb-kratos', namespace: spec.namespace },
              spec: {
                podSelector: { matchLabels: { 'app.kubernetes.io/name': 'kratos', 'app.kubernetes.io/instance': 'identity-kratos' } },
                policyTypes: ['Ingress'],
                ingress: [{
                  from: spec.publicIngress.cidrs.map(cidr => ({ ipBlock: { cidr } })),
                  ports: [{ protocol: 'TCP', port: 4433 }],
                }],
              },
            } as never),
            networkPolicy({
              id: 'tenantAllowPublicIngressHydra',
              metadata: { name: 'allow-public-ingress-alb-hydra', namespace: spec.namespace },
              spec: {
                podSelector: { matchLabels: { 'app.kubernetes.io/name': 'hydra', 'app.kubernetes.io/instance': 'identity-hydra' } },
                policyTypes: ['Ingress'],
                ingress: [{
                  from: spec.publicIngress.cidrs.map(cidr => ({ ipBlock: { cidr } })),
                  ports: [{ protocol: 'TCP', port: 4444 }],
                }],
              },
            } as never),
          ] : []),
          ...(spec.publicIngress.extraBackends ?? []).map((backend) => {
            const cidrs = spec.publicIngress?.cidrs ?? [];
            const suffix = `${backend.name.replace(/[^a-zA-Z0-9]+/gu, '')}${sha256Hex(backend.name).slice(0, 8)}`;
            return networkPolicy({
              id: `tenantAllowPublicIngressBackend${suffix}`,
              metadata: { name: `allow-public-ingress-alb-${backend.name}`, namespace: spec.namespace },
              spec: {
                podSelector: { matchLabels: backend.podSelectorLabels },
                policyTypes: ['Ingress'],
                ingress: [{
                  from: cidrs.map(cidr => ({ ipBlock: { cidr } })),
                  ports: [{ protocol: 'TCP', port: backend.port }],
                }],
              },
            } as never);
          }),
        ] : []),
        ...(spec.hydraMaesterApiCidrs?.length ? [networkPolicy({
          id: 'tenantAllowMaesterApi',
          metadata: { name: 'allow-hydra-maester-kubernetes-api', namespace: spec.namespace },
          spec: {
            podSelector: { matchLabels: { [maesterLabel]: 'hydra-maester' } },
            policyTypes: ['Egress'],
            egress: [{ to: spec.hydraMaesterApiCidrs.map(cidr => ({ ipBlock: { cidr } })), ports: [{ protocol: 'TCP', port: 443 }] }],
          },
        })] : []),
        ...(spec.kubernetesApiCidrs?.length ? [networkPolicy({
          id: 'tenantAllowKubernetesApi',
          metadata: { name: 'allow-kubernetes-api', namespace: spec.namespace },
          spec: {
            podSelector: { matchLabels: { [applicationKubernetesApiClientLabel]: applicationKubernetesApiClientLabelValue } },
            policyTypes: ['Egress'],
            egress: [{ to: spec.kubernetesApiCidrs.map(cidr => ({ ipBlock: { cidr } })), ports: [{ protocol: 'TCP', port: 443 }] }],
          },
        })] : []),
        ...(spec.serviceAccounts ?? []).map((name, index) => serviceAccount({ id: `tenantServiceAccount${index}`, metadata: { name, namespace: spec.namespace } })),
        ...(spec.podIdentity
          ? [networkPolicy({
              id: 'tenantAllowPodIdentity',
              metadata: { name: 'allow-pod-identity-agent', namespace: spec.namespace },
              spec: {
                podSelector: spec.hydraMaesterApiCidrs ? ordinaryPods : {},
                policyTypes: ['Egress'],
                egress: [{ to: [{ ipBlock: { cidr: '169.254.170.23/32' } }], ports: [{ protocol: 'TCP', port: 80 }] }],
              },
            })]
          : []),
        ...(spec.internetEgress
          ? [networkPolicy({
              id: 'tenantAllowInternet',
              metadata: { name: 'allow-internet-https', namespace: spec.namespace },
              spec: {
                podSelector: spec.hydraMaesterApiCidrs ? ordinaryPods : {},
                policyTypes: ['Egress'],
                egress: [{ to: [{ ipBlock: { cidr: '0.0.0.0/0', except: notInternet } }], ports: [{ protocol: 'TCP', port: 443 }] }],
              },
            })]
          : []),
      ];
      for (const resource of scoped) resource.dependsOn(tenant);
    });
  },
};

const ExternalSecretsResourceSpec = type({ '[string]': 'unknown' });

/**
 * The product's SecretStore, read by the platform's External Secrets
 * controller assuming the product's own reader role, and one ExternalSecret
 * per projected secret. No secret value appears in the plan or state.
 */
export const eksProductSecretsComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(SecretsSpec, input.spec, input.resourceId);
    return renderDirect(input, 'ProductSecrets', () => {
      const store = customResource({ apiVersion: 'external-secrets.io/v1', kind: 'SecretStore', spec: ExternalSecretsResourceSpec }, {
        id: 'productSecretStore',
        metadata: { name: spec.storeName, namespace: spec.namespace },
        spec: { provider: { aws: { service: 'SecretsManager', region: spec.region, role: input.output(spec.roleArn) } } },
      });
      const needsSsmStore = spec.secrets.some(
        (secret) => secret.store === 'ssm-parameter-store'
          || (secret.dataEntries?.some((entry) => entry.store === 'ssm-parameter-store') ?? false),
      );
      const ssmStoreName = `${spec.storeName}-ssm`;
      const ssmStore = needsSsmStore
        ? customResource({ apiVersion: 'external-secrets.io/v1', kind: 'SecretStore', spec: ExternalSecretsResourceSpec }, {
            id: 'productSecretStoreSsm',
            metadata: { name: ssmStoreName, namespace: spec.namespace },
            spec: { provider: { aws: { service: 'ParameterStore', region: spec.region, role: input.output(spec.roleArn) } } },
          })
        : undefined;
      const storeNameFor = (kind: 'secrets-manager' | 'ssm-parameter-store' | undefined) =>
        kind === 'ssm-parameter-store' ? ssmStoreName : spec.storeName;
      for (const [index, secret] of spec.secrets.entries()) {
        const data = secret.dataEntries?.length
          ? secret.dataEntries.map((entry) => ({
              secretKey: entry.secretKey,
              remoteRef: { key: input.output(entry.remoteKey), property: entry.property },
              ...(entry.store ? { sourceRef: { storeRef: { kind: 'SecretStore', name: storeNameFor(entry.store) } } } : {}),
            }))
          : (secret.keys ?? []).map((key) => ({
              secretKey: key,
              remoteRef: { key: input.output(secret.remoteKey ?? ''), property: key },
            }));
        const connectionAuthority = secret.connection
          ? secret.connection.fallbackHost
            ? `${secret.connection.host}:${secret.connection.port},${secret.connection.fallbackHost}:${secret.connection.port}`
            : `${secret.connection.host}:${secret.connection.port}`
          : undefined;
        const templateData = secret.connection && connectionAuthority
          ? { uri: `postgresql://{{ .username }}:{{ .password }}@${connectionAuthority}/${secret.connection.database}?sslmode=require` }
          : secret.templateData;
        const usesSsm = secret.store === 'ssm-parameter-store'
          || (secret.dataEntries?.some((entry) => entry.store === 'ssm-parameter-store') ?? false);
        const externalSecret = customResource({ apiVersion: 'external-secrets.io/v1', kind: 'ExternalSecret', spec: ExternalSecretsResourceSpec }, {
          id: secret.id ?? `productExternalSecret${index}`,
          metadata: { name: secret.name, namespace: spec.namespace },
          spec: {
            refreshInterval: '1h',
            secretStoreRef: { kind: 'SecretStore', name: storeNameFor(secret.store) },
            target: {
              name: secret.name,
              creationPolicy: 'Owner',
              // Generated passwords are URL-safe, so the connection URI needs no escaping.
              ...(templateData ? {
                template: {
                  engineVersion: 'v2',
                  mergePolicy: secret.templateMergePolicy ?? (secret.name === 'identity-oidc-providers' ? 'Replace' : 'Merge'),
                  data: templateData,
                },
              } : {}),
            },
            data,
          },
        }).withReadinessEvaluator(externalSecretSyncedReadinessEvaluator()).dependsOn(store);
        if (usesSsm && ssmStore) externalSecret.dependsOn(ssmStore);
      }
    });
  },
};

export interface OryKratosOidcProviderConfig {
  /** Stable lowercase DNS-safe provider ID (used in `/self-service/methods/oidc/callback/<id>`). */
  readonly id: string;
  /** Built-in Kratos provider kind or `'generic'` for any OIDC-compliant IdP. */
  readonly provider: OryKratosOidcProviderKind;
  /** Optional display label rendered on the sign-in button. */
  readonly label?: string;
  /** Required when `provider === 'generic'`. */
  readonly issuerUrl?: string;
  /** OAuth/OIDC scopes requested from the provider. */
  readonly scopes?: readonly string[];
  /** Kubernetes Secret holding `CLIENT_ID` and `CLIENT_SECRET` (synced via ExternalSecret). */
  readonly secretName: string;
  /** Whether to map the `name` claim (or `given_name` + `family_name`) into `traits.<nameTraitKey>` (default `true`). */
  readonly mapName?: boolean;
  /** Target trait property key for full-name mapping when `mapName !== false` (defaults to `'name'`). */
  readonly nameTraitKey?: string;
  /** Require `claims.email_verified == true` before mapping email for non-GitHub providers (default `true`). */
  readonly requireVerifiedEmail?: boolean;
}

const OidcProviderSpec = type({
  id: /^[a-z0-9][a-z0-9-]{0,62}$/u,
  provider: "'google' | 'github' | 'apple' | 'generic'",
  'label?': 'string > 0',
  'issuerUrl?': 'string > 0',
  'scopes?': 'string[] > 0',
  secretName: 'string > 0',
  'mapName?': 'boolean',
  'nameTraitKey?': /^(?!email$)[A-Za-z_][A-Za-z0-9_]*$/u,
  'requireVerifiedEmail?': 'boolean',
});

/** Kubernetes container env vars sourcing all OIDC provider credentials strictly from Secrets. */
export function buildKratosOidcEnvVars(
  providers: readonly OryKratosOidcProviderConfig[],
  providersSecretName = 'identity-oidc-providers',
): readonly Readonly<Record<string, unknown>>[] {
  if (providers.length === 0) return [];
  assertValidOidcProviders(providers);
  return [
    {
      name: 'SELFSERVICE_METHODS_OIDC_CONFIG_PROVIDERS',
      valueFrom: {
        secretKeyRef: { name: providersSecretName, key: 'providers.json' },
      },
    },
  ];
}

const SelfServiceUiPathsSpec = type({
  'login?': 'string',
  'registration?': 'string',
  'recovery?': 'string',
  'verification?': 'string',
  'settings?': 'string',
  'error?': 'string',
});

const IdentitySpec = type({
  namespace: 'string',
  issuer: 'string',
  /** Optional browser-facing CDN origin for Kratos public/browser URLs and cookie domain (keeps Hydra issuer unchanged). */
  'browserOrigin?': 'string',
  /** Additional public origins (e.g. secondary public ALB hosts) permitted in Kratos allowed_return_urls. */
  'additionalBrowserOrigins?': 'string[]',
  identitySchema: 'string > 0',
  kratosPrefix: 'string',
  /** Clean public path prefix for OIDC callback redirect URIs (defaults to `'/auth'`). */
  'oidcCallbackBasePath?': 'string',
  /** Optional relative UI paths for Kratos self-service browser flows (resolved against `browserOrigin`). */
  'selfServiceUiPaths?': SelfServiceUiPathsSpec,
  kratosDatabase: 'string',
  hydraDatabase: 'string',
  cookieSecret: 'string',
  cipherSecret: 'string',
  systemSecret: 'string',
  hydraCookie: 'string',
  kratosImageTag: 'string',
  hydraImageTag: 'string',
  stablePlacement: {
    nodeSelector: 'Record<string, string>',
    tolerations: type({ key: 'string', operator: "'Equal'", value: 'string', effect: "'NoSchedule'" }).array(),
  },
  /** When true, convert capacity-class nodeSelector into weight-100 preferred nodeAffinity + hostname spread. */
  'preferStable?': 'boolean',
  'hydraMaesterApiHost?': 'string',
  'oidcProviders?': OidcProviderSpec.array(),
  'courier?': type({
    'smtp?': type({
      secretName: 'string > 0',
      connectionUriKey: /^[A-Za-z0-9._-]+$/u,
      fromAddress: 'string > 0',
      'fromName?': 'string > 0',
    }),
    recoveryEnabled: 'boolean',
    verificationEnabled: 'boolean',
  }),
});

const oryResources = { requests: { cpu: '100m', memory: '128Mi' }, limits: { cpu: '500m', memory: '384Mi' } };
const maesterResources = { requests: { cpu: '25m', memory: '64Mi' }, limits: { cpu: '200m', memory: '192Mi' } };
const orySecret = (name: string, key: 'uri' | 'value') => ({ secretRef: { name, key } });
const oryServicePort = (port: number) => ({ port, type: 'ClusterIP' as const });

/** The pinned TypeKro Ory stack consumes published database and Secret references. */
export const eksProductIdentityComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(IdentitySpec, input.spec, input.resourceId);
    const issuer = spec.issuer;
    const browserOrigin = spec.browserOrigin ?? issuer;
    const browserHostname = new URL(browserOrigin).hostname;
    const allowedReturnUrls = [
      ...new Set([
        `${issuer}/`,
        `${browserOrigin}/`,
        ...(spec.additionalBrowserOrigins ?? []).map((origin) => `${origin.replace(/\/+$/u, '')}/`),
      ]),
    ];
    const oauth = `${browserOrigin}/__archimancy/v1/identity/oauth`;
    const hydraConfig = {
      urls: { self: { public: issuer } },
      strategies: { access_token: 'opaque' },
      feature_flags: { resource_indicators_enabled: true },
      log: { level: 'error', leak_sensitive_values: false },
    };
    const hydraConfigHash = sha256Hex(JSON.stringify({
      issuerUrl: issuer,
      loginUrl: `${oauth}/login`,
      consentUrl: `${oauth}/consent`,
      config: hydraConfig,
    }));
    const kratosPublicBaseUrl = `${browserOrigin}${spec.kratosPrefix}/`;
    const kratosBrowserBaseUrl = `${browserOrigin}/`;
    const oidcProviders = spec.oidcProviders ?? [];
    const oidcCallbackBasePath = normalizeOidcCallbackBasePath(spec.oidcCallbackBasePath);
    const browserOriginBase = browserOrigin.replace(/\/+$/u, '');
    let selfServiceUiPaths: ReturnType<typeof resolveKratosSelfServiceUiPaths>;
    try {
      selfServiceUiPaths = resolveKratosSelfServiceUiPaths(spec.selfServiceUiPaths);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`PRODUCT_IDENTITY_UI_PATH_INVALID: invalid identity selfServiceUiPaths (${detail}).`);
    }
    const kratosOidcExtraEnv = buildKratosOidcEnvVars(oidcProviders);
    const courier = spec.courier;
    const courierSmtp = courier?.smtp;
    if (courierSmtp && (
      !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(courierSmtp.fromAddress)
      || /[\r\n]/u.test(courierSmtp.fromAddress)
      || (courierSmtp.fromName !== undefined && (courierSmtp.fromName.trim().length === 0 || /[\r\n]/u.test(courierSmtp.fromName)))
    )) {
      throw new Error('PRODUCT_IDENTITY_COURIER_INVALID: invalid identity courier SMTP sender configuration.');
    }
    const recoveryEnabled = courier?.recoveryEnabled ?? false;
    const verificationEnabled = courier?.verificationEnabled ?? false;
    if (!courierSmtp && (recoveryEnabled || verificationEnabled)) {
      throw new Error('PRODUCT_IDENTITY_COURIER_INVALID: identity recovery/verification flows cannot be enabled without courier SMTP.');
    }
    const kratosExtraEnv: readonly Readonly<Record<string, unknown>>[] = [
      ...kratosOidcExtraEnv,
      ...(courierSmtp
        ? [
            {
              name: 'COURIER_SMTP_CONNECTION_URI',
              valueFrom: {
                secretKeyRef: { name: courierSmtp.secretName, key: courierSmtp.connectionUriKey },
              },
            },
          ]
        : []),
    ];
    const kratosConfig = {
      cookies: { domain: browserHostname, path: '/', same_site: 'Lax' },
      session: { cookie: { domain: browserHostname, path: '/', same_site: 'Lax' } },
      ...(courierSmtp
        ? {
            courier: {
              smtp: {
                from_address: courierSmtp.fromAddress,
                ...(courierSmtp.fromName !== undefined ? { from_name: courierSmtp.fromName } : {}),
              },
            },
          }
        : {}),
      // A completed sign-up starts the person's session, as the account session form expects.
      // OIDC provider and SMTP courier credentials are injected strictly via ExternalSecret env vars (never ConfigMaps).
      selfservice: {
        allowed_return_urls: allowedReturnUrls,
        ...(oidcProviders.length > 0
          ? {
              methods: {
                oidc: {
                  enabled: true,
                  config: {
                    base_redirect_uri: `${browserOriginBase}${oidcCallbackBasePath}`,
                  },
                },
              },
            }
          : {}),
        flows: {
          login: { ui_url: `${browserOriginBase}${selfServiceUiPaths.login}` },
          registration: {
            ui_url: `${browserOriginBase}${selfServiceUiPaths.registration}`,
            after: {
              password: { hooks: [{ hook: 'session' }] },
              ...(oidcProviders.length > 0 ? { oidc: { hooks: [{ hook: 'session' }] } } : {}),
            },
          },
          recovery: {
            ui_url: `${browserOriginBase}${selfServiceUiPaths.recovery}`,
            enabled: recoveryEnabled,
          },
          verification: {
            ui_url: `${browserOriginBase}${selfServiceUiPaths.verification}`,
            enabled: verificationEnabled,
          },
          settings: { ui_url: `${browserOriginBase}${selfServiceUiPaths.settings}` },
          error: { ui_url: `${browserOriginBase}${selfServiceUiPaths.error}` },
        },
      },
      log: { level: 'error', leak_sensitive_values: false },
    };
    const kratosConfigHash = sha256Hex(JSON.stringify({
      publicBaseUrl: kratosPublicBaseUrl,
      browserBaseUrl: kratosBrowserBaseUrl,
      identitySchema: spec.identitySchema,
      config: kratosConfig,
      ...(oidcProviders.length > 0 ? { oidcProviders } : {}),
      ...(courier ? { courier } : {}),
    }));
    const primaryValues = {
      // The charts otherwise copy the Deployment selector to migration Jobs without its toleration.
      job: { nodeSelector: { 'kubernetes.io/os': 'linux' } },
    };
    const buildIdentityPlacement = (matchLabels: Readonly<Record<string, string>>) => {
      if (!spec.preferStable) return spec.stablePlacement;
      const preferredEntries = Object.entries(spec.stablePlacement.nodeSelector)
        .filter(([key]) => key !== 'kubernetes.io/os');
      return {
        tolerations: spec.stablePlacement.tolerations,
        nodeSelector: { 'kubernetes.io/os': 'linux' },
        ...(preferredEntries.length > 0
          ? {
              affinity: {
                nodeAffinity: {
                  preferredDuringSchedulingIgnoredDuringExecution: [
                    {
                      weight: 100,
                      preference: {
                        matchExpressions: preferredEntries.map(([key, value]) => ({
                          key,
                          operator: 'In' as const,
                          values: [value],
                        })),
                      },
                    },
                  ],
                },
              },
            }
          : {}),
        topologySpreadConstraints: [
          {
            maxSkew: 1,
            topologyKey: 'kubernetes.io/hostname',
            whenUnsatisfiable: 'ScheduleAnyway',
            labelSelector: { matchLabels },
          },
        ],
      };
    };
    const hydraPlacement = buildIdentityPlacement({
      'app.kubernetes.io/name': 'hydra',
      'app.kubernetes.io/instance': 'identity-hydra',
    });
    const kratosPlacement = buildIdentityPlacement({
      'app.kubernetes.io/name': 'kratos',
      'app.kubernetes.io/instance': 'identity-kratos',
    });
    return oryIdentityStack.factory('direct', { namespace: spec.namespace, plan: input.plan }).toAlchemyResources({
      name: 'identity', namespace: spec.namespace, namespaceOwnership: 'external',
      components: { keto: false, oathkeeper: false },
      hydra: {
        dsn: orySecret(spec.hydraDatabase, 'uri'),
        systemSecret: orySecret(spec.systemSecret, 'value'),
        issuerUrl: issuer,
        loginUrl: `${oauth}/login`,
        consentUrl: `${oauth}/consent`,
        replicaCount: 1,
        resources: oryResources,
        values: {
          ...primaryValues,
          configmap: { hashSumEnabled: true },
          deployment: {
            ...hydraPlacement,
            podMetadata: { annotations: { 'archimancy.com/config-hash': hydraConfigHash } },
          },
          image: { tag: spec.hydraImageTag },
          secret: { enabled: false, nameOverride: spec.hydraCookie, hashSumEnabled: false },
          service: { public: oryServicePort(4444), admin: oryServicePort(4445) },
          hydra: { config: hydraConfig },
        },
      },
      kratos: {
        dsn: orySecret(spec.kratosDatabase, 'uri'),
        secrets: { cookie: orySecret(spec.cookieSecret, 'value'), cipher: orySecret(spec.cipherSecret, 'value') },
        identitySchema: spec.identitySchema,
        publicBaseUrl: kratosPublicBaseUrl,
        browserBaseUrl: kratosBrowserBaseUrl,
        replicaCount: 1,
        resources: oryResources,
        values: {
          ...primaryValues,
          configmap: { hashSumEnabled: true },
          deployment: {
            ...kratosPlacement,
            ...(courierSmtp
              ? {
                  annotations: {
                    'reloader.stakater.com/auto': 'true',
                  },
                }
              : {}),
            podMetadata: { annotations: { 'archimancy.com/config-hash': kratosConfigHash } },
            ...(courierSmtp ? { extraArgs: ['--watch-courier'] } : {}),
            ...(kratosExtraEnv.length > 0 ? { extraEnv: [...kratosExtraEnv] } : {}),
          },
          image: { tag: spec.kratosImageTag },
          secret: { enabled: false, hashSumEnabled: false },
          service: { public: oryServicePort(4433), admin: oryServicePort(4434), courier: { enabled: false } },
          courier: { enabled: false },
          kratos: { config: kratosConfig },
        },
      },
      maester: {
        hydra: { enabled: spec.hydraMaesterApiHost !== undefined, singleNamespaceMode: true },
        ...(spec.hydraMaesterApiHost ? { hydraValues: {
          adminService: { name: 'identity-hydra-admin' },
          deployment: { resources: maesterResources, podMetadata: { labels: { [maesterLabel]: 'hydra-maester' } }, extraEnv: [
            { name: 'KUBERNETES_SERVICE_HOST', value: spec.hydraMaesterApiHost },
            { name: 'KUBERNETES_SERVICE_PORT', value: '443' },
          ] },
        } } : {}),
      },
    });
  },
};

const IdentityClientsSpec = type({
  namespace: 'string',
  audience: 'string',
  clients: type({
    clientId: 'string',
    scopes: 'string[] > 0',
    'secretStore?': "'secrets-manager' | 'ssm-parameter-store'",
    'secretKey?': 'string',
  }).array(),
});

/** The identity Helm release makes Hydra Maester and its CRD ready before these objects are applied. */
export const eksProductIdentityClientsComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(IdentityClientsSpec, input.spec, input.resourceId);
    return renderDirect(input, 'ProductIdentityClients', () => {
      for (const { clientId, scopes, secretStore, secretKey } of spec.clients) {
        const secretSource = secretStore || secretKey
          ? {
              ...(secretStore ? { store: secretStore } : {}),
              ...(secretKey ? { key: input.output(secretKey) } : {}),
            }
          : undefined;
        oauth2Client({ id: `machineClient${clientId.slice('machine-'.length)}`, name: clientId, namespace: spec.namespace, spec: {
          secretName: clientId, grantTypes: ['client_credentials'], scopeArray: scopes,
          audience: [spec.audience], tokenEndpointAuthMethod: 'client_secret_basic', deletionPolicy: 'delete',
          tokenLifespans: { client_credentials_grant_access_token_lifespan: '5m' },
          ...(secretSource ? { metadata: { archimancySecretSource: secretSource } } : {}),
        } });
      }
    });
  },
};

const IdentityRoutesSpec = type({
  namespace: 'string',
  hostname: 'string',
  'extraHostnames?': 'string[]',
  gatewayNamespace: 'string',
  kratosPrefix: 'string',
  /** Clean public path prefix for OIDC callbacks (defaults to `'/auth'`). */
  'oidcCallbackBasePath?': 'string',
  /**
   * Configured OIDC providers. The public callback rewrite rule is emitted only
   * when at least one provider is configured so deployments without federated
   * login do not expose an unused callback route.
   */
  'oidcProviders?': OidcProviderSpec.array(),
});

/** Only provider public ports attach to the shared internal Gateway. */
export const eksProductIdentityRoutesComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(IdentityRoutesSpec, input.spec, input.resourceId);
    const hostnames = [...new Set([spec.hostname, ...(spec.extraHostnames ?? [])])];
    const oidcCallbackBasePath = normalizeOidcCallbackBasePath(spec.oidcCallbackBasePath);
    const oidcProviders = spec.oidcProviders ?? [];
    const oidcCallbackPath = `${oidcCallbackBasePath}/self-service/methods/oidc/callback`;
    return renderDirect(input, 'ProductIdentityRoutes', () => {
      httpRoute({
        id: 'identityPublicRoutes',
        name: 'identity-public',
        namespace: spec.namespace,
        spec: {
          parentRefs: [{ name: 'internal', namespace: spec.gatewayNamespace, sectionName: 'https' }],
          hostnames,
          rules: [
            ...(oidcProviders.length > 0
              ? [{
                  matches: [{ path: { type: 'PathPrefix' as const, value: oidcCallbackPath } }],
                  filters: [
                    { type: 'URLRewrite' as const, urlRewrite: { path: { type: 'ReplacePrefixMatch' as const, replacePrefixMatch: '/self-service/methods/oidc/callback' } } },
                    { type: 'ResponseHeaderModifier' as const, responseHeaderModifier: { set: [{ name: 'cache-control', value: 'no-store' }] } },
                  ],
                  backendRefs: [{ name: 'identity-kratos-public', port: 4433 }],
                }]
              : []),
            {
              matches: [{ path: { type: 'PathPrefix', value: spec.kratosPrefix } }],
              filters: [
                { type: 'URLRewrite', urlRewrite: { path: { type: 'ReplacePrefixMatch', replacePrefixMatch: '/' } } },
                { type: 'ResponseHeaderModifier', responseHeaderModifier: { set: [{ name: 'cache-control', value: 'no-store' }] } },
              ],
              backendRefs: [{ name: 'identity-kratos-public', port: 4433 }],
            }, {
              matches: [
                { path: { type: 'PathPrefix', value: '/oauth2' } },
                ...['/.well-known/openid-configuration', '/.well-known/oauth-authorization-server', '/.well-known/jwks.json', '/userinfo']
                  .map(value => ({ path: { type: 'Exact' as const, value } })),
              ],
              backendRefs: [{ name: 'identity-hydra-public', port: 4444 }],
            },
          ],
        },
      });
    });
  },
};

const DatabaseSetupSpec = type({
  namespace: 'string',
  phase: "'roles' | 'grants'",
  image: 'string > 0',
  'migrationRevision?': /^sha256:[a-f0-9]{64}$/u,
  databases: type({
    id: 'string',
    host: 'string',
    port: 'number.integer > 0',
    database: /^[a-z_][a-z0-9_]{0,62}$/,
    provisionerSecret: 'string',
    /** The psql script this phase runs: the framework's role sync or grant script, rendered by the deployment. */
    script: 'string > 0',
    /** Environment variables the role sync reads each workload role's password from, and the Secret holding it. */
    passwords: type({ environment: /^[A-Z_][A-Z0-9_]*$/, secret: 'string' }).array(),
  }).array().atLeastLength(1),
});

// Runs as the PostgreSQL image's user, under the namespace's restricted pod security.
const setupUser = 26;
const restricted = { runAsNonRoot: true, allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } };

/**
 * One phase of a product database's workload role setup, as that database's provisioner role (never a superuser):
 * `roles` creates, updates and drops the workload login roles before migrations, `grants` grants each its exact
 * tables after them. One Job per database runs `psql` on the framework's script from a ConfigMap; passwords reach
 * psql only as environment variables from the workload roles' own Secrets. A Job's name carries a digest of its
 * inputs, so a changed script runs as a new Job.
 */
export const eksProductDatabaseSetupComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(DatabaseSetupSpec, input.spec, input.resourceId);
    return renderDirect(input, spec.phase === 'roles' ? 'ProductDatabaseRoles' : 'ProductDatabaseGrants', () => {
      for (const [index, database] of spec.databases.entries()) {
        const revision = spec.migrationRevision ? [spec.migrationRevision] : [];
        const name = `db-${spec.phase}-${database.id}-${sha256Hex(JSON.stringify([spec.image, database, ...revision])).slice(0, 8)}`;
        const script = configMap({
          id: `databaseSetupScript${index}`,
          metadata: { name, namespace: spec.namespace },
          data: { 'setup.sql': database.script },
        });
        const fromSecret = (environment: string, secret: string, key: string) => ({ name: environment, valueFrom: { secretKeyRef: { name: secret, key } } });
        job({
          id: `databaseSetupJob${index}`,
          metadata: { name, namespace: spec.namespace, labels: { 'archimancy.com/database': database.id, 'archimancy.com/setup': spec.phase } },
          spec: {
            backoffLimit: 6,
            activeDeadlineSeconds: 900,
            template: {
              spec: {
                restartPolicy: 'Never',
                automountServiceAccountToken: false,
                securityContext: { runAsUser: setupUser, runAsGroup: setupUser, fsGroup: setupUser, seccompProfile: { type: 'RuntimeDefault' } },
                volumes: [{ name: 'script', configMap: { name } }],
                containers: [{
                  name: 'psql',
                  image: spec.image,
                  command: ['psql', '-X', '-v', 'ON_ERROR_STOP=1', '-f', '/setup/setup.sql'],
                  env: [
                    { name: 'PGHOST', value: database.host },
                    { name: 'PGPORT', value: String(database.port) },
                    { name: 'PGDATABASE', value: database.database },
                    { name: 'PGSSLMODE', value: 'require' },
                    fromSecret('PGUSER', database.provisionerSecret, 'username'),
                    fromSecret('PGPASSWORD', database.provisionerSecret, 'password'),
                    ...database.passwords.map(({ environment, secret }) => fromSecret(environment, secret, 'password')),
                  ],
                  securityContext: restricted,
                  volumeMounts: [{ name: 'script', mountPath: '/setup', readOnly: true }],
                }],
              },
            },
          },
        } as never).dependsOn(script);
      }
    });
  },
};

const SetupJobsSpec = type({
  namespace: 'string',
  jobs: type({
    id: 'string',
    /** A pinned image reference, a deployment artifact by its logical reference (before binding), or its bound output. */
    image: type({ reference: 'string > 0' }).or({ artifact: 'string > 0' }).or({ output: 'string > 0', identity: 'string > 0' }),
    command: 'string[] > 0',
    args: 'string[]',
    env: type({ name: /^[A-Za-z_][A-Za-z0-9_]*$/, value: 'string' }).array(),
    /** Environment variables read from a Secret key; the value never appears in the plan. */
    secretEnv: type({ name: /^[A-Za-z_][A-Za-z0-9_]*$/, secret: 'string > 0', key: 'string > 0' }).array(),
    revision: 'string',
    timeoutSeconds: '60 <= number.integer <= 3600',
    backoffLimit: '0 <= number.integer <= 10',
    cpu: 'string',
    memory: 'string',
  }).array().atLeastLength(1),
});

/**
 * The product's once-per-deploy setup Jobs, run after its workloads have rolled out. Each job gets its own
 * ServiceAccount (no token mounted, no Role: the job needs no Kubernetes API), a restricted pod, the declared
 * command, and environment variables that name Secret keys, never values. The Job is named from a digest of its
 * spec and declared revision, so a changed spec or revision runs as a new Job and an unchanged one is left alone.
 */
export const eksProductSetupJobsComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(SetupJobsSpec, input.spec, input.resourceId);
    return renderDirect(input, 'ProductSetupJobs', () => {
      for (const [index, setup] of spec.jobs.entries()) {
        const image = 'reference' in setup.image ? setup.image.reference : 'artifact' in setup.image ? `artifact:${setup.image.artifact}` : setup.image.output;
        const identity = 'reference' in setup.image ? setup.image.reference : 'artifact' in setup.image ? `artifact:${setup.image.artifact}` : `artifact:${setup.image.identity}`;
        const { image: _declared, ...rest } = setup;
        const name = `setup-${setup.id}-${sha256Hex(JSON.stringify([identity, rest])).slice(0, 8)}`;
        const account = serviceAccount({ id: `setupServiceAccount${index}`, metadata: { name: `setup-${setup.id}`, namespace: spec.namespace } });
        const resources = { requests: { cpu: setup.cpu, memory: setup.memory }, limits: { cpu: setup.cpu, memory: setup.memory } };
        job({
          id: `setupJob${index}`,
          metadata: { name, namespace: spec.namespace, labels: { 'archimancy.com/setup-job': setup.id } },
          spec: {
            backoffLimit: setup.backoffLimit,
            activeDeadlineSeconds: setup.timeoutSeconds,
            template: {
              metadata: { labels: { 'archimancy.com/setup-job': setup.id } },
              spec: {
                restartPolicy: 'Never',
                serviceAccountName: `setup-${setup.id}`,
                automountServiceAccountToken: false,
                securityContext: { runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' } },
                containers: [{
                  name: 'setup',
                  image: 'output' in setup.image ? input.output(image) : image,
                  command: [...setup.command],
                  ...(setup.args.length > 0 ? { args: [...setup.args] } : {}),
                  env: [
                    ...setup.env.map(({ name: variable, value }) => ({ name: variable, value })),
                    ...setup.secretEnv.map(({ name: variable, secret, key }) => ({ name: variable, valueFrom: { secretKeyRef: { name: secret, key } } })),
                  ],
                  resources,
                  securityContext: restricted,
                }],
              },
            },
          },
        } as never).dependsOn(account);
      }
    });
  },
};

const ResilienceSpec = type({
  namespace: 'string',
  podDisruptionBudgets: type({
    workload: 'string',
    'minAvailable?': 'number.integer >= 0 | string',
    'maxUnavailable?': 'number.integer >= 0 | string',
    selectorLabels: 'Record<string, string>',
  }).array(),
});

const PodDisruptionBudgetResourceSpec = type({ '[string]': 'unknown' });

/**
 * Emits `policy/v1` `PodDisruptionBudget` resources for product workloads opting into
 * declarative disruption protection.
 */
export const eksProductResilienceComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(ResilienceSpec, input.spec, input.resourceId);
    return renderDirect(input, 'ProductResilience', () => {
      for (const entry of spec.podDisruptionBudgets) {
        const resourceId = `pdb${entry.workload.replace(/[^a-zA-Z0-9]+/gu, '')}`;
        customResource(
          { apiVersion: 'policy/v1', kind: 'PodDisruptionBudget', spec: PodDisruptionBudgetResourceSpec },
          {
            id: resourceId,
            metadata: { name: `${entry.workload}-pdb`, namespace: spec.namespace },
            spec: {
              ...(entry.minAvailable !== undefined ? { minAvailable: entry.minAvailable } : {}),
              ...(entry.maxUnavailable !== undefined ? { maxUnavailable: entry.maxUnavailable } : {}),
              selector: { matchLabels: entry.selectorLabels },
            },
          },
        );
      }
    });
  },
};

const PublicIngressSpec = type({
  namespace: 'string',
  name: 'string',
  'mode?': "'alb' | 'gateway'",
  'gatewayName?': 'string',
  'gatewayNamespace?': 'string',
  'gatewaySectionName?': 'string',
  hosts: 'string[] > 0',
  'certificateArn?': 'string',
  'scheme?': "'internet-facing' | 'internal'",
  'ingressClassName?': 'string',
  serviceName: 'string',
  'servicePort?': 'number.integer > 0',
  targetPort: 'number.integer > 0',
  'healthCheckPath?': 'string',
  'sslRedirect?': 'boolean',
  'subnets?': 'string[]',
  'loadBalancerName?': 'string',
  /** When true, wait until the primary Ingress publishes `status.loadBalancer.ingress[].hostname`. */
  'waitForLoadBalancer?': 'boolean',
  /**
   * Optional product identity routing configuration. In `'alb'` mode emits
   * companion ALB Ingresses sharing `alb.ingress.kubernetes.io/group.name`;
   * in `'gateway'` mode emits companion Gateway API `HTTPRoute` resources with
   * `URLRewrite` filters targeting the shared public Envoy Gateway.
   */
  'identity?': {
    kratosPrefix: 'string',
    'oidcCallbackBasePath?': 'string',
    'hasOidcProviders?': 'boolean',
  },
  /** Optional companion routes sharing the ALB IngressGroup or targeting the shared public Gateway. */
  'routes?': type({
    name: 'string',
    paths: type({
      path: 'string',
      'pathType?': "'Prefix' | 'Exact'",
    }).array().atLeastLength(1),
    serviceName: 'string',
    'servicePort?': 'number.integer > 0',
    targetPort: 'number.integer > 0',
    'order?': 'number.integer > 0',
    'healthCheckPath?': 'string',
    'healthCheckSuccessCodes?': 'string',
  }).array(),
});

const IngressResourceSpec = type({ '[string]': 'unknown' });
const HttpRouteResourceSpec = type({ '[string]': 'unknown' });

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/**
 * Emits either AWS Load Balancer Controller `networking.k8s.io/v1` `Ingress`
 * resources (`mode: 'alb'`, default) or Gateway API `gateway.networking.k8s.io/v1`
 * `HTTPRoute` resources (`mode: 'gateway'`) routing declared public hosts to the
 * product's primary Service (and optional Kratos/OIDC, Hydra, and companion
 * backends) while preserving client `Host` and `X-Forwarded-*` headers.
 */
export const eksProductPublicIngressComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(PublicIngressSpec, input.spec, input.resourceId);
    const mode = spec.mode ?? 'alb';
    const identity = spec.identity;
    const routes = spec.routes ?? [];
    const normalizedKratosPrefix = identity?.kratosPrefix.replace(/\/+$/u, '');
    if (identity && !normalizedKratosPrefix?.startsWith('/')) {
      throw new Error(`Product composition ${input.resourceId} identity.kratosPrefix must be a non-root path starting with "/".`);
    }
    if (mode === 'gateway') {
      if (!spec.gatewayNamespace) {
        throw new Error(`Product composition ${input.resourceId} mode "gateway" requires gatewayNamespace.`);
      }
      const parentRef = {
        group: 'gateway.networking.k8s.io',
        kind: 'Gateway',
        name: spec.gatewayName ?? 'public',
        namespace: spec.gatewayNamespace,
        ...(spec.gatewaySectionName ? { sectionName: spec.gatewaySectionName } : {}),
      };
      return renderDirect(input, 'ProductPublicIngress', () => {
        if (identity && normalizedKratosPrefix) {
          const hasOidc = identity.hasOidcProviders === true;
          const oidcCallbackBasePath = normalizeOidcCallbackBasePath(identity.oidcCallbackBasePath);
          const oidcCallbackPath = `${oidcCallbackBasePath}/self-service/methods/oidc/callback`;
          customResource(
            { apiVersion: 'gateway.networking.k8s.io/v1', kind: 'HTTPRoute', spec: HttpRouteResourceSpec },
            {
              id: 'productPublicGatewayIdentityKratos',
              metadata: {
                name: `${spec.name}-identity-kratos`,
                namespace: spec.namespace,
              },
              spec: {
                parentRefs: [parentRef],
                hostnames: [...spec.hosts],
                rules: [
                  ...(hasOidc ? [{
                    matches: [{ path: { type: 'PathPrefix', value: oidcCallbackPath } }],
                    filters: [
                      {
                        type: 'URLRewrite',
                        urlRewrite: {
                          path: {
                            type: 'ReplacePrefixMatch',
                            replacePrefixMatch: '/self-service/methods/oidc/callback',
                          },
                        },
                      },
                      {
                        type: 'ResponseHeaderModifier',
                        responseHeaderModifier: {
                          set: [{ name: 'cache-control', value: 'no-store' }],
                        },
                      },
                    ],
                    backendRefs: [{ name: 'identity-kratos-public', port: 4433 }],
                  }] : []),
                  {
                    matches: [{ path: { type: 'PathPrefix', value: normalizedKratosPrefix } }],
                    filters: [
                      {
                        type: 'URLRewrite',
                        urlRewrite: {
                          path: {
                            type: 'ReplacePrefixMatch',
                            replacePrefixMatch: '/',
                          },
                        },
                      },
                      {
                        type: 'ResponseHeaderModifier',
                        responseHeaderModifier: {
                          set: [{ name: 'cache-control', value: 'no-store' }],
                        },
                      },
                    ],
                    backendRefs: [{ name: 'identity-kratos-public', port: 4433 }],
                  },
                ],
              },
            },
          );
          customResource(
            { apiVersion: 'gateway.networking.k8s.io/v1', kind: 'HTTPRoute', spec: HttpRouteResourceSpec },
            {
              id: 'productPublicGatewayIdentityHydra',
              metadata: {
                name: `${spec.name}-identity-hydra`,
                namespace: spec.namespace,
              },
              spec: {
                parentRefs: [parentRef],
                hostnames: [...spec.hosts],
                rules: [{
                  matches: [
                    { path: { type: 'PathPrefix', value: '/oauth2' } },
                    ...['/.well-known/openid-configuration', '/.well-known/oauth-authorization-server', '/.well-known/jwks.json', '/userinfo']
                      .map((value) => ({ path: { type: 'Exact', value } })),
                  ],
                  backendRefs: [{ name: 'identity-hydra-public', port: 4444 }],
                }],
              },
            },
          );
        }
        if (routes.length > 0) {
          const seenNames = new Set<string>(['identity-kratos', 'identity-hydra']);
          for (const route of routes) {
            if (seenNames.has(route.name)) {
              throw new Error(`Product composition ${input.resourceId} route name "${route.name}" is reserved or duplicated.`);
            }
            seenNames.add(route.name);
            const suffix = `${route.name.replace(/[^a-zA-Z0-9]+/gu, '')}${sha256Hex(route.name).slice(0, 8)}`;
            customResource(
              { apiVersion: 'gateway.networking.k8s.io/v1', kind: 'HTTPRoute', spec: HttpRouteResourceSpec },
              {
                id: `productPublicGatewayRoute${suffix}`,
                metadata: {
                  name: `${spec.name}-${route.name}`,
                  namespace: spec.namespace,
                },
                spec: {
                  parentRefs: [parentRef],
                  hostnames: [...spec.hosts],
                  rules: [{
                    matches: route.paths.map((entry) => ({
                      path: {
                        type: entry.pathType === 'Exact' ? 'Exact' : 'PathPrefix',
                        value: entry.path,
                      },
                    })),
                    backendRefs: [{
                      name: route.serviceName,
                      port: route.servicePort ?? route.targetPort,
                    }],
                  }],
                },
              },
            );
          }
        }
        customResource(
          { apiVersion: 'gateway.networking.k8s.io/v1', kind: 'HTTPRoute', spec: HttpRouteResourceSpec },
          {
            id: 'productPublicGatewayRoute',
            metadata: {
              name: spec.name,
              namespace: spec.namespace,
            },
            spec: {
              parentRefs: [parentRef],
              hostnames: [...spec.hosts],
              rules: [{
                matches: [{ path: { type: 'PathPrefix', value: '/' } }],
                backendRefs: [{
                  name: spec.serviceName,
                  port: spec.servicePort ?? spec.targetPort,
                }],
              }],
            },
          },
        );
      });
    }
    if (!spec.certificateArn || !spec.scheme || !spec.ingressClassName || !spec.healthCheckPath || spec.sslRedirect === undefined) {
      throw new Error(`Product composition ${input.resourceId} mode "alb" requires certificateArn, scheme, ingressClassName, healthCheckPath, and sslRedirect.`);
    }
    const listenPorts = spec.sslRedirect ? '[{"HTTP":80},{"HTTPS":443}]' : '[{"HTTPS":443}]';
    const sharedAnnotations: Record<string, string> = {
      'alb.ingress.kubernetes.io/scheme': spec.scheme,
      'alb.ingress.kubernetes.io/target-type': 'ip',
      'alb.ingress.kubernetes.io/certificate-arn': spec.certificateArn,
      'alb.ingress.kubernetes.io/listen-ports': listenPorts,
      ...(spec.sslRedirect ? { 'alb.ingress.kubernetes.io/ssl-redirect': '443' } : {}),
      ...(spec.subnets?.length ? { 'alb.ingress.kubernetes.io/subnets': spec.subnets.join(',') } : {}),
      ...(spec.loadBalancerName ? { 'alb.ingress.kubernetes.io/load-balancer-name': spec.loadBalancerName } : {}),
    };
    const usesGroup = Boolean(identity) || routes.length > 0;
    const groupAnnotations: Record<string, string> = usesGroup
      ? { 'alb.ingress.kubernetes.io/group.name': spec.name }
      : {};
    const annotations: Record<string, string> = {
      ...sharedAnnotations,
      ...groupAnnotations,
      ...(usesGroup ? { 'alb.ingress.kubernetes.io/group.order': '100' } : {}),
      'alb.ingress.kubernetes.io/healthcheck-path': spec.healthCheckPath,
    };
    return renderDirect(input, 'ProductPublicIngress', () => {
      if (identity && normalizedKratosPrefix) {
        const hasOidc = identity.hasOidcProviders === true;
        const oidcCallbackBasePath = normalizeOidcCallbackBasePath(identity.oidcCallbackBasePath);
        const oidcCallbackPath = `${oidcCallbackBasePath}/self-service/methods/oidc/callback`;
        const escapedKratosPrefix = escapeRegexLiteral(normalizedKratosPrefix);
        const escapedOidcCallbackPath = escapeRegexLiteral(oidcCallbackPath);
        const kratosActionAnnotations: Record<string, string> = {
          ...sharedAnnotations,
          ...groupAnnotations,
          'alb.ingress.kubernetes.io/group.order': '10',
          'alb.ingress.kubernetes.io/healthcheck-path': '/health/ready',
          'alb.ingress.kubernetes.io/actions.kratos-public': JSON.stringify({
            type: 'forward',
            forwardConfig: {
              targetGroups: [{ serviceName: 'identity-kratos-public', servicePort: 4433 }],
            },
          }),
          'alb.ingress.kubernetes.io/transforms.kratos-public': JSON.stringify([
            {
              type: 'url-rewrite',
              urlRewriteConfig: {
                rewrites: [
                  { regex: `^${escapedKratosPrefix}(?:/|$)(.*)$`, replace: '/$1' },
                ],
              },
            },
          ]),
          ...(hasOidc ? {
            'alb.ingress.kubernetes.io/actions.kratos-oidc-callback': JSON.stringify({
              type: 'forward',
              forwardConfig: {
                targetGroups: [{ serviceName: 'identity-kratos-public', servicePort: 4433 }],
              },
            }),
            'alb.ingress.kubernetes.io/transforms.kratos-oidc-callback': JSON.stringify([
              {
                type: 'url-rewrite',
                urlRewriteConfig: {
                  rewrites: [
                    { regex: `^${escapedOidcCallbackPath}(?:/|$)(.*)$`, replace: '/self-service/methods/oidc/callback/$1' },
                  ],
                },
              },
            ]),
          } : {}),
        };
        customResource(
          { apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', spec: IngressResourceSpec },
          {
            id: 'productPublicIngressIdentityKratos',
            metadata: {
              name: `${spec.name}-identity-kratos`,
              namespace: spec.namespace,
              annotations: kratosActionAnnotations,
            },
            spec: {
              ingressClassName: spec.ingressClassName,
              rules: spec.hosts.map((host) => ({
                host,
                http: {
                  paths: [
                    ...(hasOidc ? [{
                      path: oidcCallbackPath,
                      pathType: 'Prefix',
                      backend: {
                        service: {
                          name: 'kratos-oidc-callback',
                          port: { name: 'use-annotation' },
                        },
                      },
                    }] : []),
                    {
                      path: normalizedKratosPrefix,
                      pathType: 'Prefix',
                      backend: {
                        service: {
                          name: 'kratos-public',
                          port: { name: 'use-annotation' },
                        },
                      },
                    },
                  ],
                },
              })),
            },
          },
        );
        customResource(
          { apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', spec: IngressResourceSpec },
          {
            id: 'productPublicIngressIdentityHydra',
            metadata: {
              name: `${spec.name}-identity-hydra`,
              namespace: spec.namespace,
              annotations: {
                ...sharedAnnotations,
                ...groupAnnotations,
                'alb.ingress.kubernetes.io/group.order': '20',
                'alb.ingress.kubernetes.io/healthcheck-path': '/health/ready',
              },
            },
            spec: {
              ingressClassName: spec.ingressClassName,
              rules: spec.hosts.map((host) => ({
                host,
                http: {
                  paths: [
                    {
                      path: '/oauth2',
                      pathType: 'Prefix',
                      backend: {
                        service: {
                          name: 'identity-hydra-public',
                          port: { number: 4444 },
                        },
                      },
                    },
                    ...['/.well-known/openid-configuration', '/.well-known/oauth-authorization-server', '/.well-known/jwks.json', '/userinfo']
                      .map((path) => ({
                        path,
                        pathType: 'Exact',
                        backend: {
                          service: {
                            name: 'identity-hydra-public',
                            port: { number: 4444 },
                          },
                        },
                      })),
                  ],
                },
              })),
            },
          },
        );
      }
      if (routes.length > 0) {
        const seenNames = new Set<string>(['identity-kratos', 'identity-hydra']);
        const usedOrders = new Set<number>([10, 20, 100]);
        for (const route of routes) {
          if (seenNames.has(route.name)) {
            throw new Error(`Product composition ${input.resourceId} route name "${route.name}" is reserved or duplicated.`);
          }
          seenNames.add(route.name);
          if (route.order !== undefined) {
            if (!Number.isInteger(route.order) || route.order < 1 || route.order > 99 || usedOrders.has(route.order)) {
              throw new Error(`Product composition ${input.resourceId} route "${route.name}" order ${route.order} must be a unique integer between 1 and 99 (10 and 20 are reserved).`);
            }
            usedOrders.add(route.order);
          }
        }
        let nextDefaultOrder = 30;
        for (const route of routes) {
          let order = route.order;
          if (order === undefined) {
            while (usedOrders.has(nextDefaultOrder)) nextDefaultOrder += 1;
            if (nextDefaultOrder >= 100) {
              throw new Error(`Product composition ${input.resourceId} route "${route.name}" could not be assigned an order between 1 and 99.`);
            }
            order = nextDefaultOrder;
            usedOrders.add(order);
            nextDefaultOrder += 1;
          }
          const suffix = `${route.name.replace(/[^a-zA-Z0-9]+/gu, '')}${sha256Hex(route.name).slice(0, 8)}`;
          customResource(
            { apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', spec: IngressResourceSpec },
            {
              id: `productPublicIngressRoute${suffix}`,
              metadata: {
                name: `${spec.name}-${route.name}`,
                namespace: spec.namespace,
                annotations: {
                  ...sharedAnnotations,
                  ...groupAnnotations,
                  'alb.ingress.kubernetes.io/group.order': String(order),
                  'alb.ingress.kubernetes.io/healthcheck-path': route.healthCheckPath ?? '/ready',
                  ...(route.healthCheckSuccessCodes !== undefined
                    ? { 'alb.ingress.kubernetes.io/success-codes': route.healthCheckSuccessCodes }
                    : {}),
                },
              },
              spec: {
                ingressClassName: spec.ingressClassName,
                rules: spec.hosts.map((host) => ({
                  host,
                  http: {
                    paths: route.paths.map((entry) => ({
                      path: entry.path,
                      pathType: entry.pathType ?? 'Prefix',
                      backend: {
                        service: {
                          name: route.serviceName,
                          port: { number: route.servicePort ?? route.targetPort },
                        },
                      },
                    })),
                  },
                })),
              },
            },
          );
        }
      }
      const primaryIngress = customResource(
        { apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', spec: IngressResourceSpec },
        {
          id: 'productPublicIngress',
          metadata: {
            name: spec.name,
            namespace: spec.namespace,
            annotations,
          },
          spec: {
            ingressClassName: spec.ingressClassName,
            rules: spec.hosts.map((host) => ({
              host,
              http: {
                paths: [{
                  path: '/',
                  pathType: 'Prefix',
                  backend: {
                    service: {
                      name: spec.serviceName,
                      port: { number: spec.servicePort ?? spec.targetPort },
                    },
                  },
                }],
              },
            })),
          },
        },
      );
      if (spec.waitForLoadBalancer === true) {
        primaryIngress.withReadinessEvaluator(ingressLoadBalancerHostnameReadinessEvaluator());
      }
    });
  },
};

const SatelliteBrokerRoutesSpec = type({
  namespace: 'string',
  routes: type({
    name: 'string',
    hostname: 'string',
    serviceName: 'string',
    brokerPort: 'number.integer > 0',
    gatewayName: 'string',
    gatewayNamespace: 'string',
    'gatewaySectionName?': 'string',
    podSelectorLabels: 'Record<string, string>',
  }).array(),
});

const TlsRouteResourceSpec = type({ '[string]': 'unknown' });

/**
 * Emits Gateway API `TLSRoute` (`v1alpha2`) passthrough routes and scoped
 * ingress `NetworkPolicy` objects for satellite hub broker TLS ports.
 */
export const eksProductSatelliteBrokerRoutesComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(SatelliteBrokerRoutesSpec, input.spec, input.resourceId);
    return renderDirect(input, 'ProductSatelliteBrokerRoutes', () => {
      for (const route of spec.routes) {
        const suffix = route.name.replace(/[^a-zA-Z0-9]+/gu, '');
        customResource(
          { apiVersion: 'gateway.networking.k8s.io/v1alpha2', kind: 'TLSRoute', spec: TlsRouteResourceSpec },
          {
            id: `satelliteBrokerTlsRoute${suffix}`,
            metadata: { name: `${route.name}-broker`, namespace: spec.namespace },
            spec: {
              parentRefs: [{
                group: 'gateway.networking.k8s.io',
                kind: 'Gateway',
                name: route.gatewayName,
                namespace: route.gatewayNamespace,
                ...(route.gatewaySectionName ? { sectionName: route.gatewaySectionName } : {}),
              }],
              hostnames: [route.hostname],
              rules: [{
                backendRefs: [{
                  kind: 'Service',
                  name: route.serviceName,
                  port: route.brokerPort,
                }],
              }],
            },
          },
        );
        networkPolicy({
          id: `satelliteBrokerIngressPolicy${suffix}`,
          metadata: { name: `allow-satellite-broker-${route.name}`, namespace: spec.namespace },
          spec: {
            podSelector: { matchLabels: route.podSelectorLabels },
            policyTypes: ['Ingress'],
            ingress: [{
              from: [{
                namespaceSelector: namespaceSelector(route.gatewayNamespace),
              }],
              ports: [{ protocol: 'TCP', port: route.brokerPort }],
            }],
          },
        } as never);
      }
    });
  },
};

const SatelliteHttpRoutesSpec = type({
  namespace: 'string',
  routes: type({
    name: 'string',
    hostname: 'string',
    pathPrefixes: type('string').array().atLeastLength(1),
    serviceName: 'string',
    httpPort: 'number.integer > 0',
    gatewayName: 'string',
    gatewayNamespace: 'string',
    gatewaySectionName: 'string',
    podSelectorLabels: 'Record<string, string>',
  }).array(),
});

/**
 * Emits path-scoped Gateway API `HTTPRoute` (`v1`) objects and Envoy
 * proxy-scoped ingress `NetworkPolicy` objects for explicit public satellite
 * HTTP subpaths without exposing `/` or `/v1/internal/*`.
 */
export const eksProductSatelliteHttpRoutesComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(SatelliteHttpRoutesSpec, input.spec, input.resourceId);
    return renderDirect(input, 'ProductSatelliteHttpRoutes', () => {
      for (const route of spec.routes) {
        const suffix = route.name.replace(/[^a-zA-Z0-9]+/gu, '');
        customResource(
          { apiVersion: 'gateway.networking.k8s.io/v1', kind: 'HTTPRoute', spec: HttpRouteResourceSpec },
          {
            id: `satelliteHttpRoute${suffix}`,
            metadata: { name: `${route.name}-http`, namespace: spec.namespace },
            spec: {
              parentRefs: [{
                group: 'gateway.networking.k8s.io',
                kind: 'Gateway',
                name: route.gatewayName,
                namespace: route.gatewayNamespace,
                sectionName: route.gatewaySectionName,
              }],
              hostnames: [route.hostname],
              rules: [{
                matches: route.pathPrefixes.map((value) => ({
                  path: { type: 'PathPrefix', value },
                })),
                backendRefs: [{
                  kind: 'Service',
                  name: route.serviceName,
                  port: route.httpPort,
                }],
              }],
            },
          },
        );
        networkPolicy({
          id: `satelliteHttpIngressPolicy${suffix}`,
          metadata: { name: `allow-satellite-http-${route.name}`, namespace: spec.namespace },
          spec: {
            podSelector: { matchLabels: route.podSelectorLabels },
            policyTypes: ['Ingress'],
            ingress: [{
              from: [{
                namespaceSelector: namespaceSelector(route.gatewayNamespace),
                podSelector: {
                  matchLabels: {
                    'app.kubernetes.io/component': 'proxy',
                    'gateway.envoyproxy.io/owning-gateway-name': route.gatewayName,
                    'gateway.envoyproxy.io/owning-gateway-namespace': route.gatewayNamespace,
                  },
                },
              }],
              ports: [{ protocol: 'TCP', port: route.httpPort }],
            }],
          },
        } as never);
      }
    });
  },
};

const JobRuntimeSpec = type({
  namespace: 'string',
  name: 'string',
  serviceAccountName: 'string',
  jobServiceAccountName: 'string',
  image: 'string',
  'ttlSecondsAfterFinished?': 'number.integer >= 0',
  rbacRules: type({
    apiGroups: 'string[]',
    resources: 'string[]',
    verbs: 'string[]',
  }).array(),
});

/**
 * Least-privilege namespaced submitter ServiceAccount, unprivileged tokenless
 * worker pod ServiceAccount (`automountServiceAccountToken: false`), Role, and
 * RoleBinding (binding only the submitter ServiceAccount) for
 * `JobRuntime.kubernetes` finite batch jobs.
 */
export const eksProductJobRuntimeComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(JobRuntimeSpec, input.spec, input.resourceId);
    if (spec.jobServiceAccountName === spec.serviceAccountName) {
      throw new Error(`Product composition ${input.resourceId} jobServiceAccountName must differ from submitter serviceAccountName.`);
    }
    const labels = {
      'app.kubernetes.io/name': spec.name,
      'app.kubernetes.io/component': 'job-runtime',
      'app.kubernetes.io/managed-by': 'archimancy',
    };
    return renderDirect(input, 'ProductJobRuntime', () => {
      serviceAccount({
        id: 'jobRuntimeServiceAccount',
        metadata: { name: spec.serviceAccountName, namespace: spec.namespace, labels },
      });
      serviceAccount({
        id: 'jobRuntimeWorkerServiceAccount',
        metadata: { name: spec.jobServiceAccountName, namespace: spec.namespace, labels },
        automountServiceAccountToken: false,
      });
      role({
        id: 'jobRuntimeRole',
        metadata: {
          name: spec.name,
          namespace: spec.namespace,
          labels,
          annotations: { 'archimancy.com/job-runtime-image': spec.image },
        },
        rules: spec.rbacRules.map((rule) => ({
          apiGroups: [...rule.apiGroups],
          resources: [...rule.resources],
          verbs: [...rule.verbs],
        })),
      });
      roleBinding({
        id: 'jobRuntimeRoleBinding',
        metadata: { name: spec.name, namespace: spec.namespace, labels },
        roleRef: {
          apiGroup: 'rbac.authorization.k8s.io',
          kind: 'Role',
          name: spec.name,
        },
        subjects: [{
          kind: 'ServiceAccount',
          name: spec.serviceAccountName,
          namespace: spec.namespace,
        }],
      });
    });
  },
};

/** The product profile's compositions, under the plan identities. */
export const applicationEksProductTypeKroCompositions: Readonly<Record<string, ApplicationTypeKroPlatformComposition>> = {
  'eks-product-tenant': eksProductTenantComposition,
  'eks-product-secrets': eksProductSecretsComposition,
  'eks-product-identity': eksProductIdentityComposition,
  'eks-product-identity-clients': eksProductIdentityClientsComposition,
  'eks-product-identity-routes': eksProductIdentityRoutesComposition,
  'eks-product-setup-jobs': eksProductSetupJobsComposition,
  'eks-product-resilience': eksProductResilienceComposition,
  'eks-product-public-ingress': eksProductPublicIngressComposition,
  'eks-product-satellite-broker-routes': eksProductSatelliteBrokerRoutesComposition,
  'eks-product-satellite-http-routes': eksProductSatelliteHttpRoutesComposition,
  'eks-product-job-runtime': eksProductJobRuntimeComposition,
};
